#!/usr/bin/env bash
#
# test-profile.sh — recreate a clean DSH profile with dsh-git-badge installed
# from npm, for customer-simulation testing (see TESTING.md § "Clean-profile
# test").
#
# What it does:
#   1. Preflight: checks required tools, refuses to touch protected profiles.
#   2. Stops any server already running the target profile (in-memory code
#      from a previous install would poison the test).
#   3. Deletes the old profile directory and recreates it via `dsh plugin add`.
#   4. Adds the web app bundle (the node half boot-FAILS without connection/
#      workspaceRegistry) and pins the plugin version if requested.
#   5. Verifies the install on disk: exports map, both lib halves, version.
#   6. Boots headless and verifies over HTTP: the plugin is present in the
#      composed client graph and its advertised bundle is served, the status
#      route refuses an unauthenticated caller (401), and with the session
#      cookie it refuses an unresolvable target (404 session-not-found).
#
# Usage:
#   ./test-profile.sh                 # latest npm version, profile "test", port 3100
#   ./test-profile.sh 0.5.3           # pin a specific version
#
# Environment overrides:
#   PROFILE=name        profile name under $DSH_HOME/profiles   (default: test)
#   PORT=nnnn           port for the headless server            (default: 3100)
#   NO_BOOT=1           set up + verify on disk only, don't boot
#   PLUGIN_SOURCE=path  install the plugin from a local directory instead of npm
#                       — the only way to exercise a working tree
#   PROFILES_ROOT=dir   override $DSH_HOME/profiles (must match where the dsh CLI
#                       actually installs; DSH_HOME itself is honored)
#
# Version resolution: an unpinned run is NOT guaranteed to install the newest
# release — observed installing 0.5.5 while 0.6.0 was `latest`. Always read the
# "installed dsh-git-badge@x.y.z" line below, and pin explicitly when testing a
# freshly published version.
#
# Cleanup when finished testing:
#   pkill -f "dsh --profile test" && rm -rf ~/.dsh/profiles/test
#
set -euo pipefail

PROFILE="${PROFILE:-test}"
PORT="${PORT:-3100}"
PIN_VERSION="${1:-}"
PLUGIN_SOURCE="${PLUGIN_SOURCE:-}"

# $DSH_HOME > ~/.dsh — the same precedence the harness uses (resolveDshHome)
PROFILES_ROOT="${PROFILES_ROOT:-${DSH_HOME:-$HOME/.dsh}/profiles}"
PROFILE_DIR="${PROFILES_ROOT}/${PROFILE}"
DSH_BIN="${DSH_BIN:-dsh}"
LOG_FILE="/tmp/dsh-${PROFILE}-boot.log"

log()  { printf '[test-profile] %s\n' "$*"; }
fail() { printf '[test-profile] FAIL: %s\n' "$*" >&2; exit 1; }

# --- --- 1. preflight -----------------------------------------------------

command -v "$DSH_BIN" >/dev/null 2>&1 || fail "'$DSH_BIN' not on PATH (set DSH_BIN to override)"
command -v node       >/dev/null 2>&1 || fail "node not on PATH"
command -v curl       >/dev/null 2>&1 || fail "curl not on PATH"
command -v pnpm       >/dev/null 2>&1 || fail "pnpm not on PATH"

# Hard guard: never manage the user's live profiles from this script.
case "$PROFILE" in
	web|clean|"") fail "refusing to manage protected profile '$PROFILE' — use a dedicated test name" ;;
esac
[[ "$PROFILE" =~ ^[A-Za-z0-9._-]+$ ]] || fail "profile name must be alphanumeric/.-_ (got: $PROFILE)"
[[ "$PORT" =~ ^[0-9]+$ ]] || fail "port must be numeric (got: $PORT)"

log "profile='$PROFILE' port=$PORT version=${PIN_VERSION:-latest}"

# ---

# --- --- 2. stop any server already running this profile ------------------
# A running server holds the OLD node half in memory; testing against it is
# meaningless. Kill by exact profile flag, then wait for the port to free.
if pgrep -f "dsh --profile ${PROFILE}( |$)" >/dev/null 2>&1; then
	log "stopping existing '${PROFILE}' profile server…"
	pkill -f "dsh --profile ${PROFILE}( |$)" || true
	for _ in $(seq 1 20); do
		pgrep -f "dsh --profile ${PROFILE}( |$)" >/dev/null 2>&1 || break
		sleep 0.5
	done
	pgrep -f "dsh --profile ${PROFILE}( |$)" >/dev/null 2>&1 && fail "old '${PROFILE}' server refused to die"
fi
# ---

# --- --- 3. recreate the profile ------------------------------------------
if [[ -d "$PROFILE_DIR" ]]; then
	log "removing old profile at ${PROFILE_DIR}"
	rm -rf "$PROFILE_DIR"
fi

if [[ -n "$PLUGIN_SOURCE" ]]; then
	[[ -d "$PLUGIN_SOURCE" ]] || fail "PLUGIN_SOURCE is not a directory: $PLUGIN_SOURCE"
	log "creating profile with the LOCAL plugin at ${PLUGIN_SOURCE} (working tree)…"
	"$DSH_BIN" plugin --profile "$PROFILE" add "$PLUGIN_SOURCE" \
		|| fail "dsh plugin add <local path> failed for $PLUGIN_SOURCE"
else
	log "creating profile via ${DSH_BIN} plugin add (installs from npm)…"
	"$DSH_BIN" plugin --profile "$PROFILE" add dsh-git-badge \
		|| fail "dsh plugin add failed — check npm reachability (npm view dsh-git-badge version)"
fi

# The plugin market (same install path as the live web profile) so the
# clean-profile simulation can browse/install from the registry.
"$DSH_BIN" plugin --profile "$PROFILE" add dshmarket \
	|| fail "dsh plugin add dshmarket failed"

[[ -f "$PROFILE_DIR/package.json" ]] || fail "profile package.json missing after add — unexpected dsh CLI behavior"
# ---

# --- --- 4. web app bundle + optional version pin -------------------------
# The node half injects [connection, workspaceRegistry]; without the web app in
# the bundle stack boot FAILS LOUDLY. Insert it right after dsh-base.
PKG_FILE="$PROFILE_DIR/package.json" node <<'NODE'
const fs = require("fs");
const file = process.env.PKG_FILE;
const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
const bundles = (pkg.dsh ??= {}).profile ??= { bundles: [] };
pkg.dsh.profile.bundles ??= [];
const b = pkg.dsh.profile.bundles;
if (!b.includes("@deepseek-ai/dsh-base")) b.unshift("@deepseek-ai/dsh-base");
if (!b.includes("@deepseek-ai/dsh-web-app")) b.splice(b.indexOf("@deepseek-ai/dsh-base") + 1, 0, "@deepseek-ai/dsh-web-app");
if (!b.includes("dshmarket")) b.splice(b.indexOf("@deepseek-ai/dsh-web-app") + 1, 0, "dshmarket");
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
NODE

if [[ -n "$PIN_VERSION" && -n "$PLUGIN_SOURCE" ]]; then
	fail "PIN_VERSION and PLUGIN_SOURCE are mutually exclusive — a local source carries its own version"
fi

if [[ -n "$PIN_VERSION" ]]; then
	log "pinning dsh-git-badge to ${PIN_VERSION}…"
	PKG_FILE="$PROFILE_DIR/package.json" PIN_VERSION="$PIN_VERSION" node <<'NODE'
const fs = require("fs");
const file = process.env.PKG_FILE;
const version = process.env.PIN_VERSION;
const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
pkg.dependencies["dsh-git-badge"] = version;
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
NODE
	(cd "$PROFILE_DIR" && pnpm install) || fail "pnpm install failed while pinning ${PIN_VERSION}"
fi
# ---

# --- --- 5. verify the install on disk -----------------------------------
PKG_FILE="$PROFILE_DIR/node_modules/dsh-git-badge/package.json"
[[ -f "$PKG_FILE" ]] || fail "dsh-git-badge not present in profile node_modules"
[[ -f "$PROFILE_DIR/node_modules/dsh-git-badge/lib/index.js" ]] || fail "node half (lib/index.js) missing"
[[ -f "$PROFILE_DIR/node_modules/dsh-git-badge/lib/client.js" ]] || fail "client half (lib/client.js) missing"

# Hard rule: without "./package.json" in exports the client scanner silently
# ignores the package — the plugin then "installs fine" but never renders.
node -e '
	const pkg = require(process.argv[1]);
	const e = pkg.exports ?? {};
	if (!(e["./package.json"] && e["."] && e["./client"])) process.exit(1);
' "$PKG_FILE" || fail "exports map incomplete — './package.json', '.', './client' are all required"

INSTALLED_VERSION="$(node -p "require('${PKG_FILE}').version")"
log "installed dsh-git-badge@${INSTALLED_VERSION}"
if [[ -n "$PIN_VERSION" && "$INSTALLED_VERSION" != "$PIN_VERSION" ]]; then
	fail "version mismatch: wanted ${PIN_VERSION}, node_modules has ${INSTALLED_VERSION}"
fi
# ---

# --- --- 6. boot headless + verify over HTTP ------------------------------
if [[ "${NO_BOOT:-0}" == "1" ]]; then
	log "NO_BOOT=1 — skipping boot verification. Start later with:"
	log "  ${DSH_BIN} --profile ${PROFILE} --port ${PORT} --no-open"
	exit 0
fi

CLEANUP_ON_EXIT=1   # flipped to 0 once boot verification has passed
cleanup() {
	if [[ "${CLEANUP_ON_EXIT:-1}" == "1" && -n "${SERVER_PID:-}" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
		kill "$SERVER_PID" 2>/dev/null || true
	fi
}
trap cleanup EXIT

log "booting headless on port ${PORT} (log: ${LOG_FILE})…"
# nohup + disown: the server must survive the terminal that ran this script —
# as a plain child it dies by SIGHUP when the shell exits, leaving a browser
# stuck on the loading progress bar with every plugin fetch failing.
nohup "$DSH_BIN" --profile "$PROFILE" --port "$PORT" --no-open >"$LOG_FILE" 2>&1 &
SERVER_PID=$!
disown 2>/dev/null || true

# Wait up to 60s for the server to answer at all. The shell is auth-gated, so a
# bare `/` answers 401: "answered at all" is the test, not 2xx. `curl -f` would
# treat that expected 401 as failure and time the boot out instead.
UP=0
CODE=""
for _ in $(seq 1 60); do
	CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:${PORT}/" 2>/dev/null || true)"
	if [[ "$CODE" =~ ^[1-5][0-9][0-9]$ ]]; then UP=1; break; fi
	kill -0 "$SERVER_PID" 2>/dev/null || fail "server process died during boot — see ${LOG_FILE}"
	sleep 1
done
[[ "$UP" == "1" ]] || fail "server did not come up within 60s — see ${LOG_FILE}"
log "server answered: HTTP ${CODE} on / (any HTTP response means it is listening; the shell itself needs auth)"

# (a)+(b) the plugin is in the composed CLIENT graph, and its bundle is served.
# `/plugins/<id>/client.js` is NOT a route on this build: the client-modules host
# only serves the exact rev-pinned URLs it advertised in the boot payload, and
# the shell carrying that payload is auth-gated (unauthenticated `/` is 401). So
# authenticate with the token the server printed into the boot log, read the
# advertised URL out of window.__DSH_BOOT__, and fetch THAT.
TOKEN=""
for _ in $(seq 1 20); do
	TOKEN="$(grep -oE 'token=[A-Za-z0-9_-]+' "$LOG_FILE" | head -1 | cut -d= -f2 || true)"
	[[ -n "$TOKEN" ]] && break
	sleep 1
done
[[ -n "$TOKEN" ]] || fail "no auth token in ${LOG_FILE} — cannot verify the client bundle"

COOKIE_JAR="$(mktemp)"
SHELL_HTML="/tmp/gb-shell-${PROFILE}.html"
BUNDLE_JS="/tmp/gb-bundle-${PROFILE}.js"
curl -sf -L -c "$COOKIE_JAR" -b "$COOKIE_JAR" -o "$SHELL_HTML" \
	"http://127.0.0.1:${PORT}/?token=${TOKEN}" \
	|| fail "authenticated shell fetch failed (token from ${LOG_FILE})"

BUNDLE_URL="$(grep -oE '"id":"dsh-git-badge"[^}]{0,200}' "$SHELL_HTML" \
	| grep -oE '"url":"[^"]+"' | head -1 | sed 's/"url":"//; s/"$//; s/&amp;/\&/g' || true)"
[[ -n "$BUNDLE_URL" ]] || fail "dsh-git-badge absent from the boot graph — the client scanner did not compose it"

# The boot payload advertises the bundle URL either absolute ("/plugins/…") or
# relative ("plugins/…"). dsh 0.2.1-rc.2 serves it RELATIVE, so a plain
# "${PORT}${URL}" concatenation produced "127.0.0.1:3100plugins/…" and curl
# refused the URL — the clean-profile run aborted right after "server answered".
case "$BUNDLE_URL" in
	http*) BUNDLE_HREF="$BUNDLE_URL" ;;
	/*)    BUNDLE_HREF="http://127.0.0.1:${PORT}${BUNDLE_URL}" ;;
	*)     BUNDLE_HREF="http://127.0.0.1:${PORT}/${BUNDLE_URL}" ;;
esac
CODE="$(curl -s -L -b "$COOKIE_JAR" -o "$BUNDLE_JS" -w '%{http_code}' "$BUNDLE_HREF")"
[[ "$CODE" == "200" ]] || fail "advertised bundle ${BUNDLE_URL} returned ${CODE}, expected 200"
grep -q "dsh-git-badge" "$BUNDLE_JS" \
	|| fail "advertised bundle served but does not contain the dsh-git-badge module"

# (c) the node half rides the authenticated /api transport. Without the session
#     cookie the fence must answer 401, BEFORE the plugin's route runs. This is
#     the check that the unauthenticated surface is really gone.
UNAUTH="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/api/git-badge?session=__no_such_session__")"
[[ "$UNAUTH" == "401" ]] || fail "unauthenticated status probe returned ${UNAUTH}, expected 401"

#     With the cookie, an unknown session is the cheapest probe. The 404 is the
#     EXPECTED outcome, so do not use curl -f. Retry: the server answering /
#     does not mean the plugin's route is registered yet (boot race — observed
#     as a transient 404).
BODY=""
for _ in $(seq 1 15); do
	CODE="$(curl -s -b "$COOKIE_JAR" -o /tmp/gb-target.json -w '%{http_code}' "http://127.0.0.1:${PORT}/api/git-badge?session=__no_such_session__")"
	BODY="$(cat /tmp/gb-target.json)"
	[[ "$CODE" == "404" ]] && [[ "$BODY" == *'"git":false'* && "$BODY" == *'session-not-found'* ]] && break
	kill -0 "$SERVER_PID" 2>/dev/null || fail "server process died — see ${LOG_FILE}"
	sleep 1
done
[[ "$CODE" == "404" ]] || fail "target-resolution probe returned HTTP ${CODE}, expected 404"
[[ "$BODY" == *'"git":false'* && "$BODY" == *'session-not-found'* ]] \
	|| fail "target-resolution check unexpected (HTTP ${CODE}): ${BODY}"
# (d) The change feed streams over the same authenticated channel. The first
#     comment frame arrives immediately; --max-time then ends the read. Retry
#     like the status probe: the first connection after boot can miss the
#     short timeout while the server is still warming.
SSE_OK=0
for _ in $(seq 1 5); do
	: > /tmp/gb-sse-headers.txt
	: > /tmp/gb-sse.txt
	curl -s -N -b "$COOKIE_JAR" --max-time 3 -D /tmp/gb-sse-headers.txt -o /tmp/gb-sse.txt \
		"http://127.0.0.1:${PORT}/api/git-badge/events" || true
	if grep -qi 'content-type: text/event-stream' /tmp/gb-sse-headers.txt \
		&& grep -q ': connected' /tmp/gb-sse.txt; then
		SSE_OK=1
		break
	fi
	kill -0 "$SERVER_PID" 2>/dev/null || fail "server process died — see ${LOG_FILE}"
	sleep 1
done
[[ "$SSE_OK" == "1" ]] || fail "change feed did not answer as text/event-stream"
rm -f "$COOKIE_JAR" "$SHELL_HTML" "$BUNDLE_JS" /tmp/gb-target.json /tmp/gb-sse-headers.txt /tmp/gb-sse.txt

# (e) startup reports: the runtime skill registration and the mounted seats.
grep -q 'gh skill: registered' "$LOG_FILE" \
	|| fail "the gh skill did not register at runtime — see ${LOG_FILE}"

CLEANUP_ON_EXIT=0
log "OK — all checks passed:"
log "  client bundle advertised in the boot graph and served: ${BUNDLE_URL}"
log "  unauthenticated status probe refused (401)"
log "  change feed streamed over the authenticated channel"
log "  gh skill registered at runtime"
log "  unknown-target resolution refused (404 session-not-found)"
log ""
log "Server left running on http://127.0.0.1:${PORT} (pid ${SERVER_PID}, log ${LOG_FILE})."
log "Browser console should show: [dsh-git-badge] surfaces: input chip = on; sidebar row token = on (upstream trailing seat)."
log ""
log "When finished:"
log "  pkill -f \"dsh --profile ${PROFILE}\" && rm -rf ${PROFILE_DIR}"
# ---
