/**
 * dsh-git-badge — node half.
 *
 * Hardened git-status service behind two routes:
 *
 *   GET /api/git-badge?workspace=<workspaceId>   (sidebar rows)
 *   GET /api/git-badge?session=<sessionId>       (the input chip)
 *     - NO client-supplied path is accepted. The caller names a workspace id or
 *       a session id; the server resolves the directory itself. `?path=` was
 *       removed precisely so a caller cannot aim the route at a directory of
 *       its choosing, even one inside the registry.
 *     - both routes ride the host's authenticated `/api` transport
 *       (`ctx.connection.fetch`), so the Host/Origin fence and the session
 *       cookie apply. The caller names a workspace or session id, never a path.
 *     - a SESSION-targeted request follows the session's current working
 *       directory when DSH records one that is a different git checkout. DSH
 *       owns that directory now (`dsh-working-directory` and the
 *       `working_directory` tool), so the plugin reads the projection instead
 *       of keeping its own registration store.
 *     - one git invocation per sample: `git --no-optional-locks status
 *       --porcelain=v2 --branch --untracked-files=all` yields branch,
 *       ahead/behind, and the changed / untracked counts in a single call
 *       (`--no-optional-locks` guarantees the read never contends with the
 *       user's own git operations on the index). `--untracked-files=all`
 *       counts untracked FILES; git's default collapses a new directory into
 *       one entry, which under-reported `✎n` for anyone who adds a folder.
 *       If that walk blows the budget the sample is retried collapsed and the
 *       response reports which mode answered (`untrackedMode`).
 *     - one `git rev-parse --show-toplevel --absolute-git-dir` resolves both
 *       the repository root (a subdirectory workspace reports the whole repo)
 *       and the per-worktree git dir, where the eight in-progress operation
 *       markers (`MERGE_HEAD`, `rebase-merge`, …) are stat'd — surfaced as
 *       `operation`, so a paused rebase/cherry-pick is distinguishable from
 *       ordinary dirty work even when its conflicts are already staged.
 *     - the same invocation identifies a LINKED WORKTREE: its git dir is
 *       `<main>/.git/worktrees/<name>` instead of `<root>/.git`, and unlike the
 *       main worktree's it carries a `commondir` file. One stat of the git dir
 *       the call already returned yields `isWorktree`, plus the checkout's own
 *       directory name as `worktreeName` — so the chip can say WHICH working
 *       tree a conversation is in. Without it, several worktrees of one
 *       repository render identical `🟡 main` badges. The name is a NAME, never
 *       a path: the route takes no path and the client still needs to know none.
 *     - ahead/behind compare against the LOCAL remote-tracking ref, which only
 *       moves on fetch. A TTL-bounded fetch (60s per toplevel) keeps that ref
 *       fresh, but it runs OUT OF BAND: the answer is served from the refs at
 *       hand and a successful fetch notifies subscribers so the next refresh
 *       carries corrected ahead/behind. Awaiting it here cost ~3.3s per request
 *       on the first refresh after each TTL window. `GIT_TERMINAL_PROMPT=0`, the
 *       shared timeout and the TTL bound keep an offline or slow remote harmless;
 *       on failure the stale-ref answer simply stands.
 *     - `detail=1` adds a `log -10` plus a stash count, and `pr=1` adds the
 *       branch's GitHub PR/CI state read through the user's own `gh` CLI. Both
 *       serve the input chip only — the hover card and the PR token — so a
 *       sidebar row refresh pays for neither. The PR read is TTL-bounded and
 *       out of band, like the fetch; it degrades to an ABSENT field rather than
 *       an error whenever `gh` cannot answer (see the PR region).
 *     - `pr=1` requires `gh` on PATH and authenticated for a token to appear.
 *       The plugin never handles the credential: `gh` owns it.
 *
 *   GET /api/git-badge/events   (text/event-stream)
 *     - pushes `{ path }` dirty notifications the moment a workspace's git
 *       state can have changed. Freshness is EVENT-DRIVEN: each registered
 *       workspace is watched recursively, so a commit / checkout / stage /
 *       worktree edit pushes one SSE message and every mounted row refetches
 *       immediately. There is no fixed polling interval anywhere in the
 *       pipeline. A MAIN worktree's git dir is `<root>/.git` and so is covered
 *       by the root watch; a LINKED worktree's is not, so its git dir gets a
 *       second watcher (see the watcher region).
 */
import { execFile } from "node:child_process";
import { watch, existsSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Schema from "@deepseek-ai/schemastery";
import { scanSecrets } from "./secrets.js";
const inject = ["connection", "workspaceRegistry"];
const name = "dsh-git-badge";

/**
 * Runtime tunables. Production code never writes these; the test suite mutates
 * them to collapse the debounce / backoff / heartbeat windows and to force the
 * untracked-walk timeout deterministically instead of waiting on a pathological
 * repository. One exported object rather than scattered consts so tests have a
 * single documented seam.
 */
const config = {
	/** budget for reading the session working-directory projection */
	projectionTimeoutMs: 2000,
	/** budget for every git invocation; an expired call is killed */
	gitTimeoutMs: 3000,
	/** network fetch budget; worst-case route latency, paid once per TTL */
	fetchTimeoutMs: 8000,
	/** minimum interval between background fetches per toplevel */
	fetchTtlMs: 60000,
	/** how long a resolved default-branch name is trusted (per toplevel) */
	defaultBranchTtlMs: 60000,
	/** fs-event burst collapse window */
	debounceMs: 200,
	/** backoff before re-attempting a failed watcher */
	watchRetryMs: 60000,
	/** fallback .git check when a non-repository root watcher cannot run */
	gitInitPollMs: 1000,
	/**
	 * Degraded-mode poll interval for a workspace whose watcher failed. Only used
	 * where a real watcher could not be established or later errored — a healthy
	 * workspace is event-driven and never polls.
	 */
	pollFallbackMs: 5000,
	/** SSE comment heartbeat interval */
	heartbeatMs: 25000,
	/**
	 * Invoker for the status sample; null means the real runGit. The suite
	 * injects one that reports the `-uall` call as timed out, which exercises the
	 * collapsed-fallback branch deterministically — a real sub-millisecond budget
	 * would just race git's own startup.
	 */
	gitRunner: null,
	/**
	 * PR / CI status via the `gh` CLI: "auto" reads it where `gh` can answer and
	 * silently shows nothing where it cannot; "off" never invokes `gh` at all.
	 * Only the input chip asks for it, so a sidebar-only view spawns no forge
	 * process — see the PR region.
	 */
	prStatus: "auto",
	/**
	 * Minimum interval between forge refreshes per repository. It must stay BELOW
	 * the client's idle poll (FALLBACK_POLL_MS, 60s in lib/client.js): the refresh
	 * is request-driven, so a TTL longer than that poll silently suppresses every
	 * OTHER request — and a pull request that appears on the forge with no local
	 * git event to announce it then waits out TTL + poll before it shows. At 90s
	 * that worst case was ~2.5 minutes; 20s bounds it at roughly one poll, for up
	 * to one `gh pr view` per open chip per minute.
	 */
	prTtlMs: 20000,
	/**
	 * Forge call budget. Unlike git this is a network round trip to GitHub, so
	 * it gets a more generous budget than the status sample — but it is bounded
	 * all the same, because nothing here may hang the route.
	 */
	prTimeoutMs: 6000,
	/**
	 * Invoker for the `gh` CLI; null means the real runCli. The suite substitutes
	 * one so every degradation path (no gh, logged out, no PR, garbage output,
	 * timeout) is covered with no gh, no network and no forge.
	 */
	prRunner: null,
	/**
	 * Cached GitHub-login health: setup reports a missing or logged-out gh. It is
	 * TTL-bounded and refreshed out of band, so a setup hint never delays a route.
	 */
	ghHealthTtlMs: 60000,
	ghHealthTimeoutMs: 3000,
	/** Invoker for `gh auth status`; null falls back to prRunner, then the real CLI. */
	ghHealthRunner: null,
	/**
	 * Worktree-aware status: "auto" lets a SESSION-targeted badge follow the one
	 * linked worktree the session registered for itself, so a conversation doing
	 * its work in a worktree reports that tree instead of the main checkout its
	 * directory names; the plugin never guesses a worktree from pull requests;
	 * "off" always reports the session's own directory. A workspace-targeted row
	 * never follows a worktree whatever this is set to — a row surveys the
	 * checkout the registry owns. See effectiveTarget.
	 */
	worktreeStatus: "auto"
};

/**
 * Run an external command in a directory. Resolves { stdout } on success; on
 * failure { stdout: null } plus exactly one of: timeout (execFile timeout kill),
 * missing (no such binary), or exitCode (the command ran and rejected — e.g.
 * "not a repository", or `gh` reporting no pull request).
 *
 * The exitCode/timeout/missing trichotomy is what lets a CALLER tell a
 * definitive answer from a transient one: a missing `gh` and a `gh` that says
 * "no PR" are different facts, and only the caller knows which of them it can
 * act on. Shared by git and `gh` so neither grows its own timeout semantics.
 */
function runCli(cmd, args, opts) {
	const { cwd, env, timeout = config.gitTimeoutMs } = opts ?? {};
	// env is a full replacement for execFile; overlay onto process.env so
	// PATH/HOME (credential helpers, global config) survive
	const fullEnv = env === void 0 ? void 0 : { ...process.env, ...env };
	return new Promise((resolve) => {
		execFile(cmd, args, { cwd, timeout, env: fullEnv }, (error, stdout) => {
			if (error === void 0 || error === null) resolve({ stdout: String(stdout) });
			else if (error.killed) resolve({ stdout: null, timeout: true });
			else if (error.code === "ENOENT") resolve({ stdout: null, missing: true });
			else resolve({ stdout: null, exitCode: error.code });
		});
	});
}

/**
 * Run git in dir. A thin specialization of runCli: the contract above is
 * unchanged, and `config.gitRunner` still substitutes for the whole call so the
 * suite can force the timeout branch.
 */
function runGit(dir, args, opts) {
	return runCli("git", args, { ...opts, cwd: dir });
}

/** Marker response for a git invocation that failed or timed out (transient). */
const GIT_DEGRADED = { git: false, error: "git unavailable (timeout or failure)" };

/**
 * One in-flight run per key, with optional TTL rate-limiting — the shape every
 * cache in this half needs, written once. A caller that arrives while a run is
 * in flight shares its promise instead of stampeding, and one whose record is
 * fresher than `ttlMs` is served from the record instead of starting a new
 * run. The store maps key -> { lastAttemptAt, inFlight, value }: `value` is
 * the last settled answer, kept only when `keepValue` so a lapsed caller can
 * be served the PREVIOUS answer while a refresh runs; `run(record)` receives
 * the record (its `value` is that previous answer) and resolves to the next
 * one. TTL-less stores drop the record when the run settles; a failed run is
 * not remembered except as a TTL'd store's attempt time, which rate-limits
 * the retry. `serve` decides what a busy-or-fresh call returns (default: the
 * in-flight promise, or the kept value).
 */
function singleFlight(store, key, { ttlMs = 0, keepValue = false, serve }, run) {
	const previous = store.get(key);
	if (previous !== void 0 && (previous.inFlight !== null || Date.now() - previous.lastAttemptAt < ttlMs)) {
		return serve !== void 0 ? serve(previous) : keepValue ? previous.value : previous.inFlight;
	}
	const record = { lastAttemptAt: Date.now(), inFlight: null, value: keepValue ? previous?.value : void 0 };
	record.inFlight = (async () => {
		try {
			const value = await run(record);
			if (keepValue) record.value = value;
			return value;
		} finally {
			record.lastAttemptAt = Date.now();
			record.inFlight = null;
			if (ttlMs === 0) store.delete(key);
		}
	})();
	store.set(key, record);
	return keepValue ? record.value : record.inFlight;
}

//#region TTL-bounded background fetch
/**
 * ahead/behind come from the local remote-tracking ref, which only moves on
 * `git fetch` — without one, a remote update (push from elsewhere, GitHub
 * edit) is invisible to the badge until the user happens to fetch. A
 * TTL-bounded fetch closes that gap: at most one network round trip per
 * `config.fetchTtlMs` per repository, regardless of how often the route is hit
 * (watcher bursts included). Mirrors what IDEs do (VS Code's throttled
 * auto-fetch), with a TTL rather than a timer: fetch only happens when
 * someone is actually looking at the badge.
 */
/**
 * toplevel -> { at, value } for the repository's default branch name ("main"),
 * resolved from `refs/remotes/origin/HEAD`. Read on the HOT path and refreshed
 * out of band, exactly like the fetch: a status call must never pay a process
 * for it, so the first request after a cache miss simply answers without the
 * flag and the next one carries it.
 */
const defaultBranchState = new Map();

/** The first existing of origin/main and origin/master, or null. */
async function originBaseName(toplevel) {
	for (const candidate of ["main", "master"]) {
		const probe = await runGit(toplevel, ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/" + candidate]);
		if (probe.stdout !== null && probe.stdout.trim() !== "") return candidate;
	}
	return null;
}

/** The cached default branch, kicking a refresh when stale. Never throws. */
function defaultBranchFor(toplevel, notify) {
	return singleFlight(defaultBranchState, toplevel, {
		ttlMs: config.defaultBranchTtlMs,
		keepValue: true,
		serve: (state) => state.value
	}, async (record) => {
		const out = await runGit(toplevel, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
		let name = out.stdout === null ? "" : out.stdout.trim().replace(/^origin\//u, "");
		if (name === "") {
			// `refs/remotes/origin/HEAD` is absent far more often than not: `git
			// clone --branch <x>`, a pruned ref, or any repo that was only ever
			// pushed to never gets one. Reading the symref alone therefore answered
			// "no default branch" forever, which silently disabled EVERY
			// default-branch rule — the merge row's base-branch wording on `main`,
			// and the node half's own "no pull-request suggestion on main". Fall
			// back, network-free, to the same base branch this module already
			// probes for its ahead/behind row. A repository whose default branch is
			// neither main nor master still answers undefined, exactly as before.
			const fallback = await originBaseName(toplevel);
			if (fallback !== null) name = fallback;
		}
		const value = name === "" ? void 0 : name;
		if (record.value !== value) notify?.();
		return value;
	});
}

/**
 * toplevel+branch -> { ahead, behind } against the branch's BASE (origin/main,
 * then origin/master). Cached and refreshed out of band, like the default branch.
 *
 * The branch's relation to its base used to be detail-only (`detail=1`, the chip's
 * hover card). The IDLE icon's colour needs it on EVERY response: green when no
 * commit is ahead of the base, amber when some are. Reading it in only one path
 * made the chip and the row say green while the card said amber — the same
 * checkout, two answers. A rev-list per refresh is too expensive on the hot path,
 * so the first read may answer without the relation and the next one carries it.
 */
const baseRelationState = new Map();

/** The cached branch-vs-base relation, kicking a refresh when stale. Never throws. */
function baseRelationFor(toplevel, branch, notify) {
	return singleFlight(baseRelationState, toplevel + "\u0000" + branch, {
		ttlMs: config.defaultBranchTtlMs,
		keepValue: true,
		serve: (state) => state.value
	}, async (record) => {
		const candidate = await originBaseName(toplevel);
		if (candidate === null) return void 0;
		const base = "origin/" + candidate;
		const out = await runGit(toplevel, ["rev-list", "--count", "--left-right", base + "...HEAD"]);
		const [behind, ahead] = (out.stdout ?? "").trim().split("\t").map((v) => Number.parseInt(v, 10));
		if (!Number.isFinite(ahead) || !Number.isFinite(behind)) return void 0;
		const value = { ahead, behind, base: candidate };
		if (record.value?.ahead !== value.ahead || record.value?.behind !== value.behind) notify?.();
		return value;
	});
}

/** lastFetchAt per toplevel; in-flight promise per toplevel collapses races. */
const fetchState = new Map();
/**
 * Refresh the remote-tracking refs for toplevel, bounded by TTL. Resolves
 * true only when a fetch actually ran and succeeded; every failure mode
 * (TTL fresh, no upstream configured, git failure, timeout) resolves false
 * and the caller just serves the status it already has. The in-flight map
 * means concurrent requests share one fetch instead of stampeding.
 */
async function maybeFetch(toplevel) {
	return singleFlight(fetchState, toplevel, {
		ttlMs: config.fetchTtlMs,
		// a lapsed-but-idle caller is served "nothing fetched"; only an in-flight
		// fetch is worth sharing
		serve: (state) => (state.inFlight ?? false)
	}, async () => {
		// --no-tags --prune: refs-only refresh, cheapest correct form.
		// No remote name: `git fetch` uses the branch's configured upstream,
		// and a bare `fetch --all` would probe every remote for every badge.
		// GIT_TERMINAL_PROMPT=0: a credential prompt must never hang the route.
		const out = await runGit(toplevel, ["fetch", "--quiet", "--no-tags", "--prune"], {
			env: { GIT_TERMINAL_PROMPT: "0" },
			// measured real-world fetch is ~3s on SSH; the status-call 3s budget
			// would kill healthy fetches on a slow link. 8s is the worst-case
			// route latency, paid at most once per fetchTtlMs per workspace.
			timeout: config.fetchTimeoutMs
		});
		return out.stdout !== null;
	});
}
//#endregion

//#region PR / CI status (gh)
/**
 * GitHub pull-request and check state for the current branch, read through the
 * user's own `gh` CLI.
 *
 * Why the CLI and not the REST API: `gh` already owns the user's credentials in
 * its own config, so this plugin never reads, stores, caches or forwards a
 * token. There is no secret here to leak and no OAuth flow to maintain — and a
 * machine that has never authenticated `gh` simply gets no PR token.
 *
 * Degradation is a MISSING FIELD, never an error. A machine without `gh`, a
 * logged-out `gh`, a remote that is not GitHub, an offline network, a forge rate
 * limit, unparseable output and a timed-out call all produce exactly the same
 * response: no `pr` key at all. That is the honest answer, because in every one
 * of those cases the badge has nothing to say — and a caller that could tell
 * "no PR" from "no gh" would still not know what to draw.
 *
 * Like the fetch above this is TTL-bounded and NEVER awaited by the route: the
 * cached value is served immediately and a refresh that CHANGES it notifies
 * subscribers, so the request that lapses the window carries the previous answer
 * and the follow-up carries the new one. A forge round trip must never become
 * badge latency.
 */
/** toplevel -> { lastAttemptAt, inFlight, value }; `value` undefined = nothing to say. */
const prState = new Map();


/**
 * Does `origin` point at github.com? A cheap LOCAL call, so a non-GitHub repo
 * never pays for a `gh` process. Deliberately scoped to origin: that is the
 * remote `gh` itself resolves the repository from, so agreeing with it here is
 * what keeps the two from disagreeing later.
 */
async function originIsGitHub(toplevel) {
	const out = await runGit(toplevel, ["remote", "get-url", "origin"]);
	if (out.stdout === null) return false;
	return /(^|[/@.])github\.com[:/]/i.test(out.stdout.trim());
}

/**
 * Reduce a `statusCheckRollup` to ONE worst-case state, so the chip needs a
 * single colour rather than a list.
 *
 * Two entry shapes share the array: a CheckRun carries `status` + `conclusion`,
 * a StatusContext carries `state` alone. A single failure outweighs any number
 * of successes and pending checks — "mostly passing" is not a thing a red/green
 * token can express — so failure returns immediately and pending only wins over
 * an otherwise all-successful set.
 */
function summarizeChecks(checks) {
	let sawPending = false;
	for (const check of checks) {
		const state = String(check?.state ?? "").toUpperCase();
		const status = String(check?.status ?? "").toUpperCase();
		const conclusion = String(check?.conclusion ?? "").toUpperCase();
		const failed =
			["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(state) ||
			["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(conclusion);
		if (failed) return "failing";
		// unfinished: a CheckRun that has not completed, or a StatusContext PENDING
		if (state === "PENDING" || (status !== "" && status !== "COMPLETED")) sawPending = true;
	}
	if (checks.length === 0) return "none";
	return sawPending ? "pending" : "passing";
}

/** The compact PR shape the chip renders, or undefined when there is nothing to say. */
function summarizePr(json) {
	if (json === null || typeof json !== "object") return void 0;
	const number = Number.isFinite(json?.number) ? json.number : void 0;
	if (number === void 0) return void 0;
	const pr = {
		number,
		state: summarizeChecks(Array.isArray(json.statusCheckRollup) ? json.statusCheckRollup : []),
		// draft and review state are separate from CI: a draft with green checks
		// is not ready, and a blocked review is not a failing build
		draft: json.isDraft === true,
		open: String(json.state ?? "OPEN").toUpperCase() === "OPEN"
	};
	// omitted, not present-and-undefined: absence is the contract for "nothing to
	// say" throughout this half, so a consumer tests the key, never the value
	if (typeof json.reviewDecision === "string" && json.reviewDecision !== "") pr.review = json.reviewDecision;
	// GitHub's OWN merge verdict (CLEAN / BLOCKED / BEHIND / DIRTY / DRAFT /
	// UNSTABLE / HAS_HOOKS / UNKNOWN), passed through rather than re-derived here:
	// whether a PR is mergeable depends on branch protection and required reviews,
	// which is the forge's business and not this plugin's to interpret. It is
	// omitted when `gh` did not report it — absence is the contract, as
	// everywhere else in this half.
	if (typeof json.mergeStateStatus === "string" && json.mergeStateStatus !== "") pr.mergeState = json.mergeStateStatus.toUpperCase();
	// The chip links the token to the PR, so `url` is the one field that becomes an
	// `href`: only http(s) is emitted, and anything else is omitted like every
	// other "nothing to say" field, so a payload value cannot reach an anchor as a
	// `javascript:` URL. The client re-checks before it builds the href — this half
	// is the authority on what it vouches for, not the only guard.
	if (typeof json.url === "string" && json.url !== "") {
		try {
			const { protocol } = new URL(json.url);
			if (protocol === "http:" || protocol === "https:") pr.url = json.url;
		} catch {
			// not a URL at all — omitted, exactly like an absent one
		}
	}
	return pr;
}

/**
 * Read PR state for `branch`, or undefined. NEVER throws and never rejects: a
 * forge is an optional luxury, so every failure path is "nothing to say".
 */
async function readPrStatus(toplevel, branch) {
	// a detached HEAD is not a branch `gh` can resolve a PR for
	if (typeof branch !== "string" || branch === "" || branch.startsWith("HEAD")) return void 0;
	if (!(await originIsGitHub(toplevel))) return void 0;
	const out = await (config.prRunner ?? runCli)("gh", ["pr", "view", branch, "--json", "number,state,isDraft,reviewDecision,statusCheckRollup,url,mergeStateStatus"], {
		cwd: toplevel,
		timeout: config.prTimeoutMs,
		// GH_PROMPT_DISABLED: an auth prompt must never hang the refresh (the gh
		// analogue of the git fetch's GIT_TERMINAL_PROMPT=0). The pager vars keep
		// gh from waiting on a pager that will never answer, and NO_COLOR keeps
		// escape codes out of the JSON.
		env: { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_PAGER: "cat", NO_COLOR: "1" }
	});
	if (out.stdout === null) return void 0;
	let json;
	try {
		json = JSON.parse(out.stdout);
	} catch {
		return void 0;
	}
	return summarizePr(json);
}

/**
 * PR state for toplevel: the value to serve NOW (possibly undefined, possibly
 * stale), spawning an out-of-band refresh when the TTL has lapsed. `notify` is
 * called only when the refreshed value CHANGES, so an unchanged answer costs one
 * forge call per TTL and zero SSE traffic.
 *
 * Keyed by BRANCH as well as toplevel: a checkout inside the TTL window would
 * otherwise be served the PR of the branch it was on when the window opened.
 */
function prStatusFor(toplevel, branch, notify) {
	if (config.prStatus === "off") return void 0;
	const key = toplevel + "\u0000" + branch;
	return singleFlight(prState, key, {
		ttlMs: config.prTtlMs,
		keepValue: true,
		// the previous answer is served while a refresh runs, so a forge round
		// trip is never route latency
		serve: (state) => state.value
	}, async (record) => {
		const value = await readPrStatus(toplevel, branch).catch(() => void 0);
		const changed = JSON.stringify(record.value ?? null) !== JSON.stringify(value ?? null);
		if (changed) notify(toplevel);
		return value;
	});
}

/**
 * GitHub-login health for setup: `gh` missing or logged out. The verdict is
 * cached by toplevel and refreshed out of band, like the PR read. Only a
 * GitHub origin asks for it. A timeout produces no issue, not a false one.
 */
const ghHealthState = new Map();

async function readGhHealth(toplevel) {
	const out = await (config.ghHealthRunner ?? config.prRunner ?? runCli)("gh", ["auth", "status"], {
		cwd: toplevel,
		timeout: config.ghHealthTimeoutMs,
		env: { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_PAGER: "cat", NO_COLOR: "1" }
	});
	if (out.missing === true) return { code: "gh-missing" };
	if (out.stdout === null) return out.exitCode === void 0 ? undefined : { code: "gh-signed-out" };
	return { code: "gh-ok" };
}

function ghHealthFor(toplevel, notify) {
	if (config.prStatus === "off") return undefined;
	return singleFlight(ghHealthState, toplevel, {
		ttlMs: config.ghHealthTtlMs,
		keepValue: true,
		serve: (state) => state.value
	}, async (record) => {
		const value = await readGhHealth(toplevel).catch(() => void 0);
		const changed = JSON.stringify(record.value ?? null) !== JSON.stringify(value ?? null);
		if (changed) notify?.(toplevel);
		return value;
	});
}
//#endregion

/**
 * Parse `git status --porcelain=v2 --branch` output.
 * Headers: `# branch.head <name>` (or `(detached)`), `# branch.upstream
 * <name>`, `# branch.ab +ahead -behind`. Records per path: `1`/`2` carry the
 * two-column XY status (X = index/staged, Y = worktree), `u` unmerged,
 * `?` untracked.
 */
/** Relative path shortened to its last two segments — the hover-name contract. */
function shortenPath(name) {
	const parts = name.split("/");
	return parts.length <= 2 ? name : parts.slice(-2).join("/");
}

/**
 * Convert a remote URL to the hosted repo's WEB root: https stays https,
 * `ssh://[user@]host[:port]/path` drops the transport port, and
 * `git@host:path` ssh syntax converts. A `.git` suffix is stripped. Null
 * when the URL is none of those forms — the caller decides what a null is worth.
 */
function remoteToWebUrl(raw) {
	const trimmed = raw.trim().replace(/\.git$/u, "");
	const https = trimmed.match(/^https:\/\/([^/]+)\/(.+?)\/?$/u);
	const sshUrl = trimmed.match(/^ssh:\/\/(?:[^@/]+@)?([^:/]+)(?::\d+)?\/(.+?)\/?$/u);
	const ssh = sshUrl === null && !trimmed.startsWith("ssh://") ? trimmed.match(/^[^@]+@([^:]+):(.+)$/u) : null;
	const web = https !== null ? https[1] + "/" + https[2] : sshUrl !== null ? sshUrl[1] + "/" + sshUrl[2] : ssh !== null ? ssh[1] + "/" + ssh[2] : null;
	if (web === null) return null;
	try {
		const url = new URL("https://" + web);
		if (url.protocol === "https:" && url.pathname.length > 1) return url.origin + url.pathname.replace(/\/$/u, "");
	} catch {
		// not a URL we can vouch for
	}
	return null;
}

function parseStatusV2(out) {
	let branch = "HEAD (detached)";
	let unborn = false;
	let upstream;
	let ahead;
	let behind;
	let staged = 0;
	let unstaged = 0;
	let unmerged = 0;
	let untracked = 0;
	const untrackedNames = [];
	const unstagedNames = [];
	const stagedNames = [];
	for (const line of out.split("\n")) {
		if (line.startsWith("# branch.oid ")) {
			if (line.slice(13).trim() === "(initial)") unborn = true;
		} else if (line.startsWith("# branch.head ")) branch = line.slice(14).trim();
		else if (line.startsWith("# branch.upstream ")) upstream = line.slice(18).trim();
		else if (line.startsWith("# branch.ab ")) {
			// no elision comma: element 0 IS "+ahead", element 1 is "-behind"
			const [plus, minus] = line.slice(12).trim().split(" ");
			const a = Number.parseInt((plus ?? "").slice(1), 10);
			const b = Number.parseInt((minus ?? "").slice(1), 10);
			if (Number.isFinite(a)) ahead = a;
			if (Number.isFinite(b)) behind = b;
		} else if (line.startsWith("1 ") || line.startsWith("2 ")) {
			// XY columns: X = index (staged), Y = worktree (unstaged). The path is
			// the LAST field in both record shapes (space-separated, and the path
			// itself may contain spaces), so it is computed once per record and
			// shared by both columns — collected untruncated and capped by the
			// caller, exactly like the untracked names.
			const path = line.startsWith("2 ")
				? line.split("\t").pop().trim()
				: line.split(" ").slice(8).join(" ").trim();
			if (line[2] !== ".") {
				staged += 1;
				if (path !== "") stagedNames.push(path);
			}
			if (line[3] !== ".") {
				unstaged += 1;
				if (path !== "") unstagedNames.push(path);
			}
		} else if (line.startsWith("u ")) unmerged += 1;
		else if (line.startsWith("? ")) {
			untracked += 1;
			// `-uall` prints one `? <path>` per untracked FILE, so the names are
			// the lines themselves — collected untruncated here and capped by the
			// caller, so the hover's "and k more" arithmetic stays honest.
			const name = line.slice(2).trim();
			if (name !== "") untrackedNames.push(name);
		}
	}
	return { branch, unborn, upstream, ahead, behind, staged, unstaged, unmerged, untracked, untrackedNames, unstagedNames, stagedNames };
}

/** Parse a plain (unsigned) `log --format=%h%x09%s%x09%cr` body: hash, subject, relative time. */
function parseCommitLines(stdout) {
	return stdout.trim().split("\n").map((line) => {
		const [hash, subject, when] = line.split("\t");
		return { hash, subject: subject ?? "", when: when ?? "" };
	}).filter((c) => c.hash !== void 0);
}

/**
 * Parse `git worktree list --porcelain`. Blocks of `key value` lines separated by
 * a blank line: `worktree <path>`, `HEAD <sha>`, `branch refs/heads/<name>` (the
 * line is ABSENT when the entry is detached), and the flag lines `bare`, `locked`
 * and `prunable`, which may carry a reason after the key.
 *
 * The last field is the checkout's directory NAME, which is all the badge ever
 * reports — never the path (AGENTS.md rule 7). Git prints the main worktree first,
 * but the caller identifies the checkout it is standing in by comparing `path`
 * against its own toplevel rather than by list position.
 */
function parseWorktreeList(stdout) {
	const entries = [];
	let entry = null;
	const flush = () => {
		if (entry !== null) entries.push({ ...entry, name: basename(entry.path) });
		entry = null;
	};
	for (const raw of String(stdout ?? "").split("\n")) {
		const line = raw.trim();
		if (line === "") {
			flush();
			continue;
		}
		const at = line.indexOf(" ");
		const key = at === -1 ? line : line.slice(0, at);
		const value = at === -1 ? "" : line.slice(at + 1);
		if (key === "worktree") {
			flush();
			entry = { path: value, head: "", branch: void 0, detached: false, bare: false, locked: false, prunable: false };
			continue;
		}
		if (entry === null) continue;
		if (key === "HEAD") entry.head = value;
		else if (key === "branch") entry.branch = value.replace(/^refs\/heads\//, "");
		else if (key === "detached") entry.detached = true;
		else if (key === "bare") entry.bare = true;
		else if (key === "locked") entry.locked = true;
		else if (key === "prunable") entry.prunable = true;
	}
	flush();
	return entries;
}

/**
 * The worktree landscape of the repository `dir` sits in: its toplevel in GIT's
 * own spelling (so it compares exactly against the listed paths, with no
 * spelling guesswork) and every worktree of that repository, main one included.
 *
 * Two cheap local invocations. A failure of either degrades to "no linked
 * worktrees", which leaves the badge on the directory the session actually names
 * rather than substituting a guess.
 */
async function readWorktrees(dir) {
	const top = await runGit(dir, ["rev-parse", "--show-toplevel"]);
	const toplevel = top.stdout === null ? "" : top.stdout.trim();
	if (toplevel === "") return { toplevel: "", worktrees: [] };
	const list = await runGit(dir, ["worktree", "list", "--porcelain"]);
	return { toplevel, worktrees: list.stdout === null ? [] : parseWorktreeList(list.stdout) };
}

/** In-flight worktree probes, so a burst of callers shares one pair of calls. */
const worktreeInFlight = new Map();

/**
 * `readWorktrees` with identical CONCURRENT calls collapsed, the same way
 * `gitStatus` collapses status reads: every session row of one workspace probes
 * the same directory at the same moment. Deliberately no TTL — the probe is two
 * local git calls, and a worktree created a moment ago must be visible at once.
 */
function worktreesFor(dir) {
	return singleFlight(worktreeInFlight, dir, {}, () => readWorktrees(dir));
}

/**
 * In-progress operation markers, in precedence order. Git drops one of these in
 * the per-worktree git dir while an operation is paused; the first match names
 * the operation. `SQUASH_MSG` is listed in its own right because a squash merge
 * records no `MERGE_HEAD`.
 */
const OPERATION_MARKERS = [
	["MERGE_HEAD", "merge"],
	["SQUASH_MSG", "squash"],
	["CHERRY_PICK_HEAD", "cherry-pick"],
	["REVERT_HEAD", "revert"],
	["BISECT_LOG", "bisect"],
	["rebase-merge", "rebase"],
	["rebase-apply", "rebase"],
	["sequencer", "sequencer"]
];

/**
 * Name of the git operation currently paused in gitDir, or null. Markers live in
 * the per-worktree git dir (not the shared one), so the caller passes
 * `rev-parse --absolute-git-dir`. Stat'ing the paths beats eight
 * `rev-parse --git-path` invocations — these are plain existence checks.
 */
function operationMarker(gitDir) {
	if (gitDir === "") return null;
	for (const [marker, operation] of OPERATION_MARKERS) {
		if (existsSync(join(gitDir, marker))) return operation;
	}
	return null;
}

/**
 * The one command a paused operation resumes with. A squash merge records no
 * MERGE_HEAD (its conclusion is an ordinary commit), and bisect's next step is
 * the user's judgement call (good/bad) — it gets a WHY but no command.
 */
const OPERATION_NEXT = {
	merge: "git merge --continue",
	squash: "git commit",
	"cherry-pick": "git cherry-pick --continue",
	revert: "git revert --continue",
	rebase: "git rebase --continue",
	sequencer: "git cherry-pick --continue",
	bisect: void 0
};

/** English reasons for the setup action. The client localizes the same codes. */
const SETUP_REASONS = {
	"not-repository": "this folder is not a git repository yet",
	"git-unavailable": "git is unavailable",
	"identity-missing": "git needs your name and email",
	"no-remote": "this repository has no remote",
	"gh-missing": "the GitHub CLI is not installed",
	"gh-signed-out": "the GitHub CLI is not logged in"
};

/** The human reason for one setup issue, or its code as a fallback. */
function setupIssueReason(issue) {
	return SETUP_REASONS[issue?.code] ?? String(issue?.code ?? "setup");
}

/** Only a git that cannot run is loud. A missing repository or identity is a warning. */
function setupSeverity(issue) {
	return issue?.code === "git-unavailable" ? "error" : "warn";
}

/** A remote URL that points at github.com. A local string test; no network. */
function isGitHubUrl(raw) {
	return /(^|[/@.])github\.com[:/]/i.test(String(raw ?? "").trim());
}

/**
 * The configurable action ranking. Every rule carries a category; the order
 * below (first match wins) is the default, and a user can override it by
 * naming categories in `~/.dsh/git-badge-next.json`:
 *
 *   { "order": ["operation", "unmerged", "conflict", "review", "sync", "publish", "merge", "commit", "checks"] }
 *
 * Any subset in any order; categories not listed rank after the listed ones in
 * default order, unknown names are ignored. Typically edited for you by the
 * agent via `/gh order`.
 *
 * Migration note: `conflict` and `review` were added after an existing user's
 * stored order was written. `normalizeOrder` appends the categories they did
 * not list, so an old seven-category order ranks the two last until the user
 * reorders them in Settings. Nothing re-ranks silently.
 */
const DEFAULT_NEXT_ORDER = ["operation", "unmerged", "conflict", "review", "sync", "publish", "merge", "commit", "checks"];

/** Normalise any order list: known categories first, then the rest in default order. */
function normalizeOrder(order) {
	if (!Array.isArray(order)) return DEFAULT_NEXT_ORDER;
	const known = order.filter((cat) => DEFAULT_NEXT_ORDER.includes(cat));
	return [...known, ...DEFAULT_NEXT_ORDER.filter((cat) => !known.includes(cat))];
}

/**
 * The pre-Config override file. Still honoured as the Config default (a
 * composition default, so a user who configured the JSON keeps their order
 * after the upgrade) and as the fallback when no Config is supplied.
 */
function legacyOrderFile() {
	try {
		const home = process.env.DSH_HOME || join(process.env.HOME || "", ".dsh");
		const raw = JSON.parse(readFileSync(join(home, "git-badge-next.json"), "utf8"));
		return normalizeOrder(raw?.order);
	} catch {
		return DEFAULT_NEXT_ORDER;
	}
}

/**
 * The order field lives in this plugin's own Config as a volatile field. DSH
 * validates it, projects it into the plugin settings page, and stores each
 * edit in the profile patch. The old JSON file seeds the default, so an order
 * written before Config keeps working after the upgrade.
 */
const Config = Schema.object({
	order: Schema.array(Schema.union(DEFAULT_NEXT_ORDER)).default(legacyOrderFile()).volatile()
});

/**
 * The live order. A Host that supplies the Config field reads it on every
 * request, so a write applies with no restart. A bare test with no Config
 * falls back to the legacy JSON file.
 */
let currentOrder = DEFAULT_NEXT_ORDER;
let readOrder = () => currentOrder;

/** Seed the fallback order from the pre-Config JSON file. */
function seedOrder() {
	currentOrder = legacyOrderFile();
	readOrder = () => currentOrder;
}

/**
 * The hover card's "action" row and the (+) menu's picker: every sub-action the
 * checkout justifies, each as a `gh`-skill invocation ({ args, why, what } —
 * what the invocation DOES, why THIS checkout justifies it now), ranked. Pure
 * derivation over fields the status response already carries — no extra git
 * invocations, so it rides the base response.
 *
 * Ranking: rule candidates are collected with a category, then sorted by the
 * configured order (readOrder()) — NOT first-match — so a configuration can, for
 * example, rank "commit" above "sync" without touching code. Ties keep
 * collection order.
 *
 * The new rules this generation adds:
 *   - diverged (ahead AND behind) → `sync`: reconciling means rebase-then-push,
 *     which the agent must confirm step by step — a plain pull would discard
 *     the local-commit context
 *   - merge-ready (`pr.mergeState === "CLEAN"`, GitHub's own verdict, or checks
 *     passing + review approved) → `merge <n>`: the endgame action the old
 *     table could never see
 *
 * Clean, synced, nothing failing → null: the row is omitted entirely, because
 * "no suggestion" is also a suggestion.
 *
 * @returns {{ args: string|null, cat: string, command: string|undefined, why: string, what: string, token: string|null, severity: string|null } | null}
 */
function nextStepRules(info) {
	if (info === void 0 || info === null) return null;
	const setupIssues = Array.isArray(info.setup?.issues) ? info.setup.issues : [];
	const blockingSetup = setupIssues.find((issue) => issue.blocking === true) ?? null;
	if (info.git !== true && blockingSetup === null) return null;
	const noRemote = setupIssues.some((issue) => issue.code === "no-remote");
	const unborn = info.unborn === true;
	const unmerged = info.unmergedFiles || 0;
	const plural = (n) => (n === 1 ? "" : "s");
	const ahead = info.ahead || 0;
	const behind = info.behind || 0;
	const staged = info.stagedFiles || 0;
	const unstaged = info.unstagedFiles || 0;
	const untracked = info.untrackedFiles || 0;
	const dirty = staged + unstaged + untracked;
	const secretTotal = info.secretTotal || (Array.isArray(info.secrets) ? info.secrets.length : 0);
	const rules = [];
	// `args` is the `/gh` invocation, or null for a ROW-ONLY rule the `gh` skill
	// has no verb for (the picker must not offer a verb that does not exist).
	// `token` is the row's one-word imperative for the rule, or null.
	// `severity` is the ONE colour role every surface paints the icon with:
	// error | warn | success | business. The client holds no token-to-colour map,
	// so the chip and the row cannot disagree about how loud a state is.
	const add = (cat, args, why, what, command, token, severity, i18n) => rules.push({ cat, args, why, what, command, token, severity, ...(i18n ?? {}) });

	if (blockingSetup !== null) {
		add("setup", "setup", setupIssueReason(blockingSetup), "finish the git setup", void 0, "setup", setupSeverity(blockingSetup));
	}

	if (secretTotal > 0) {
		const secretWhy = `${secretTotal} possible secret${plural(secretTotal)} in pending changes`;
		add("secret", "secrets", secretWhy, "review possible secrets", void 0, "secret", "error", {
			whyKey: secretTotal === 1 ? "action.why.secrets.one" : "action.why.secrets.other",
			whyParams: { n: secretTotal },
			whatKey: "action.what.secrets"
		});
	}

	if (info.operation !== void 0 && info.operation !== null) {
		const op = String(info.operation);
		add("operation", "next",
			unmerged > 0
				? `${unmerged} unmerged file${plural(unmerged)} blocking the paused ${op}`
				: `a ${op} is paused mid-operation`,
			`resume the paused ${op}`,
			OPERATION_NEXT[op],
			"resume",
			"error",
			{
				whyKey: unmerged > 0
					? (unmerged === 1 ? "action.why.operation-unmerged.one" : "action.why.operation-unmerged.other")
					: "action.why.operation-paused",
				whyParams: unmerged > 0 ? { n: unmerged, op } : { op },
				whatKey: "action.what.operation-resume",
				whatParams: { op }
			});
	}
	if (unmerged > 0) {
		add("unmerged", "next", `${unmerged} unmerged file${plural(unmerged)} to resolve`, "resolve the unmerged files (with you)", "git status", "resolve", "error", {
			whyKey: unmerged === 1 ? "action.why.unmerged.one" : "action.why.unmerged.other",
			whyParams: { n: unmerged },
			whatKey: "action.what.unmerged"
		});
	}
	if (behind > 0 && ahead > 0) {
		add("sync", "sync", `${ahead} ahead, ${behind} behind — diverged`, "rebase your commits onto upstream and push (asks before any force)", void 0, "sync", "business", {
			whyKey: "action.why.sync-diverged",
			whyParams: { ahead, behind },
			whatKey: "action.what.sync"
		});
	} else if (behind > 0) {
		add("sync", "pull", `${behind} behind ${info.upstream ?? "upstream"}`, "update this branch from upstream", "git pull --ff-only", "pull", "business", {
			whyKey: "action.why.behind",
			whyParams: { n: behind, upstream: info.upstream ?? "upstream" },
			whatKey: "action.what.pull"
		});
	}
	// The upstream is `<remote>/<branch>`. A branch created from `origin/main`
	// tracks origin/main, and a bare `git push` is refused there under the default
	// `push.default=simple`, because the upstream branch name does not match the
	// local branch name. Treat that as "publish under its own name", which pushes
	// AND repairs the tracking in one step.
	const upstreamSlash = typeof info.upstream === "string" ? info.upstream.indexOf("/") : -1;
	const upstreamRemote = upstreamSlash > 0 ? info.upstream.slice(0, upstreamSlash) : "origin";
	const upstreamBranch = upstreamSlash > 0 ? info.upstream.slice(upstreamSlash + 1) : void 0;
	const upstreamNamesOtherBranch = typeof info.branch === "string" && info.branch !== ""
		&& upstreamBranch !== void 0 && upstreamBranch !== info.branch;
	if (!noRemote && !unborn && info.upstream === void 0 && dirty > 0) {
		add("publish", "push", "no upstream configured", `publish ${info.branch} for the first time`, `git push -u origin ${info.branch}`, "push", "business", {
			whyKey: "action.why.no-upstream",
			whatKey: "action.what.publish-first",
			whatParams: { branch: info.branch }
		});
	} else if (ahead > 0 && upstreamNamesOtherBranch) {
		add("publish", "push", `${ahead} ahead of ${info.upstream} (tracks a different branch)`, `publish ${info.branch} under its own name and set its upstream`, `git push -u ${upstreamRemote} ${info.branch}`, "push", "business", {
			whyKey: "action.why.publish-other",
			whyParams: { n: ahead, upstream: info.upstream },
			whatKey: "action.what.publish-own",
			whatParams: { branch: info.branch }
		});
	} else if (ahead > 0) {
		add("publish", "push", `${ahead} ahead of ${info.upstream ?? "upstream"}`, "push local commits to the remote", "git push", "push", "business", {
			whyKey: "action.why.ahead",
			whyParams: { n: ahead, upstream: info.upstream ?? "upstream" },
			whatKey: "action.what.push"
		});
	}
	const pr = info.pr === void 0 || info.pr === null ? void 0 : info.pr;
	const hasPr = pr !== void 0 && pr.number !== void 0;
	const openPr = hasPr && pr.open !== false;
	// PR states no `/gh` verb covers: ROW-ONLY rules. They carry the row's token
	// and `args: null`, so they triage on the row without the picker offering a
	// verb the skill does not have. They ride the same ranking as everything
	// else, so a row-only rule can sit above the first picker-eligible one.
	if (openPr) {
		if (pr.mergeState === "DIRTY") {
			add("conflict", null, `pull request ${pr.number} conflicts with its base`, `resolve the conflict on pull request ${pr.number}`, void 0, "resolve", "error", {
				whyKey: "action.why.pr-conflict",
				whyParams: { n: pr.number },
				whatKey: "action.what.pr-conflict",
				whatParams: { n: pr.number }
			});
		}
		if (pr.review === "CHANGES_REQUESTED") {
			add("review", null, `changes requested on pull request ${pr.number}`, `address the review on pull request ${pr.number}`, void 0, "review", "warn", {
				whyKey: "action.why.pr-changes",
				whyParams: { n: pr.number },
				whatKey: "action.what.pr-changes",
				whatParams: { n: pr.number }
			});
		} else if (pr.review === "REVIEW_REQUIRED") {
			add("review", null, `pull request ${pr.number} needs a review`, `get pull request ${pr.number} reviewed`, void 0, "review", "warn", {
				whyKey: "action.why.pr-review",
				whyParams: { n: pr.number },
				whatKey: "action.what.pr-review",
				whatParams: { n: pr.number }
			});
		}
		if (pr.mergeState === "BEHIND") {
			add("sync", null, `pull request ${pr.number} is behind its base`, `update pull request ${pr.number} from its base`, void 0, "update", "business", {
				whyKey: "action.why.pr-behind",
				whyParams: { n: pr.number },
				whatKey: "action.what.pr-behind",
				whatParams: { n: pr.number }
			});
		}
	}
	if (openPr && (pr.mergeState === "CLEAN" || (pr.state === "passing" && pr.review === "APPROVED"))) {
		add("merge", `merge ${pr.number}`, `pull request ${pr.number} is ready to merge`, `merge pull request ${pr.number} (squash)`, void 0, "merge", "success", {
			whyKey: "action.why.pr-merge",
			whyParams: { n: pr.number },
			whatKey: "action.what.pr-merge",
			whatParams: { n: pr.number }
		});
	}
	if (dirty > 0 && secretTotal === 0) {
		const parts = [
			staged > 0 ? `${staged} staged` : null,
			unstaged > 0 ? `${unstaged} unstaged` : null,
			untracked > 0 ? `${untracked} untracked` : null
		].filter(Boolean).join(", ");
		const command = staged > 0
			? "git commit"
			: untracked > 0 && unstaged === 0
				? "git add -A && git commit"
				: "git add -p && git commit";
		add("commit", "commit", `work to commit: ${parts}`, staged > 0 ? "commit the staged changes" : "stage and commit the working changes", command, "commit", "business", {
			whyKey: "action.why.commit",
			whatKey: staged > 0 ? "action.what.commit-staged" : "action.what.commit-working"
		});
	}
	if (unborn && dirty === 0) {
		add("commit", null, "no commits yet — add a file to save", "add a file, then commit it", void 0, "commit", "warn", {
			whyKey: "action.why.unborn",
			whatKey: "action.what.unborn"
		});
	}
	if (hasPr && pr.state === "failing") {
		add("checks", `checks ${pr.number}`, `checks failing on #${pr.number}`, "watch the CI checks on pull request " + pr.number, `gh pr checks ${pr.number} --watch`, "fix CI", "error", {
			whyKey: "action.why.checks",
			whyParams: { n: pr.number },
			whatKey: "action.what.checks",
			whatParams: { n: pr.number }
		});
	}

	// STANDING options: never ranked, never the primary suggestion — they are
	// things you may do, not things the checkout is asking for. `pr view` exists
	// whenever a pull request does; `pr` (create) only for a pushed branch that
	// is not the default; `clean` last and flagged, because a destructive verb
	// whose intent git status cannot reveal must never be suggested.
	const standing = [];
	if (noRemote && !unborn) {
		standing.push({
			args: "publish",
			why: "this work exists only on this computer",
			what: "publish the repository to GitHub",
			whyKey: "action.why.no-remote",
			whatKey: "action.what.publish-github"
		});
	}
	if (blockingSetup === null && setupIssues.length > 0) {
		standing.push({
			args: "setup",
			why: setupIssueReason(setupIssues[0]),
			what: "finish the git setup"
		});
	}
	if (hasPr) {
		standing.push({
			args: `pr view ${pr.number}`,
			why: `open pull request #${pr.number}`,
			what: `show pull request ${pr.number} on GitHub`,
			whyKey: "action.why.pr-view",
			whyParams: { n: pr.number },
			whatKey: "action.what.pr-view",
			whatParams: { n: pr.number }
		});
	} else if (ahead === 0 && behind === 0 && info.upstream !== void 0 && dirty === 0 && info.defaultBranch !== true) {
		standing.push({
			args: "pr",
			why: "branch is pushed and has no pull request",
			what: "open a pull request for this branch",
			whyKey: "action.why.pr-create",
			whatKey: "action.what.pr-create"
		});
	}
	if (untracked > 0) {
		standing.push({
			args: "clean",
			why: `${untracked} untracked file${plural(untracked)}`,
			what: "remove untracked files — lists them and asks first",
			whyKey: untracked === 1 ? "action.why.clean.one" : "action.why.clean.other",
			whyParams: { n: untracked },
			whatKey: "action.what.clean",
			danger: true
		});
	}

	const order = readOrder();
	const rank = (cat) => {
		// Setup and secrets are preconditions, not reorderable classes: setup leads,
		// then secrets.
		if (cat === "setup") return -2;
		if (cat === "secret") return -1;
		const at = order.indexOf(cat);
		return at === -1 ? order.length : at;
	};
	const ranked = [...rules].sort((a, b) => rank(a.cat) - rank(b.cat)).slice(0, 5);
	return { ranked, standing };
}

/**
 * Every action the checkout justifies, in order — the ONE list both surfaces
 * render: the card shows the primary entry, the (+) picker lists them all.
 *
 * The server owns the whole list because both halves previously carried their
 * own copy of these conditions and drifted: the card promoted a client-only
 * extra into its action row, and `/gh pr` was offered on the default branch.
 * One authority, one list, no reconciliation.
 *
 * Exactly one entry can be `primary` (the top RANKED rule that has a `/gh`
 * verb) or none at all — a clean, synced checkout has actions (look at the PR,
 * clean up) but no suggestion, because "no suggestion" is also a suggestion.
 *
 * `rowToken` is the row's own verdict: the first ranked rule with a non-null
 * `token`. It may name a ROW-ONLY rule (a PR conflict, a requested review) that
 * never enters `actions`, so the row triages while the chip and picker offer
 * only real actions. `rowWhy` is that same rule's reason, so a surface with no
 * room for the word (the leading glyph) can say WHY on hover. `rowSeverity` is
 * the same rule's colour role, so every surface paints the icon the same way.
 * With NO rule at all the three become the idle verdict: the token `in sync`,
 * a reason, and a severity that is `success` when no commit is ahead of the base
 * and `warn` when some are. Only a non-repository returns null.
 *
 * @returns {{ actions: Array<{args, why, what, command?, danger?, primary?}>, next: object|null, rowToken: string|null, rowWhy: string|null, rowSeverity: string|null }}
 */
function nextActions(info) {
	const built = nextStepRules(info);
	if (built === null) return { actions: [], next: null, rowToken: null, rowWhy: null, rowWhyKey: null, rowWhyParams: null, rowSeverity: null };
	const { ranked, standing } = built;
	// Row-only rules carry `args: null` and are dropped here: the picker must
	// never offer a `/gh` verb the skill does not have.
	const offerable = ranked.filter((rule) => typeof rule.args === "string");
	const actions = [
		...offerable.map((rule, index) => ({
			args: rule.args,
			why: rule.why,
			what: rule.what,
			...(rule.whyKey === void 0 ? {} : { whyKey: rule.whyKey }),
			...(rule.whyParams === void 0 ? {} : { whyParams: rule.whyParams }),
			...(rule.whatKey === void 0 ? {} : { whatKey: rule.whatKey }),
			...(rule.whatParams === void 0 ? {} : { whatParams: rule.whatParams }),
			...(rule.command === void 0 ? {} : { command: rule.command }),
			...(index === 0 ? { primary: true } : {})
		})),
		...standing
	];
	const primary = actions.find((action) => action.primary === true) ?? null;
	// The winning row rule supplies the token, its reason AND its severity, so the
	// three can never describe different rules.
	const rowRule = ranked.find((rule) => rule.token !== null && rule.token !== void 0) ?? null;
	// NO rule fired: the checkout is idle. With a remote the WORD says "in sync"
	// and the COLOUR says whether work is still unmerged. `mainAhead` counts
	// commits on this branch that its base does not have, so an amber disc means
	// "clean, pushed, and not merged"; green means the branch is the default
	// branch, or its work is already in the base. With NO remote the WORD says
	// "publish" and the reason names the local-only risk. The idle verdict is not
	// a ranked rule. The publish action itself is a standing option. A
	// non-repository still returns null (see above).
	const notMerged = info.mainAhead || 0;
	const noRemote = (Array.isArray(info.setup?.issues) ? info.setup.issues : []).some((issue) => issue.code === "no-remote");
	const unborn = info.unborn === true;
	const publishable = noRemote && !unborn;
	const idle = publishable
		? { why: "this work exists only on this computer", whyKey: "row.why.no-remote", severity: "warn" }
		: unborn
		? { why: "no commits yet — add a file to save", whyKey: "action.why.unborn", severity: "warn" }
		: notMerged > 0
		? {
			why: notMerged + " commit" + (notMerged === 1 ? "" : "s") + " not merged",
			whyKey: notMerged === 1 ? "row.why.unmerged.one" : "row.why.unmerged.other",
			whyParams: { n: notMerged },
			severity: "warn"
		}
		: { why: "clean and matching the remote", whyKey: "row.why.in-sync", severity: "success" };
	return {
		actions,
		next: primary,
		rowToken: rowRule?.token ?? (publishable ? "publish" : "in sync"),
		rowWhy: rowRule?.why ?? idle.why,
		rowWhyKey: rowRule === null ? idle.whyKey : rowRule.whyKey,
		rowWhyParams: rowRule === null ? idle.whyParams : rowRule.whyParams,
		rowSeverity: rowRule?.severity ?? idle.severity
	};
}

/**
 * Attach the ranked action and the row verdict to a status response. One helper
 * keeps the normal, non-repository and git-unavailable paths on the same rules.
 */
function attachDerivedActions(info, wantPr) {
	const { actions, next, rowToken, rowWhy, rowWhyKey, rowWhyParams, rowSeverity } = nextActions(info);
	if (next !== null) info.next = next;
	if (rowToken !== null) info.rowToken = rowToken;
	if (rowWhy !== null) info.rowTokenWhy = rowWhy;
	if (rowWhyKey !== null && rowWhyKey !== void 0) info.rowWhyKey = rowWhyKey;
	if (rowWhyParams !== null && rowWhyParams !== void 0) info.rowWhyParams = rowWhyParams;
	if (rowSeverity !== null) info.rowSeverity = rowSeverity;
	if (wantPr && actions.length > 0) info.actions = actions;
	return info;
}

/**
 * The ✎n NAMES — the one part of the count the numbers cannot answer ("what are
 * these?"). Hover-gated with the rest of detail=1, so no refresh pays for it.
 * Posture: RELATIVE names only (git's own output, never absolute — AGENTS.md
 * rule 7 is relaxed by an inch, not a mile), shortened to the last two path
 * segments, capped at 20 with the total carried separately so the client can
 * say "… and k more" honestly. Staged and unstaged names are TRACKED files: the
 * collapsed untracked retry never affects them, so they ride regardless of
 * untrackedMode.
 */
function attachDetail(info, parsed, untrackedMode) {
	const capped = (names) => names.slice(0, 20).map(shortenPath);
	if (untrackedMode === "all" && parsed.untrackedNames.length > 0) {
		info.untrackedNames = capped(parsed.untrackedNames);
		info.untrackedNamesTotal = parsed.untrackedNames.length;
	}
	if (parsed.unstagedNames.length > 0) {
		info.unstagedNames = capped(parsed.unstagedNames);
		info.unstagedNamesTotal = parsed.unstagedNames.length;
	}
	if (parsed.stagedNames.length > 0) {
		info.stagedNames = capped(parsed.stagedNames);
		info.stagedNamesTotal = parsed.stagedNames.length;
	}
}

/**
 * The signed commit list: mixed newest-first from base...HEAD, each entry signed
 * "+" (only on this branch - the PR's content) or "−" (only on main - what a
 * rebase/merge brings in), git's own left-right verdict mapped onto the diff
 * convention. Capped at 10 with the total from the same base so "... and k more"
 * counts both sides. Called only when a base ref resolved; without one the
 * caller serves the plain HEAD log instead.
 */
async function attachBranchCommits(info, toplevel, baseRef, logHead) {
	if (baseRef !== null) {
		const signedOut = await runGit(toplevel, ["log", "--left-right", "-10", "--format=%m%x09%h%x09%s%x09%cr", baseRef + "...HEAD"]);
		if (signedOut.stdout !== null && signedOut.stdout.trim() !== "") {
			info.branchCommits = signedOut.stdout.trim().split("\n").map((line) => {
				const [marker, hash, subject, when] = line.split("\t");
				return {
					sign: marker === ">" ? "+" : marker === "<" ? "−" : void 0,
					hash,
					subject: subject ?? "",
					when: when ?? ""
				};
			}).filter((c) => c.hash !== void 0);
			const totalOut = await runGit(toplevel, ["rev-list", "--count", baseRef + "...HEAD"]);
			const total = Number.parseInt((totalOut.stdout ?? "").trim(), 10);
			if (Number.isFinite(total)) info.branchCommitsTotal = total;
		}
	} else {
		// already fetched in the batch above — no second invocation
		if (logHead.stdout !== null && logHead.stdout.trim() !== "") {
			info.branchCommits = parseCommitLines(logHead.stdout);
		}
	}
}

/**
 * Local git setup health: missing identity and missing remote. These are two
 * cheap local calls that overlap the status walk. A git call that times out
 * adds no issue rather than a false one.
 */
async function readLocalSetup(toplevel) {
	const [identityOut, remoteOut] = await Promise.all([
		runGit(toplevel, ["config", "--get-regexp", "^user\\.(name|email)$"]),
		runGit(toplevel, ["remote", "-v"])
	]);
	const issues = [];
	const identity = new Set();
	if (identityOut.stdout !== null) {
		for (const line of identityOut.stdout.split("\n")) {
			const match = /^(user\.(?:name|email))\s+(.*)$/u.exec(line);
			if (match !== null && match[2].trim() !== "") identity.add(match[1]);
		}
	}
	if (identityOut.stdout !== null || identityOut.exitCode === 1) {
		const missing = ["user.name", "user.email"].filter((key) => !identity.has(key));
		if (missing.length > 0) issues.push({ code: "identity-missing", blocking: true, missing });
	}
	let originUrl;
	if (remoteOut.stdout !== null) {
		const lines = remoteOut.stdout.split("\n").filter((line) => line.trim() !== "");
		if (lines.length === 0) issues.push({ code: "no-remote", blocking: false });
		for (const line of lines) {
			const tab = line.indexOf("\t");
			if (tab === -1) continue;
			if (line.slice(0, tab) !== "origin") continue;
			originUrl = line.slice(tab + 1).replace(/ \(fetch\)$/u, "");
			break;
		}
	}
	return { issues, originUrl };
}

/**
 * Git status for dir; { git: false } when dir is not a repository,
 * GIT_DEGRADED on transient git failure.
 *
 * Subdirectory workspaces: status is computed from `--show-toplevel`, so a
 * workspace pointing INSIDE a larger repository reports that repository's
 * branch, dirty state, and ahead/behind counts (what git itself considers
 * dirty), not the subdirectory in isolation. Intentional.
 *
 * Worktree identity is reported, not assumed: `isWorktree` marks a linked
 * worktree and `worktreeName` names the checkout. A subdirectory of a linked
 * worktree reports that worktree (the toplevel walk starts above it), which is
 * the same whole-repository rule as above.
 *
 * `wantDetail` serves the input chip's HOVER CARD (recent commits + stash) and
 * `wantPr` its PR/CI token. They are asked for separately and by the chip only,
 * so neither is paid for by a sidebar row refresh: a row needs status and
 * identity, nothing more.
 */
async function gitStatusUncached(dir, wantDetail, wantPr) {
	// one invocation answers both questions: the repository root (so a
	// subdirectory workspace reports the whole repo) and the per-worktree git
	// dir (where the operation markers above live)
	const top = await runGit(dir, ["rev-parse", "--show-toplevel", "--absolute-git-dir"]);
	if (top.stdout === null) {
		// git ran and rejected ("not a repository") is a definitive answer;
		// timeout / missing binary is a setup issue, not an ordinary state.
		const issue = top.exitCode !== void 0
			? { code: "not-repository", blocking: true }
			: { code: "git-unavailable", blocking: true, reason: top.missing === true ? "missing" : "timeout" };
		const info = { git: false, setup: { issues: [issue] } };
		if (top.exitCode === void 0) info.error = GIT_DEGRADED.error;
		return attachDerivedActions(info, wantPr);
	}
	const topLines = top.stdout.trim().split("\n");
	const toplevel = (topLines[0] ?? "").trim();
	if (toplevel === "") {
		return attachDerivedActions({ git: false, setup: { issues: [{ code: "not-repository", blocking: true }] } }, wantPr);
	}
	const gitDir = (topLines[1] ?? "").trim();
	const localSetupPromise = readLocalSetup(toplevel);
	// A linked worktree's git dir carries a `commondir` file pointing back at
	// the shared git dir; a main worktree's does not. Stat'ing it costs nothing
	// extra — `gitDir` came from the invocation above. A submodule also has an
	// out-of-tree git dir but no `commondir`, so it is correctly NOT a worktree.
	const isWorktree = existsSync(join(gitDir, "commondir"));
	// -uall counts untracked FILES; git's default collapses a new directory into
	// a single entry, which is why `✎n` under-reported anyone who added a folder.
	// Routed through config.gitRunner so the suite can force the timeout branch.
	const sample = (untrackedAll) => (config.gitRunner ?? runGit)(toplevel, [
		"--no-optional-locks",
		"status",
		"--porcelain=v2",
		"--branch",
		untrackedAll ? "--untracked-files=all" : "--untracked-files=normal"
	]);
	let untrackedMode = "all";
	let statusOut = await sample(true);
	if (statusOut.timeout) {
		// A pathological tree (a huge unignored directory) must not cost the whole
		// badge: retry collapsed and report which answer was served, rather than
		// degrading — or worse, silently reporting a count the client cannot
		// interpret.
		untrackedMode = "collapsed";
		statusOut = await sample(false);
	}
	if (statusOut.stdout === null) return GIT_DEGRADED;
	const parsed = parseStatusV2(statusOut.stdout);
	// The upstream header is the cheap gate: with no upstream the fetch would be a
	// no-op probe, so skip it. With one, refresh the remote-tracking refs OUT OF
	// BAND rather than before the answer.
	//
	// Blocking here cost ~3.3s per request (measured: `git fetch` over SSH) on every
	// request whose TTL had lapsed — and that is the first refresh after each 60s
	// window, i.e. constantly while someone is editing, which made an edit-triggered
	// badge update take seconds. So: answer now from the refs we already have, and
	// when the background fetch succeeds, notify subscribers — the client refetches,
	// finds the TTL fresh, and picks up the corrected ahead/behind in ~50ms. The
	// cost of the trade is that ahead/behind can lag by up to one fetch.
	if (parsed.upstream !== void 0) {
		void maybeFetch(toplevel)
			.then((fetched) => {
				if (fetched) notifyChange(toplevel);
			})
			.catch(() => {
				/* a failed fetch just means the stale-ref answer stands */
			});
	}
	const dirtyFiles = parsed.staged + parsed.unstaged + parsed.unmerged + parsed.untracked;
	const secretScan = dirtyFiles > 0
		? scanSecrets(toplevel).catch(() => ({ findings: [], total: 0 }))
		: Promise.resolve({ findings: [], total: 0 });
	const info = {
		git: true,
		branch: parsed.branch,
		// True until the first commit exists. The publish action and the push
		// rules wait for that commit.
		unborn: parsed.unborn,
		upstream: parsed.upstream,
		dirty: dirtyFiles > 0,
		changedFiles: parsed.staged + parsed.unstaged,
		stagedFiles: parsed.staged,
		unstagedFiles: parsed.unstaged,
		unmergedFiles: parsed.unmerged,
		untrackedFiles: parsed.untracked,
		untrackedMode,
		operation: operationMarker(gitDir),
		isWorktree,
		// the checkout's own directory name (of the worktree root, so a
		// subdirectory workspace still names the checkout it belongs to)
		worktreeName: basename(toplevel),
		ahead: parsed.ahead,
		behind: parsed.behind
	};
	const localSetup = await localSetupPromise;
	const setupIssues = [...localSetup.issues];
	if (wantPr && config.prStatus !== "off" && localSetup.originUrl !== void 0 && isGitHubUrl(localSetup.originUrl)) {
		const ghHealth = ghHealthFor(toplevel, notifyChange);
		if (ghHealth?.code === "gh-missing") setupIssues.push({ code: "gh-missing", blocking: false });
		else if (ghHealth?.code === "gh-signed-out") setupIssues.push({ code: "gh-signed-out", blocking: false });
	}
	if (setupIssues.length > 0) info.setup = { issues: setupIssues };
	// Is this the repository's DEFAULT branch? main/master with no pull request
	// is that branch's normal state, and "open a pull request for this branch" is
	// nonsense there, so the surfaces suppress it. Cached and refreshed out of
	// band: the flag may be absent on the very first read, present on the next.
	const defaultBranch = defaultBranchFor(toplevel, notifyChange);
	if (defaultBranch !== void 0 && defaultBranch === parsed.branch) info.defaultBranch = true;
	// The branch-vs-base relation rides EVERY response, because the IDLE icon's
	// COLOUR depends on it: green when no commit is ahead of the base, amber when
	// some are. It used to be detail-only, so the chip and the row said green while
	// the hover card said amber. Cached like the default branch, so no refresh pays
	// for a rev-list on the hot path; the first read may answer without it.
	const relation = baseRelationFor(toplevel, parsed.branch, notifyChange);
	if (relation !== void 0) {
		info.mainBranch = relation.base;
		if (relation.ahead > 0 || relation.behind > 0) {
			info.mainAhead = relation.ahead;
			info.mainBehind = relation.behind;
		}
	}
	// Resolved inside the detail block; the PR-token hover below reuses it, so it
	// is declared here rather than scoped to that block.
	let baseRef = null;
	if (wantDetail) {
		attachDetail(info, parsed, untrackedMode);
		// The signed commit list and the counts-vs-main row: ahead/behind against origin/main (then
		// origin/master) is the merge-state line — "3 ahead, 0 behind" reads as
		// "this is the PR's content"; "0 ahead, 5 behind" as "stale, rebase
		// first". One rev-list --left-right, hover-gated like everything here,
		// absent entirely when both are zero (in sync needs no row).
		// The repo's WEB URL — the branch hover links the branch name to the
		// compare view (`<repo>/compare/<base>...<branch>`), and that URL must be
		// vouched for like pr.url is: http(s) only, rebuilt from the parsed parts
		// so no payload value can reach an anchor as a scheme. Derived from
		// `remote get-url origin` with ssh syntax converted; absent when there is
		// no origin or the URL is not recognisably a hosted repo.
		// These reads are independent — one batch, so hover latency is the
		// longest call rather than their sum. `logHead` is the plain HEAD log
		// the no-base-branch fallback below serves as the branch's commit list;
		// the only dependent calls (the left-right count and the signed log both
		// need a probed base ref) run after the batch and tolerate failure.
		const [remoteUrl, probeMain, probeMaster, logHead, stashOut] = await Promise.all([
			runGit(toplevel, ["remote", "get-url", "origin"]),
			runGit(toplevel, ["rev-parse", "--verify", "--quiet", "origin/main"]),
			runGit(toplevel, ["rev-parse", "--verify", "--quiet", "origin/master"]),
			runGit(toplevel, ["log", "-10", "--format=%h%x09%s%x09%cr", "HEAD"]),
			runGit(toplevel, ["stash", "list"])
		]);
		if (remoteUrl.stdout !== null && remoteUrl.stdout.trim() !== "") {
			info.repoUrl = remoteToWebUrl(remoteUrl.stdout);
		}
		baseRef = probeMain.stdout !== null && probeMain.stdout.trim() !== ""
			? "origin/main"
			: probeMaster.stdout !== null && probeMaster.stdout.trim() !== "" ? "origin/master" : null;
		if (baseRef !== null && info.repoUrl !== void 0) {
			const baseName = baseRef.replace(/^origin\//u, "");
			try {
				const compare = new URL(info.repoUrl + "/compare/" + encodeURIComponent(baseName) + "..." + encodeURIComponent(info.branch));
				if (compare.protocol === "https:") info.compareUrl = compare.href;
			} catch {
				// absent rather than wrong
			}
		}
		if (baseRef !== null) {
			info.mainBranch = baseRef.replace(/^origin\//u, "");
			const lrOut = await runGit(toplevel, ["rev-list", "--count", "--left-right", baseRef + "...HEAD"]);
			const [mBehind, mAhead] = (lrOut.stdout ?? "").trim().split("\t").map((v) => Number.parseInt(v, 10));
			if (Number.isFinite(mBehind) && Number.isFinite(mAhead) && (mBehind > 0 || mAhead > 0)) {
				info.mainAhead = mAhead;
				info.mainBehind = mBehind;
			}
		}
		await attachBranchCommits(info, toplevel, baseRef, logHead);
		if (stashOut.stdout !== null) {
			const count = stashOut.stdout.split("\n").filter((l) => l.trim() !== "").length;
			if (count > 0) info.stashCount = count;
		}
	}
	// PR / CI is the INPUT CHIP's business, so it is asked for explicitly
	// (`?pr=1`) rather than paid for by every sidebar row: a row that surveys
	// twenty workspaces must not spawn twenty forge processes. Served from the
	// TTL cache and refreshed out of band, exactly like the fetch above — the
	// forge round trip is never route latency.
	if (wantPr) {
		const pr = prStatusFor(toplevel, parsed.branch, notifyChange);
		if (pr !== void 0) info.pr = pr;
	}
	// The ranked suggestion AND the row's token ride EVERY response (both are
	// pure derivation, and the sidebar row now reads the node half's token
	// instead of re-deriving it); the full action list is sent only for `pr=1`,
	// the surfaces that have a picker, so a row's payload stays lean.
	const secretResult = await secretScan;
	if (secretResult.total > 0) {
		info.secrets = secretResult.findings.slice(0, 20);
		info.secretTotal = secretResult.total;
	}
	return attachDerivedActions(info, wantPr);
}

/** In-flight status reads, so N callers asking at once share one `git status`. */
const statusInFlight = new Map();

/**
 * Status for dir, with identical CONCURRENT reads collapsed into one. That is the
 * shape a burst of sidebar session rows produces when they mount together: N rows
 * of one workspace resolve to the same directory, and without this they would run
 * N `git status` walks of the same tree at the same instant. Deliberately NO
 * completed-read cache: one that outlived the call would let a caller that
 * mutates a repository and asks again read a stale answer, and correctness of a
 * *status* badge outranks saving a walk.
 */
function gitStatus(dir, wantDetail, wantPr) {
	const key = dir + "\u0000" + (wantDetail === true) + "\u0000" + (wantPr === true);
	return singleFlight(statusInFlight, key, {}, () => gitStatusUncached(dir, wantDetail, wantPr));
}

//#region git-state watcher
/**
 * One recursive watcher per workspace, plus a second one when the git dir lives
 * outside the workspace (a linked worktree). Any event under either (HEAD swap,
 * index write, ref update, worktree save) marks the workspace dirty; a 200ms
 * debounce collapses burst events (a single `git commit` touches index, refs,
 * COMMIT_EDITMSG, objects…) into one notification.
 */
const watchers = new Map();
const changeListeners = new Set();
/** Open SSE responses, so plugin unload can end them instead of leaking them. */
const openStreams = new Set();

function notifyChange(key) {
	// `workspace` lets a client that asked by id match the event without ever
	// knowing a filesystem path; `path` stays for debugging and other consumers.
	const payload = { path: key, workspace: watchers.get(key)?.workspaceId };
	for (const fn of changeListeners) {
		try {
			fn(payload);
		} catch {
			/* a dead SSE subscriber must never break the others */
		}
	}
}

/**
 * Tear down one SSE stream. Idempotent: `req` and `res` both fire `close` and
 * the plugin disposer can race them, so membership in openStreams is the single
 * source of truth for "still open".
 */
function closeStream(stream) {
	try {
		stream.close();
	} catch {
		/* already gone */
	}
}

/**
 * Close every watcher attached to a record, leaving the record itself in place
 * — the retry backoff and the degraded poll live on it. Tolerates a record
 * whose watchers were never established, so every record shape is safe.
 */
function closeWatchers(record) {
	for (const watcher of [record.watcher, record.extra, record.gitInitWatcher]) {
		if (watcher === null || watcher === void 0) continue;
		try {
			watcher.close();
		} catch {
			/* already closed */
		}
	}
	record.watcher = null;
	record.extra = null;
	record.gitInitWatcher = null;
}

function unwatchWorkspace(key) {
	const record = watchers.get(key);
	if (record === void 0) return;
	watchers.delete(key);
	closeWatchers(record);
	if (record.timer !== void 0) clearTimeout(record.timer);
	if (record.poll !== void 0) clearInterval(record.poll);
	if (record.gitInitPoll !== void 0) clearInterval(record.gitInitPoll);
}

/**
 * Change-detection key for a workspace whose watcher failed. Deliberately cheap:
 * it runs every `config.pollFallbackMs`, so the `-uall` walk is off the table.
 * `status` covers worktree + index, the refs fingerprint covers what a fetch or
 * an external checkout moves, and the marker stat covers an in-progress
 * operation (which porcelain status does not report).
 *
 * The price of the cheap status: a new file inside an ALREADY untracked
 * directory does not change the key, so on a broken-watcher workspace that case
 * waits for the client's 60s poll. Recorded in TESTING.md rather than papered
 * over with a `-uall` walk every few seconds. The git dir is resolved once and
 * cached on the record.
 *
 * Resolves null when git could not run this tick; the caller keeps the previous
 * key and tries again.
 */
async function fallbackStateKey(root, record) {
	const status = await runGit(root, [
		"--no-optional-locks",
		"status",
		"--porcelain=v2",
		"--branch",
		"--untracked-files=normal"
	]);
	if (status.stdout === null) return null;
	if (record.gitDir === void 0) {
		const dir = await runGit(root, ["rev-parse", "--absolute-git-dir"]);
		record.gitDir = dir.stdout === null ? "" : dir.stdout.trim();
	}
	const refs = await runGit(root, ["for-each-ref", "--format=%(refname)%(objectname)", "refs/heads", "refs/remotes"]);
	return [status.stdout, refs.stdout ?? "", operationMarker(record.gitDir) ?? ""].join("\u0000");
}

/**
 * Start the degraded-mode poll for a workspace whose watcher could not be
 * established, or later errored. Only ever called for a workspace that HAS a
 * .git — a directory without one is not a repository, so polling it would be
 * waste; the retry backoff keeps re-checking that case instead.
 *
 * The interval is unref'd so a forgotten one can never hold the process open
 * (test runs included); `unwatchWorkspace` clears it properly.
 */
function startFallbackPoll(key, root) {
	const record = watchers.get(key);
	if (record === void 0 || record.poll !== void 0) return;
	const tick = () => {
		void (async () => {
			const current = watchers.get(key);
			if (current === void 0) return;
			const next = await fallbackStateKey(root, current).catch(() => null);
			if (next === null) return;
			// the first tick only sets a baseline: a fresh subscriber fetches on
			// mount, so there is nothing to announce yet
			if (current.pollKey !== void 0 && current.pollKey !== next) notifyChange(key);
			current.pollKey = next;
		})();
	};
	record.poll = setInterval(tick, config.pollFallbackMs);
	if (typeof record.poll.unref === "function") record.poll.unref();
	// Baseline immediately rather than one interval from now, so a change landing
	// right after the watcher died is still noticed on the following tick instead
	// of being baked into the baseline and never announced.
	tick();
}

/**
 * The out-of-tree git dir for a workspace whose `.git` is a FILE rather than a
 * directory — a linked worktree (`<main>/.git/worktrees/<name>`) or a submodule
 * (`<parent>/.git/modules/<name>`). Git writes the index, HEAD and reflogs
 * THERE, so a watcher on the worktree root alone never sees a stage, commit or
 * checkout in a linked worktree; it only ever catches file edits. (Symptom
 * before this fix: a worktree's badge moved only on a save or the client's 60s
 * poll, never on commit.) Reading the gitfile mirrors git's own resolution,
 * costs one small read at watch setup rather than another `rev-parse`, and stays
 * correct for submodules. Returns null for a main worktree, whose `.git` is a
 * directory already covered by the root watch.
 */
function outerGitDir(root) {
	let content;
	try {
		// Reading the DIRECTORY `.git` of a main worktree raises EISDIR, which is
		// the "no out-of-tree git dir" answer; a `.git` symlink to a gitfile
		// still reads, where an isFile() stat would have followed it instead.
		content = readFileSync(join(root, ".git"), "utf8");
	} catch {
		return null;
	}
	const match = /^gitdir:\s*(.+?)\s*$/m.exec(content);
	if (match === null) return null;
	const target = match[1];
	return isAbsolute(target) ? target : resolve(root, target);
}

function watchWorkspace(root, key, workspaceId) {
	const existing = watchers.get(key);
	if (existing !== void 0) {
		// A non-repository workspace watches its root for .git, or keeps a timer
		// when that watcher cannot run. Either path upgrades itself.
		if (existing.gitInitWatcher !== void 0 || existing.gitInitPoll !== void 0) {
			existing.workspaceId = workspaceId;
			return;
		}
		// live watcher, or a failed attempt still inside its retry backoff
		if (existing.watcher !== null || Date.now() - existing.failedAt < config.watchRetryMs) {
			existing.workspaceId = workspaceId;
			return;
		}
		// retrying: the degraded poll is replaced by a real watcher, or by a
		// fresh one created below
		if (existing.poll !== void 0) clearInterval(existing.poll);
		watchers.delete(key);
	}
	// A non-repository gets a non-recursive root watcher. It ignores every entry
	// except .git, so `git init` upgrades the badge to the repository watcher at
	// once. If fs.watch cannot run, a 1s .git check takes over.
	if (!existsSync(join(root, ".git"))) {
		const record = { watcher: null, extra: null, failedAt: Date.now(), timer: void 0, workspaceId };
		watchers.set(key, record);
		const upgrade = () => {
			if (watchers.get(key) !== record) return;
			closeWatchers(record);
			if (record.gitInitPoll !== void 0) clearInterval(record.gitInitPoll);
			watchers.delete(key);
			watchWorkspace(root, key, record.workspaceId);
			notifyChange(key);
		};
		const useTimer = () => {
			if (record.gitInitPoll !== void 0) return;
			const tick = () => {
				if (watchers.get(key) !== record) return;
				if (!existsSync(join(root, ".git"))) return;
				upgrade();
			};
			record.gitInitPoll = setInterval(tick, config.gitInitPollMs);
			if (typeof record.gitInitPoll.unref === "function") record.gitInitPoll.unref();
			tick();
		};
		try {
			const gitInitWatcher = watch(root, { recursive: false }, (_eventType, filename) => {
				if (filename !== null && filename !== void 0 && String(filename) !== ".git") return;
				if (!existsSync(join(root, ".git"))) return;
				upgrade();
			});
			gitInitWatcher.on("error", () => {
				if (watchers.get(key) !== record) return;
				closeWatchers(record);
				useTimer();
			});
			record.gitInitWatcher = gitInitWatcher;
		} catch {
			record.gitInitWatcher = null;
			useTimer();
		}
		// .git can appear between the first check and the watcher above.
		if (existsSync(join(root, ".git"))) upgrade();
		return;
	}
	// Both watchers share one debounce and one failure path. Either dying means
	// this workspace can no longer be trusted to be event-driven, so both are
	// dropped and the degraded poll covers it until the retry backoff
	// re-establishes them.
	const onEvent = () => {
		const record = watchers.get(key);
		if (record === void 0) return;
		clearTimeout(record.timer);
		record.timer = setTimeout(() => notifyChange(key), config.debounceMs);
	};
	const onError = () => {
		// The watcher died after being established (inotify budget, tree
		// replaced, permissions). Drop it, but KEEP the record so the retry
		// backoff and the degraded poll both have somewhere to live — and
		// start polling so this workspace stays fresh in the meantime.
		const current = watchers.get(key);
		if (current === void 0) return;
		closeWatchers(current);
		current.failedAt = Date.now();
		startFallbackPoll(key, root);
	};
	try {
		// Watch the whole worktree: worktree edits (the most common dirty signal)
		// surface here and the debounce collapses save bursts. In a MAIN worktree
		// this covers git metadata too, because its git dir IS `<root>/.git`.
		const watcher = watch(root, { recursive: true }, onEvent);
		watcher.on("error", onError);
		// A linked worktree's git dir is OUTSIDE root, so staging, committing and
		// checking out there write nothing this watch can see. Watch it too; if it
		// cannot be watched the root watch still covers file edits, and the
		// degraded poll is not started for a merely partial loss.
		const gitDir = outerGitDir(root);
		let extra = null;
		if (gitDir !== null) {
			try {
				extra = watch(gitDir, { recursive: true }, onEvent);
				extra.on("error", onError);
			} catch {
				extra = null;
			}
		}
		watchers.set(key, { watcher, extra, timer: void 0, workspaceId });
	} catch {
		// watch refused (permissions, watch budget) — back off AND poll: this
		// repository is real, just unwatchable
		watchers.set(key, { watcher: null, extra: null, failedAt: Date.now(), timer: void 0, workspaceId });
		startFallbackPoll(key, root);
	}
}

/**
 * Session id (or, for a bare workspace follow, its path) -> the checkout that
 * session is working in. A session has one current checkout, so following a
 * different one retires the previous entry. Several sessions may share a
 * checkout; the watcher is idempotent and its events carry the workspace id the
 * requesting client matches.
 */
const selectedWorktrees = new Map();

/**
 * Keep the watcher set aligned with the checkout a session badge follows.
 *
 * A followed checkout is usually NOT a registered workspace, so nothing else
 * watches it — and freshness would then depend on the owning checkout's
 * recursive watch happening to cover it (true for a worktree nested inside the
 * repository, false for a sibling directory). Its events must also carry the
 * OWNING workspace id, because that is what a session-targeted client matches
 * its events against: `notifyChange` reads the id off the watcher record for
 * the path it watched.
 *
 * `owned` records whether this call created the watcher. A worktree can itself
 * be a registered workspace (someone may have opened one as a workspace), and
 * retiring the selection must never tear down a watcher the registry owns.
 *
 * Idempotent and cheap: called on every session request, and a no-op while the
 * selection is unchanged. `chosenPath === undefined` retires whatever was
 * selected — the "the session moved back, or the directory is gone" path.
 */
function selectWorktreeWatch(ownerPath, workspaceId, chosenPath, sessionId) {
	const key = sessionId ?? ownerPath;
	const previous = selectedWorktrees.get(key);
	if (previous !== void 0 && previous.checkoutPath === chosenPath) {
		previous.workspaceId = workspaceId;
		previous.ownerPath = ownerPath;
		return;
	}
	if (previous !== void 0) {
		selectedWorktrees.delete(key);
		retireCheckout(previous);
	}
	if (chosenPath === undefined) return;
	const owned = !watchers.has(chosenPath);
	watchWorkspace(chosenPath, chosenPath, workspaceId);
	selectedWorktrees.set(key, { checkoutPath: chosenPath, workspaceId, ownerPath, owned });
}

/**
 * Release one retired follow's watcher. A shared checkout keeps its watcher and
 * hands ownership to the next follower, so the last one out tears it down.
 */
function retireCheckout(retired) {
	if (!retired.owned) return;
	for (const entry of selectedWorktrees.values()) {
		if (entry.checkoutPath === retired.checkoutPath) {
			entry.owned = true;
			return;
		}
	}
	unwatchWorkspace(retired.checkoutPath);
}

/**
 * The directory a workspace entity points at. Older DSH releases carry `path`
 * on the entity; DSH 0.4 moved it to the entity's default environment. Keep
 * both shapes so the badge does not disappear on either release.
 */
function entityPath(ctx, entity) {
	if (typeof entity?.path === "string") return entity.path;
	const environmentId = entity?.defaultEnvironmentId;
	if (typeof environmentId !== "string" || environmentId === "") return void 0;
	const environments = ctx.workspaceRegistry?.environments;
	if (environments === void 0 || typeof environments.mainDirectory !== "function") return void 0;
	try {
		const path = environments.mainDirectory(environmentId);
		return typeof path === "string" && path !== "" ? path : void 0;
	} catch {
		return void 0;
	}
}

/** Registry entities paired with their resolved directory. */
function listEntities(ctx) {
	return ctx.workspaceRegistry.list().map((entity) => ({ entity, path: entityPath(ctx, entity) })).filter((entry) => typeof entry.path === "string");
}

/** Reconcile the watcher set with the current workspace registry. */
function syncWatchers(ctx) {
	const wanted = new Set();
	const registryPaths = new Set();
	for (const { entity, path } of listEntities(ctx)) {
		// `path` and `id` are the entity's public surface; its `record` is private
		wanted.add(path);
		registryPaths.add(path);
		watchWorkspace(path, path, entity.id === void 0 ? void 0 : String(entity.id));
	}
	// A checkout that became a registered workspace is now registry-owned; a
	// retiring follow must not tear its watcher down.
	for (const entry of selectedWorktrees.values()) {
		if (registryPaths.has(entry.checkoutPath)) entry.owned = false;
	}
	// A followed checkout is watched because a session request selected it, not
	// because the registry owns it. Keep the ones whose owner workspace is still
	// registered and retire the rest, so this reconcile never tears down a live
	// selection.
	for (const [key, entry] of selectedWorktrees) {
		if (!wanted.has(entry.ownerPath)) {
			selectedWorktrees.delete(key);
			retireCheckout(entry);
			continue;
		}
		wanted.add(entry.checkoutPath);
	}
	for (const key of [...watchers.keys()]) if (!wanted.has(key)) unwatchWorkspace(key);
}
//#endregion

/**
 * Resolve a request to a registered workspace directory. The caller says WHO it
 * is, never WHERE to look — no client-supplied path is trusted or probed.
 *
 *   1. `?workspace=<id>` — the entity's own id, which is the same id the sidebar
 *      seam hands a row (the client builds `workspaceId` from `workspace.id`).
 *   2. `?session=<id>` — registry membership first, because `sessionIds` is
 *      header-validated and durable, so a conversation that is no longer live
 *      still resolves; then the live session's cwd validated through the
 *      registry's `resolveByPath`, which covers the window where a brand-new
 *      session is not yet attached to its workspace.
 *
 * @returns `{ id, path }` when resolved, else `{ status, error: { code, message } }`.
 *   The id is returned because the route echoes it: a client that asked by
 *   SESSION needs the workspace id to attribute that workspace's SSE events,
 *   since an event carries a workspace id and a session id can never match it.
 */
async function resolveWorkspace(ctx, params) {
	const workspaceId = params.get("workspace") ?? "";
	const sessionId = params.get("session") ?? "";
	if (workspaceId === "" && sessionId === "") {
		return { status: 400, error: { code: "target-required", message: "pass workspace=<id> or session=<id>" } };
	}
	const entities = listEntities(ctx);
	if (workspaceId !== "") {
		const found = entities.find((entry) => String(entry.entity.id) === workspaceId);
		if (found === void 0) {
			return { status: 404, error: { code: "workspace-not-found", message: "no workspace with that id" } };
		}
		return { id: String(found.entity.id), path: found.path };
	}
	for (const { entity, path } of entities) {
		if (Array.isArray(entity.sessionIds) && entity.sessionIds.includes(sessionId)) {
			return { id: String(entity.id), path };
		}
	}
	// A brand-new session whose workspace attach has not landed yet. Trust the
	// server-side session header (never the caller), then require the registry to
	// recognise that directory — so the path is still registry-validated.
	const cwd = ctx.get("sessions")?.get?.(sessionId)?.header?.cwd;
	const resolveByPath = ctx.workspaceRegistry.resolveByPath;
	if (typeof cwd === "string" && cwd !== "" && typeof resolveByPath === "function") {
		const entity = await resolveByPath.call(ctx.workspaceRegistry, cwd).catch(() => void 0);
		const path = entity === void 0 ? void 0 : entityPath(ctx, entity);
		if (path !== void 0) return { id: String(entity.id), path };
	}
	return { status: 404, error: { code: "session-not-found", message: "no registered workspace owns that session" } };
}

/**
 * The session's current working directory, as DSH records it.
 *
 * DSH owns the directory now: the `working_directory` tool and the experimental
 * worktree tool commit a `working-directory/change` event, and the
 * `workingDirectory` projection carries the result. A session's immutable header
 * `cwd` is its ORIGINAL project, not where the agent is working.
 *
 * Read the projection through the session controller, which answers for live and
 * cold sessions without activating an agent. Fall back to the live session's
 * projected value, then to the header. The value is a server-side host fact; the
 * caller never supplies a path.
 *
 * @returns the absolute directory, or undefined when the session is unknown.
 */
async function sessionWorkingDirectory(ctx, sessionId) {
	if (typeof sessionId !== "string" || sessionId === "") return void 0;
	const controller = ctx.get("sessionController");
	if (controller !== void 0 && typeof controller.projections === "function") {
		try {
			const signal = AbortSignal.timeout(config.projectionTimeoutMs);
			const value = await controller.projections({ sessionId }, signal);
			const cwd = value?.values?.workingDirectory;
			if (typeof cwd === "string" && cwd !== "") return cwd;
		} catch {
			// a missing projection, a refused read, or a timeout: use the fallbacks
		}
	}
	const session = ctx.get("sessions")?.get?.(sessionId);
	if (session !== void 0) {
		const working = ctx.get("workingDirectory");
		if (working !== void 0 && typeof working.get === "function") {
			try {
				const cwd = working.get(session);
				if (typeof cwd === "string" && cwd !== "") return cwd;
			} catch {
				// fall through to the header
			}
		}
		if (typeof session?.header?.cwd === "string" && session.header.cwd !== "") return session.header.cwd;
	}
	return void 0;
}

/** In-flight toplevel probes, so a burst of rows shares one `rev-parse`. */
const toplevelInFlight = new Map();

/** The git toplevel for dir, or "" when it is not a repository. */
function toplevelFor(dir) {
	return singleFlight(toplevelInFlight, dir, {}, async () => {
		const out = await runGit(dir, ["rev-parse", "--show-toplevel"]);
		return out.stdout === null ? "" : out.stdout.trim();
	});
}

/**
 * The directory a request is ABOUT.
 *
 * A SESSION-targeted chip follows the session's current working directory when
 * DSH records one that resolves to a different git checkout — the worktree, or
 * another repository, the agent actually entered. The projection is a host fact,
 * so nothing is guessed and no client path is trusted.
 *
 * A WORKSPACE-targeted row never follows a session: a row surveys the checkout
 * the registry owns, and substituting a tree would make the row lie about the
 * branch it is on.
 *
 * @returns `{ id, path, followed }` where `followed` marks a status that
 *   describes a checkout other than the workspace's own.
 */
async function effectiveTarget(ctx, target, sessionId) {
	const bySession = typeof sessionId === "string" && sessionId !== "";
	if (config.worktreeStatus !== "off" && bySession) {
		const cwd = await sessionWorkingDirectory(ctx, sessionId);
		if (cwd !== void 0) {
			const [ownTop, sessionTop] = await Promise.all([toplevelFor(target.path), toplevelFor(cwd)]);
			if (sessionTop !== "" && sessionTop !== ownTop) {
				selectWorktreeWatch(target.path, target.id, sessionTop, sessionId);
				return { id: target.id, path: cwd, followed: true };
			}
		}
	}
	// No usable directory, or the same checkout: retire any follow this session
	// had, so moving back actually stops the extra watcher.
	selectWorktreeWatch(target.path, target.id, void 0, bySession ? sessionId : void 0);
	return { id: target.id, path: target.path, followed: false };
}

/**
 * Wake the clients that show a session's badge after DSH records a new working
 * directory. The projection is the authority, but the git watcher sees files,
 * not session events: without this the chip keeps the old checkout until the
 * 60-second fallback poll. The notification carries the OWNING workspace id,
 * so a session-targeted client can match it against the response it already
 * holds. A failed wake-up costs one delayed refresh, not the badge.
 */
async function notifyWorkingDirectoryChange(ctx, sessionId) {
	if (typeof sessionId !== "string" || sessionId === "") return;
	try {
		const target = await resolveWorkspace(ctx, new URLSearchParams({ session: sessionId }));
		if (typeof target?.path === "string") notifyChange(target.path);
	} catch {
		// the next request or the fallback poll still sees the new directory
	}
}

/** Host plugin body — register the status route and the SSE change feed. */
function apply(ctx, pluginConfig) {
	registerSkill(ctx);
	// DSH owns the session directory now. A `working_directory` or
	// `create_worktree` call commits a projection change, not a file change, so
	// the git watcher cannot see it. Turn that projection change into the same
	// SSE frame a file edit sends; the client then refetches and effectiveTarget
	// follows the new checkout. Optional: a host without the projection service
	// keeps the 60-second fallback.
	if (typeof ctx.inject === "function") {
		try {
			ctx.inject(["sessionProjections"], (projectionsCtx) => {
				projectionsCtx.effect(() => projectionsCtx.sessionProjections.onChanged((session, key) => {
					if (key !== "workingDirectory") return;
					void notifyWorkingDirectoryChange(ctx, session.id);
				}), "dsh-git-badge: working-directory changes");
			});
		} catch (error) {
			console.error("[dsh-git-badge] working-directory events unavailable:", error);
		}
	}
	// The ranking order lives in the plugin's volatile Config field. DSH
	// validates it, projects it into the settings page, and persists each edit
	// to the profile patch. The old JSON file is the Config default and the
	// fallback for a host that supplies no Config.
	const orderConfig = pluginConfig?.order;
	if (typeof orderConfig?.get === "function") {
		readOrder = () => normalizeOrder(orderConfig.get());
	} else if (Array.isArray(orderConfig)) {
		readOrder = () => normalizeOrder(orderConfig);
	} else {
		seedOrder();
	}
	// Both routes ride the authenticated /api transport: the caller is a
	// browser peer, so the Host/Origin fence and the session cookie apply. The
	// exact paths leave the client's URLs unchanged.
	ctx.effect(() => {
		const dispose = ctx.connection.fetch.register({
			path: "/api/git-badge",
			methods: ["GET"],
			requestBody: "buffered",
			fetch: (request) => statusResponse(ctx, request)
		});
		return () => {
			void dispose();
		};
	}, "dsh-git-badge: status route");
	ctx.effect(() => {
		const dispose = ctx.connection.fetch.register({
			path: "/api/git-badge/events",
			methods: ["GET"],
			requestBody: "buffered",
			fetch: (request) => eventStreamResponse(ctx, request)
		});
		// unloading the plugin must not leave subscribers holding dead streams,
		// nor keep process-wide watchers alive
		return () => {
			void dispose();
			for (const stream of [...openStreams]) closeStream(stream);
			for (const key of [...watchers.keys()]) unwatchWorkspace(key);
		};
	}, "dsh-git-badge: change feed");
}

/** One JSON response for the status route. */
function jsonResponse(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" }
	});
}

/** Answer one status request from the shared /api transport. */
async function statusResponse(ctx, request) {
	try {
		const url = new URL(request.url);
		const target = await resolveWorkspace(ctx, url.searchParams);
		if (target.error !== void 0) {
			return jsonResponse({ git: false, error: target.error }, target.status);
		}
		const detail = url.searchParams.get("detail") === "1";
		const pr = url.searchParams.get("pr") === "1";
		// WHO asked decides whether the session's working directory may stand in
		// for the checkout the workspace owns — see effectiveTarget. A
		// workspace-targeted row never leaves the checkout the registry owns.
		const session = url.searchParams.get("session");
		const effective = await effectiveTarget(ctx, target, session ?? void 0);
		const info = await gitStatus(effective.path, detail, pr);
		const body = { ...info, workspace: target.id };
		if (effective.followed === true && info.git === true) {
			// The status describes a checkout the SESSION's workspace does not
			// name. Saying so is the whole honesty of the feature: the chip's mark
			// says "worktree", its name says which, and this flag tells the card
			// why the checkout below differs from the branch beside it.
			body.worktreeFollowed = true;
			if (detail) {
				// The workspace's OWN directory, for the card's `own checkout` row,
				// so the main checkout stays visible once the badge follows the
				// session. Gated by detail=1 (a pointer resting on the chip), so
				// nothing at rest pays for the second read.
				const own = await gitStatus(target.path, false, false);
				if (own.git === true) {
					body.checkout = {
						branch: own.branch,
						dirty: own.dirty,
						changedFiles: own.changedFiles,
						untrackedFiles: own.untrackedFiles,
						ahead: own.ahead,
						behind: own.behind
					};
				}
			}
		}
		if (detail && info.git === true && session !== null && effective.followed !== true) {
			// The badge describes the workspace's checkout. When this repository
			// also has LINKED worktrees, that is the one state worth naming: a
			// session that has not entered one looks exactly like a session with
			// nothing to follow. Gated on detail=1 (a pointer resting on the chip),
			// so nothing at rest pays for the extra `git worktree list`.
			const { worktrees } = await worktreesFor(target.path);
			if (worktrees.length > 1) body.linkedWorktrees = worktrees.length - 1;
		}
		// Echo the resolved workspace id. SSE events identify the workspace, not
		// the session, so a session-targeted client has no other way to tell
		// whether an event belongs to it — without this the input chip only ever
		// refreshed on remount or the 60s poll.
		return jsonResponse(body);
	} catch (error) {
		return jsonResponse({ git: false, error: { code: "bad-request", message: String(error?.message ?? error) } }, 400);
	}
}

/** One SSE response with the same frame shape the node route used. */
function eventStreamResponse(ctx, request) {
	const encoder = new TextEncoder();
	let record;
	const body = new ReadableStream({
		start(controller) {
			const send = (payload) => {
				try {
					// NAMED frame: the client subscribes with
					// addEventListener("change", …), which never sees an unnamed message
					controller.enqueue(encoder.encode(`event: change\ndata: ${JSON.stringify(payload)}\n\n`));
				} catch {
					/* the stream is gone; the close handler cleans up */
				}
			};
			// comment-only heartbeat keeps proxies from idling the stream out
			const heartbeat = setInterval(() => {
				try {
					controller.enqueue(encoder.encode(": hb\n\n"));
				} catch {
					/* ignore */
				}
			}, config.heartbeatMs);
			const close = () => {
				if (record === void 0 || !openStreams.delete(record)) return;
				changeListeners.delete(send);
				clearInterval(heartbeat);
				try {
					controller.close();
				} catch {
					/* already closed */
				}
			};
			record = { send, heartbeat, close };
			openStreams.add(record);
			changeListeners.add(send);
			// the browser's request signal aborts on disconnect; the bridge owns it
			request.signal.addEventListener("abort", close, { once: true });
			// keep the watcher set aligned with the live registry on every connect
			try {
				syncWatchers(ctx);
			} catch (error) {
				console.error("[dsh-git-badge] watcher sync failed:", error);
			}
			// flush immediately: the first real event may be minutes away
			controller.enqueue(encoder.encode(": connected\n\n"));
		},
		cancel() {
			record?.close();
		}
	});
	return new Response(body, {
		headers: {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			connection: "keep-alive",
			// proxies (nginx et al) buffer responses by default, which holds event
			// frames back until the buffer fills
			"x-accel-buffering": "no"
		}
	});
}

/** The packaged gh skill's frontmatter and body, with the runtime source the registry requires. */
function readPackagedSkill() {
	try {
		const raw = readFileSync(new URL("../skill/gh/SKILL.md", import.meta.url), "utf8");
		const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
		const meta = {};
		for (const line of (match?.[1] ?? "").split(/\r?\n/)) {
			const field = /^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/.exec(line);
			if (field !== null) meta[field[1]] = field[2].trim();
		}
		const description = meta.description ?? "";
		if (description === "") return void 0;
		const body = match === null ? raw : raw.slice(match[0].length);
		const scanScript = fileURLToPath(new URL("./secrets-scan.js", import.meta.url));
		return {
			name: meta.name ?? "gh",
			description,
			source: "runtime",
			...(meta.whenToUse === void 0 ? {} : { whenToUse: meta.whenToUse }),
			content: body
				.replaceAll("{{SECRETS_SCAN_HISTORY}}", "node " + JSON.stringify(scanScript) + " --history")
				.replaceAll("{{SECRETS_SCAN}}", "node " + JSON.stringify(scanScript))
		};
	} catch (error) {
		console.error("[dsh-git-badge] packaged gh skill unavailable:", error);
		return void 0;
	}
}

/**
 * Register the /gh skill with the host's skill registry. Runtime registration
 * follows the plugin version and needs no write to the user's home, so a
 * read-only deployment still gets the skill.
 */
function registerSkill(ctx) {
	const skill = readPackagedSkill();
	if (skill === void 0) return;
	if (typeof ctx.inject !== "function") {
		console.warn("[dsh-git-badge] skill registry unavailable; /gh prose is absent");
		return;
	}
	try {
		ctx.inject(["skills"], (skillsCtx) => {
			skillsCtx.effect(() => {
				try {
					return skillsCtx.skills.register(skill);
				} catch (error) {
					console.error("[dsh-git-badge] gh skill registration failed:", error);
					return () => {};
				}
			}, "dsh-git-badge: gh skill");
			console.log("[dsh-git-badge] gh skill: registered");
		});
	} catch (error) {
		console.error("[dsh-git-badge] skill registry unavailable:", error);
	}
}

export { Config, apply, inject, name };

// ---------- test-only exports ----------
// Additive named exports; cordis reads apply/inject/name and ignores the rest.
// The suite in ./test drives these directly instead of booting DSH, which is
// what lets a node-half change be verified without a restart.
export {
	config,
	nextActions,
	normalizeOrder,
	seedOrder,
	outerGitDir,
	parseStatusV2,
	parseWorktreeList,
	readWorktrees,
	runCli,
	runGit,
	gitStatus,
	effectiveTarget,
	readPrStatus,
	summarizePr,
	summarizeChecks,
	prStatusFor,
	prState,
	ghHealthFor,
	ghHealthState,
	selectedWorktrees,
	statusInFlight,
	watchWorkspace,
	unwatchWorkspace,
	syncWatchers,
	watchers,
	changeListeners,
	openStreams,
	closeStream
};
