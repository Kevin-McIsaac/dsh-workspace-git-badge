# Testing dsh-git-badge

Verified procedures from development. Read this before testing changes.

## The suite (no DSH, no restart)

```bash
cd dsh-git-badge && npm install --no-package-lock && npm test   # installs schemastery, then node --test
```

Run this first for **any** change to either lib half. For the node half it
verifies the status parser, `gitStatus` against real temporary repositories,
request→workspace resolution, SSE framing and the fs watcher. For the client half
it loads `lib/client.js` — the real bundle — behind a stub module loader and
renders both registered surfaces, so the glyph/severity rules, the row's
"never show the branch" rule and the worktree-name suppression are asserted
rather than eyeballed. Nothing boots DSH, so it costs no restart and cannot end
your session. CI runs the same command on Node 24.22.3 and 26.13.1
(`.github/workflows/test.yml`).

Layout:

- `dsh-git-badge/test/*.test.mjs` — the suite.
- `dsh-git-badge/test-support/` — `harness.mjs` (fake cordis ctx, fake req/res,
  SSE frame parsing), `repo.mjs` (throwaway git repositories, including linked
  worktrees and submodules) and `client.mjs` (stub `__ModuleLoader__` + react, so
  the browser bundle runs under node). Deliberately outside `test/`, so
  `node --test` discovers exactly the suite.

House rules for extending it: keep helpers out of `test/`; release every watcher
and SSE stream in `t.after` (an open handle keeps the process alive and hangs the
run); poll to a deadline rather than asserting on a fixed sleep, because fs.watch
delivery plus the debounce window are not deterministic; and never race a real
millisecond timeout — `config.gitRunner` exists so the collapsed-status fallback
can be forced deterministically, and `config.pollFallbackMs` shrinks the degraded
poll so its tests run in ~120ms instead of 5s.

Two things to know when testing the watcher. A watcher failure is simulated by
emitting on the established watcher — `watchers.get(root).watcher.emit("error",
new Error("simulated"))` — because that is the real failure mode (inotify budget
exhausted, tree replaced, permissions changed) and it exercises the production
error path rather than a stub. And the degraded poll sets its **baseline on the
first tick**, which `startFallbackPoll` fires immediately; a test must wait for
`pollKey` to exist before mutating anything, or the change becomes part of the
baseline and is correctly never announced.

## How freshness works (and what degrades)

Three mechanisms, in order of preference, all **event-driven by default**:

1. A recursive `fs.watch` per registered workspace, debounced (200ms) — the normal
   path. A commit, checkout, stage or worktree edit pushes one SSE frame. A
   **linked worktree** gets a **second** watcher on its git dir, because that git
   dir lives outside the worktree root (`<main>/.git/worktrees/<name>`): without
   it, a stage, commit or checkout there moved nothing the root watch could see,
   and the badge waited for a file edit or the 60s client poll. Either watcher
   erroring closes both and hands over to the poll below. Both are released by
   `unwatchWorkspace`.
2. **Degraded mode:** a workspace whose watcher could not be established, or which
   later errored, gets a server-side state-key poll every `config.pollFallbackMs`
   (5s). The key is `status --porcelain=v2 --branch` (collapsed untracked mode)
   plus a `refs/heads`+`refs/remotes` fingerprint plus the in-progress operation
   marker. Only a change in that key pushes a frame. The interval is cleared by
   `unwatchWorkspace`, by the plugin-unload disposer, and when a retry re-
   establishes a real watcher.
3. The client's 60s safety-net poll, for when the SSE stream itself has died.

`repo.mjs`'s `worktreeAdd()` builds a real linked worktree in a sibling temp dir
for the two watcher tests below and the identity tests in `status-git.test.mjs`.
Write a file BEFORE `watchWorkspace` when a test must prove that only the git-dir
watcher (not the root watch) produced a notification — otherwise a root-watch
event from the setup can satisfy the assertion.

Two deliberate limits: a workspace with **no `.git` runs only a non-recursive
root watcher (or a 1s `.git` check if that watcher cannot run)**, never a content
poll, and because degraded mode uses the cheap collapsed
untracked mode, **a new file inside an already-untracked directory does not move
the key** — that case waits for the 60s client poll on a broken-watcher
workspace. The alternative was an `-uall` walk every 5 seconds, which is not worth
it for a degraded path.

Separately, **ahead/behind converge out of band.** They are read from the local
remote-tracking ref, which only a fetch moves, so a repo with an upstream gets a
TTL-bounded fetch (60s per toplevel) — but it is *not* awaited: the response is
served from the refs at hand, and a successful fetch notifies subscribers so the
next refresh carries corrected counts. Awaiting it used to cost ~3.3s per request
(measured `git fetch` over SSH) on the first request after each TTL window, which
made an edit-triggered badge update take seconds. The trade is that ahead/behind
can lag by up to one fetch; branch, dirty state and counts are never delayed by it.
If you are verifying counts against ground truth, fetch yourself first, then curl
(see `docs/VERIFICATION.md`).

**PR / CI state converges the same way, and degrades harder.** It is read through
the user's `gh` CLI, TTL-bounded (`config.prTtlMs`, 90s per toplevel) and never
awaited: the route serves the cached value and a refresh that *changes* it
notifies subscribers, so the request that lapses the window carries the previous
answer. Only `?pr=1` asks for it (the input chip), so a sidebar row refresh never
spawns `gh`.

The degradation contract is a **missing field, never an error** — no `gh`, a
logged-out `gh`, a non-GitHub `origin`, offline, rate-limited, unparseable output
and a timeout all produce the same response, with no `pr` key. When verifying
live, do not read "no PR token" as a bug until you have checked `gh pr view` in
that workspace yourself: the token is *supposed* to be invisible when `gh` cannot
answer. `config.prRunner` substitutes for the CLI in the suite, so no test needs
`gh`, a network or a forge.

**Worktree selection reads the session working directory.** DSH records each
session's current directory in the `workingDirectory` projection. A
SESSION-targeted badge asks `ctx.sessionController.projections()` for it, then
compares its git toplevel with the workspace checkout. A different toplevel wins,
and the route sets `worktreeFollowed`. The selected checkout is watched like a
workspace is, and its events carry the **owning** workspace id, because that is
what a session-targeted client matches its events against. A subdirectory of the
same repository is not a follow. A workspace with no projection stays on its own
checkout. `config.worktreeStatus = "off"` removes the feature entirely and is the
switch's own test. There is no registration file, no TTL, and no inference from
pull requests.

Pattern credit: the fake-ctx / fake-stream / temp-repo shape is adapted from
`@wongzexu/dsh-git-status` (MIT).

## Layers to test

The feature has three independently testable layers:

1. **Node half** (`dsh-git-badge/lib/index.js`) — pure functions and git plumbing;
   covered by the suite above without booting DSH. A restart is only needed to see
   the change live.
2. **Client half** (`dsh-git-badge/lib/client.js`) — the rendered badge: glyph
   and severity colour, the row/chip composition, the accessible names. Covered by the
   same suite through `test-support/client.mjs`; only the bundle actually being
   served to a browser is left to a refresh.
3. **Published plugin** (`dsh-git-badge` from npm) — the customer experience;
   test in a **clean profile**.

## Clean-profile test (customer simulation)

**Automated**: `./test-profile.sh [version]` performs the whole procedure —
removes the old profile, stops any server running it, installs from npm
(optionally pinned to `[version]`), adds the web bundle, verifies the exports
map and both lib halves on disk, boots headless, then verifies the plugin is in
the composed **client** graph and that its advertised bundle is served. It also
checks the status route refuses an unauthenticated caller (401), that the
authenticated route refuses an unresolvable target (404), that the change feed
streams as `text/event-stream`, and that the `/gh` skill registered at runtime.
Leaves the server running and prints the cleanup command.

Env overrides:

| Var | Effect |
|---|---|
| `PROFILE=` | profile name under `$DSH_HOME/profiles` (default `test`) |
| `PORT=` | headless port (default 3100) |
| `NO_BOOT=1` | set up + verify on disk only |
| `PLUGIN_SOURCE=<path>` | install the **working tree** instead of npm — the only way to exercise unreleased code |
| `PROFILES_ROOT=` | override `$DSH_HOME/profiles` |

`DSH_HOME` is honored by the harness (`$DSH_HOME` > `~/.dsh`), so
`PROFILES_ROOT` must name wherever the `dsh` CLI actually installs.

**Version resolution is not "newest".** An unpinned run has been observed
installing `0.5.5` while `0.6.0` was `latest`, so always read the script's
`installed dsh-git-badge@x.y.z` line, and pass an explicit version when testing
a freshly published release.

Manual procedure (what the script automates), for reference:

A DSH profile is just a bundle stack under `$DSH_HOME/profiles/<name>`:
`package.json` → `dsh.profile.bundles` plus its own config. Fresh profiles
boot **headless** by default — the plugin's node half waits for
`connection`/`workspaceRegistry` and boot FAILS LOUDLY until the web app is
in the stack:

```bash
dsh plugin --profile test add dsh-git-badge   # creates the profile, installs from npm
# working tree instead: dsh plugin --profile test add /path/to/dsh-git-badge
# add the web app to dsh.profile.bundles in the profile's package.json
# (insert "@deepseek-ai/dsh-web-app" after "@deepseek-ai/dsh-base";
#  `dsh plugin add` may fail on it — edit the JSON directly)
dsh --profile test --port 3100 --no-open      # NOTE: `dsh web` hardcodes the web profile
```

Verifying over HTTP has two traps. The **shell is auth-gated** (an
unauthenticated `/` returns no 2xx, so `curl -f` reports a healthy server as
dead), and **`/plugins/<id>/client.js` is not a route**: the client-modules
host serves only the exact rev-pinned URLs it advertises in the boot payload,
so every other shape is 404 by design. Take the token the server printed into
its boot log, then read the advertised URL out of `window.__DSH_BOOT__`:

```bash
TOKEN=$(grep -oE 'token=[A-Za-z0-9_-]+' /tmp/dsh-test-boot.log | head -1 | cut -d= -f2)
curl -sL -c /tmp/jar -b /tmp/jar "http://127.0.0.1:3100/?token=$TOKEN" \
  | grep -o '"id":"dsh-git-badge"[^}]*'   # {"id":"dsh-git-badge","url":"/plugins/??dsh-git-badge/client.js&rev=…"}
# fetch that advertised url with the same cookie jar → 200 and the module body

# The node half rides the authenticated /api transport. Without the session
# cookie it must answer 401, never the plugin's JSON:
curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:3100/api/git-badge?session=x"
#   → 401
# With the cookie jar from the shell fetch, an unknown session is the cheapest
# probe and the 404 IS the expected result:
curl -s -b /tmp/jar "http://127.0.0.1:3100/api/git-badge?session=__no_such_session__"
#   → 404 {"git":false,"error":{"code":"session-not-found","message":"…"}}
```

`test-profile.sh` does exactly this — prefer it over retyping.

Then in a browser: the input chip and the session-row action glyph are both
present, and the console shows
`[dsh-git-badge] surfaces: input chip = on; sidebar row token = on (upstream trailing seat).`
Open the URL the server printed (the one carrying `?token=`) — a bare
`http://127.0.0.1:3000`-style URL will not authenticate, and the launch token is
per-process, so it cannot be recovered from the boot log after the fact.

Clean up: stop the server and delete the profile directory; `test-profile.sh`
prints both commands with the real paths.

## Row surfaces (no patch)

The action token renders on each session row as a glyph in the trailing icon
strip, after the time label (`merge`, `fix CI`, …), through upstream's
`sidebar.session.row.trailing` seat. It stays mounted in every non-blank row
state, so a status dot never hides it, and the strip hides while the row is
hovered.
The **project** rows stay bare — by design, since a workspace cannot know which
worktree its sessions use. The **search** list stays bare too: it renders a
different component without that seat. The flat "all sessions" list reuses
`SessionNodeItem`, so the glyph renders there too. The hover card naming
the checkout and the pull request rides upstream's own
`sidebar.session.row.hover` seat, so it also appears on a pristine install.

## What "verified" means per change

- **Node half changed** → run `npm test` first; a restart is then only needed to
  see it live (the suite already covers the parser, `gitStatus` against real
  repos, resolution, SSE, the watcher, and every PR/CI degradation path through
  the `prRunner` seam — so a `gh`-less CI box still tests the feature).
- **Client half changed** → `npm test` covers the rendering rules (glyph and
  severity colour, the trailing glyph, row/chip composition, the hover card's contents, and
  the PR token); a browser refresh is then only needed to see it live. After
  bundle-graph changes, restart first (see above). The chip's branch card and
  count tooltip are plugin-owned; the suite checks that the bundle requires only
  baseline browser modules.
- **Order settings page changed** → `npm test` covers the Config schema, the
  live value read, and the form write. In the Web UI, open **Settings → Git
  Badge**, move one category, and confirm the save. The page also appears on
  the plugin's page under **Plugins**.
- **Hover card / PR token changed** → two things to know when testing by hand.
  The card's fields are **lazy**: the node half only sees `detail=1` after a
  pointer has rested on the chip, so watching the network panel, expect the first
  request to carry `pr=1` only. And `pr=1` requires `gh` on PATH, authenticated,
  and a `github.com` `origin` — verify with `gh pr view` in the same directory
  before concluding the token is broken.
- **Setup/health changed** → the suite covers a non-repository, missing
  identity, no remote, and a missing/logged-out `gh`, plus the setup token and
  the `/gh setup` safety rules. The suite also pins the new-repository README:
  the `git init` approval includes the exact text, any README case variant is
  left alone, and setup does not commit the file. It also covers the fast
  setup path: the non-repository root watcher (or its 1s fallback) upgrades to the repository watcher. The
  GitHub-login hint still waits for the normal 60s health cache. In a session whose folder is not a repository,
  confirm the chip says `set up git` and the hover card names the issue. The
  `/gh setup` live proof needs a real agent turn and a user who answers yes.
  After `git init`, the chip must change within about one second.
  For the README, confirm that the plan shows the README text, that one yes
  covers `git init` and the file, and that no new file appears when a README
  already exists. A repository that setup creates is not empty after this step.
  Badge text and the Settings page follow the DSH locale in English and
  Chinese.
- **Click-to-act or badge locale changed** → the suite covers the sender (a fake
  prompt records `/gh <args>`), the send-state mapping, and every server action
  key in both language tables. The live proof needs a click in a hover card with
  the sessions service present: the transcript shows `/gh <args>` and the card
  shows the send state. To check Chinese, set the DSH language and reopen the
  card.
- **Hover controls changed** → the suite checks that the bundle requires only
  baseline browser modules, that the plugin uses only alias theme tokens, that
  the branch HoverCard and count Tooltip are present, and that the card bodies
  render. The React stub does not run the plugin's placement or pointer code.
  Verify open, portal, the 200ms gap, resize and scroll tracking, viewport
  clamping, and the keyboard path in a browser on a clean profile. The keyboard
  path is: focus the chip glyph, Tab reaches the next-step button, and Escape
  closes the card and returns focus to the glyph.
- **Secret warning changed** → the suite covers the pending-change scanner, the
  high-confidence rules, the `.gitignore` behavior, the commit suppression, the
  `/gh secrets` action, the key glyph, both hover cards, and both languages. The
  live proof needs one untracked `.env` with a test token: hover the chip and the
  row, confirm the red key and the `secrets` row, and confirm the commit
  suggestion is replaced by `/gh secrets`. Add the file to `.gitignore` and
  confirm the warning clears. The `/gh commit` skill must refuse while a finding
  exists. The scanner reports paths and rule names only. Terminal `git commit`
  is not blocked; no hook is installed.
- **First publish changed** → the suite covers the no-remote `publish` token and
  warning in both cards, the standing `/gh publish` action, the full-history
  scanner (deleted files, other branches, templates and binary), the history
  CLI's exit code and value-free output, the `/gh publish` skill rules (both
  scans, private default, separate creation and push consent), and both
  languages. It also covers the no-commit gate: commit comes before Publish, an
  empty repository shows the no-commits warning, and `/gh publish` offers the
  first commit. The live proof needs a real agent turn and a user who answers yes:
  a repository with no remote, one untracked `.env`, and permission to create a
  private GitHub repository. Confirm that the scanner stops before
  `gh repo create`, that the untracked file gets a `.gitignore` offer, that the
  create and the push each ask separately, and that the pushed repository has no
  finding. Do not create a real repository in CI.
- **Worktree selection changed** → the suite covers the parser, the
  working-directory projection, the same-checkout and subdirectory cases, the
  watcher a follow needs, and the route's session/workspace split. The live proof
  needs one step: change the session's directory with the `working_directory` tool
  (or `cd` to the worktree), then compare a session target against a workspace
  target (`docs/VERIFICATION.md`). Without a working-directory change the badge
  correctly stays on the workspace checkout, so "no swap" is not evidence of a bug.
  The hover card names the gap as `N linked · this session stays in the workspace
  checkout`, under `detail=1` like the card's other extras.

  **A cold session still answers.** `sessionController.projections()` reads the
  persisted projection without activating an agent. If the read fails or the
  projection is absent, the node half falls back to the live session's projected
  value and then to the immutable header cwd.

## Publishing a new version

Publishing runs in CI with **npm trusted publishing** (OIDC) — no token, no
interactive 2FA OTP. `.github/workflows/publish.yml` fires on a published GitHub
release, re-runs `npm test`, then publishes with `--provenance`.

One-time setup, on npmjs.com (package owner only):

> package `dsh-git-badge` → **Settings** → **Trusted Publisher** →
> **GitHub Actions** → Organization/user `Kevin-McIsaac`, Repository
> `dsh-workspace-git-badge`, Workflow filename `publish.yml`.

Then, per release:

1. Land the change on `main` with the new version already in
   `dsh-git-badge/package.json` (`npm version patch|minor` inside
   `dsh-git-badge/`). npm publishes the version in that file, so it must be
   committed **before** the release is cut.
2. Cut a GitHub release (tag `vX.Y.Z`). Publishing runs itself; watch the Actions
   run — it fails before publishing if the suite is red.
3. Update the profile(s) and restart. A plain `pnpm install` will **not** move
   past the lockfile pin (it re-installs the pinned version), and
   `rm -rf node_modules/dsh-git-badge` followed by `pnpm install` can no-op on
   a stale `node_modules/.modules.yaml` — update explicitly instead:

   ```bash
   cd ~/.dsh/profiles/<name> && pnpm update dsh-git-badge
   # fallback if that does not take:
   pnpm install --force
   ```

   Then **restart the dsh web process** (node-half rule) and hard-refresh.

### Fallback: publishing by hand

Only if CI is unavailable. The account has 2FA "Authorization and writes", so
this prompts for an authenticator OTP and must run **in your own terminal, not an
agent sandbox**:

```bash
cd dsh-git-badge && npm publish
```

npm masks a dead/missing token as `404 Not Found` on PUT and `EOTP` otherwise —
check `npm whoami` first if it fails. Do NOT mint a 2FA-bypass granular token:
npm deprecated bypass-2FA GATs in July 2026
(https://github.blog/changelog/2026-07-31-restricting-npm-bypass-2fa-granular-access-tokens/).
