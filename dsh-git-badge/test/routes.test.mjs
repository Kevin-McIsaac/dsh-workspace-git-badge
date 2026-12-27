/**
 * Route-level tests: request → workspace resolution, the response contract, and
 * the registration wiring, driven through a fake cordis ctx instead of a live
 * server.
 *
 * The trust model under test: the caller names a workspace id or a session id,
 * and the server resolves the directory. No client-supplied path is accepted —
 * `?path=` is gone, and one test exists purely to keep it gone.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { apply } from "../lib/index.js";
import { fakeCtx, get } from "../test-support/harness.mjs";
import { makeRepo } from "../test-support/repo.mjs";

const WORKSPACE_ID = "ws-alpha";
const ATTACHED_SESSION = "sess-attached";

/** Registered-workspace repo plus the captured routes. */
async function setup(t, { register, sessions = {}, resolveByPath = true, workspaceShape = "path" } = {}) {
	const repo = await makeRepo(t);
	await repo.commit("initial");
	const workspaces = register ?? [
		workspaceShape === "environment"
			? { id: WORKSPACE_ID, environmentPath: repo.root, sessionIds: [ATTACHED_SESSION] }
			: { id: WORKSPACE_ID, path: repo.root, sessionIds: [ATTACHED_SESSION] }
	];
	// `sessions` may be a factory so a test can key a live session off the repo
	// path it only receives after the repo exists
	const liveSessions = typeof sessions === "function" ? sessions(repo) : sessions;
	const { ctx, routes, entities, disposeAll } = fakeCtx({ workspaces, sessions: liveSessions, resolveByPath });
	apply(ctx);
	t.after(() => disposeAll());
	return { repo, routes, entities };
}

test("both routes are registered", async (t) => {
	const { routes } = await setup(t);
	assert.ok(routes.has("/api/git-badge"));
	assert.ok(routes.has("/api/git-badge/events"));
});

test("no target at all is a 400 with a stable code", async (t) => {
	const { routes } = await setup(t);
	const res = await get(routes, "");
	assert.equal(res.status, 400);
	const body = JSON.parse(res.text());
	assert.equal(body.git, false);
	assert.equal(body.error.code, "target-required");
});

test("REGRESSION: a path, even a registered one, is no longer accepted", async (t) => {
	const { repo, routes } = await setup(t);
	const res = await get(routes, `?path=${encodeURIComponent(repo.root)}`);
	// the registered path must NOT resolve — the whole point of the change
	assert.equal(res.status, 400);
	assert.equal(JSON.parse(res.text()).error.code, "target-required");
});

test("an unknown workspace id is a 404", async (t) => {
	const { routes } = await setup(t);
	const res = await get(routes, "?workspace=nope");
	assert.equal(res.status, 404);
	assert.equal(JSON.parse(res.text()).error.code, "workspace-not-found");
});

test("a known workspace id returns 200 with the full status contract", async (t) => {
	const { routes } = await setup(t);
	const res = await get(routes, `?workspace=${WORKSPACE_ID}`);
	assert.equal(res.status, 200);
	const body = JSON.parse(res.text());
	assert.equal(body.git, true);
	assert.equal(body.branch, "main");
	assert.equal(body.dirty, false);
	// fields the client's surfaces depend on
	assert.equal(body.operation, null);
	assert.equal(body.untrackedMode, "all");
	assert.equal(body.untrackedFiles, 0);
	// no upstream configured → upstream/ahead/behind are omitted entirely, and
	// that absence is load-bearing: the chip reads it as "no upstream, hide the
	// arrows" rather than as a zero
	assert.equal("upstream" in body, false);
	assert.equal("ahead" in body, false);
	// the resolved workspace id is echoed so a client can attribute SSE events
	assert.equal(body.workspace, WORKSPACE_ID);
});

test("a session listed in the registry resolves, including a non-live one", async (t) => {
	// no `sessions` entry at all: membership alone must carry it, which is what
	// makes an old conversation still render a badge
	const { routes } = await setup(t);
	const res = await get(routes, `?session=${ATTACHED_SESSION}`);
	assert.equal(res.status, 200);
	const body = JSON.parse(res.text());
	assert.equal(body.git, true);
	// THE reason this field exists: a session-targeted client has no workspace id
	// of its own, and SSE events identify the workspace — without the echo the
	// input chip could never match an event and only refreshed on remount.
	assert.equal(body.workspace, WORKSPACE_ID);
});

test("an unknown session id is a 404", async (t) => {
	const { routes } = await setup(t);
	const res = await get(routes, "?session=sess-unknown");
	assert.equal(res.status, 404);
	assert.equal(JSON.parse(res.text()).error.code, "session-not-found");
});

test("a brand-new session resolves through its live cwd, validated by the registry", async (t) => {
	const { routes } = await setup(t, {
		sessions: (repo) => ({ "sess-new": { header: { cwd: repo.root } } })
	});
	const res = await get(routes, "?session=sess-new");
	assert.equal(res.status, 200);
	assert.equal(JSON.parse(res.text()).git, true);
});

test("a live session whose cwd is not a registered workspace is refused", async (t) => {
	const { routes } = await setup(t, {
		sessions: { "sess-stray": { header: { cwd: "/tmp" } } }
	});
	const res = await get(routes, "?session=sess-stray");
	assert.equal(res.status, 404);
	assert.equal(JSON.parse(res.text()).error.code, "session-not-found");
});

test("REGRESSION: DSH 0.4 workspace entities resolve through their default environment", async (t) => {
	const { repo, routes } = await setup(t, {
		workspaceShape: "environment",
		sessions: (repo) => ({ "sess-new": { header: { cwd: repo.root } } })
	});
	const workspace = await get(routes, `?workspace=${WORKSPACE_ID}`);
	assert.equal(workspace.status, 200);
	assert.equal(JSON.parse(workspace.text()).workspace, WORKSPACE_ID);
	const member = await get(routes, `?session=${ATTACHED_SESSION}`);
	assert.equal(member.status, 200);
	assert.equal(JSON.parse(member.text()).branch, "main");
	const live = await get(routes, "?session=sess-new");
	assert.equal(live.status, 200);
	assert.equal(JSON.parse(live.text()).git, true);
});

test("without the optional resolveByPath, a non-member session degrades to 404", async (t) => {
	const { routes } = await setup(t, {
		sessions: (repo) => ({ "sess-new": { header: { cwd: repo.root } } }),
		resolveByPath: false
	});
	const res = await get(routes, "?session=sess-new");
	assert.equal(res.status, 404);
});

test("detail=1 is honoured at the route level", async (t) => {
	const { routes, repo } = await setup(t);
	await repo.write("untracked.txt", "x\n");
	const res = await get(routes, `?workspace=${WORKSPACE_ID}&detail=1`);
	const body = JSON.parse(res.text());
	assert.ok(Array.isArray(body.untrackedNames) && body.untrackedNames.includes("untracked.txt"), "detail-only fields ride the flag");
	// and the base request still carries none of them
	const base = await get(routes, `?workspace=${WORKSPACE_ID}`);
	const baseBody = JSON.parse(base.text());
	assert.equal(baseBody.untrackedNames, void 0);
});

test("the action list rides only the pr=1 payload", async (t) => {
	const { routes, repo } = await setup(t);
	// one untracked file: something the list can offer, so its presence is
	// distinguishable from the "nothing to say" case where it is omitted
	await repo.write("untracked.txt", "x\n");
	// a sidebar row's request: the ranked suggestion rides every response (pure
	// derivation), but the picker's LIST is picker-only — that is the lean split
	const row = JSON.parse((await get(routes, `?workspace=${WORKSPACE_ID}`)).text());
	assert.equal(row.actions, void 0, "rows never pay for the picker's list");
	assert.equal(typeof row.next?.args, "string", "the suggestion is available to every surface");
	assert.equal(row.rowToken, "commit", "and so is the row's token");
	assert.equal(row.rowSeverity, "business", "and the colour role that token paints with");
	// the chip's request serves the list, and its verdict matches the row's
	const chip = JSON.parse((await get(routes, `?workspace=${WORKSPACE_ID}&pr=1`)).text());
	assert.ok(Array.isArray(chip.actions), "pr=1 carries the list");
	assert.equal(chip.actions.at(-1).args, "clean", "including the flagged, untracked-only entry");
	assert.ok(chip.actions.some((action) => action.args === "publish"), "including the standing first-publish action");
	assert.deepEqual(chip.next, row.next, "one verdict, whichever surface asks");
	assert.equal(chip.rowToken, row.rowToken, "and one row token");
	assert.equal(chip.rowSeverity, row.rowSeverity, "and one severity");
});

test("rowToken rides every response, including the no-remote publish verdict", async (t) => {
	const { routes, repo } = await setup(t);
	// the fixture starts clean and synced: no rule fires, so the row gets the IDLE
	// verdict — an icon and a reason, but still no picker suggestion. With no
	// remote the idle verdict is the publish warning, not the in-sync disc.
	const clean = JSON.parse((await get(routes, `?workspace=${WORKSPACE_ID}`)).text());
	assert.equal(clean.next, void 0, "no suggestion");
	assert.equal(clean.rowToken, "publish", "the no-remote idle token");
	assert.equal(clean.rowTokenWhy, "this work exists only on this computer", "with its reason");
	assert.equal(clean.rowSeverity, "warn", "and the warning colour role");
	// a dirty tree is the simplest rule; the first publish stays a standing action
	await repo.write("untracked.txt", "x\n");
	const row = JSON.parse((await get(routes, `?workspace=${WORKSPACE_ID}`)).text());
	assert.equal(typeof row.rowToken, "string", "the token rides the base response");
	assert.equal(row.rowTokenWhy, "work to commit: 1 untracked", "and so does the winning rule's reason");
	assert.equal(row.rowSeverity, "business", "and the winning rule's colour role");
	// and it is identical on the pr=1 payload, with actions still pr-only
	const chip = JSON.parse((await get(routes, `?workspace=${WORKSPACE_ID}&pr=1`)).text());
	assert.equal(chip.rowToken, row.rowToken, "the same token on both responses");
	assert.equal(chip.rowTokenWhy, row.rowTokenWhy, "and the same reason");
	assert.equal(chip.rowSeverity, row.rowSeverity, "and the same colour role");
	assert.equal("actions" in row, false, "the list stays pr=1-only");
});

test("a workspace id wins over a session id when both are supplied", async (t) => {
	const { routes } = await setup(t);
	const res = await get(routes, `?workspace=${WORKSPACE_ID}&session=sess-unknown`);
	assert.equal(res.status, 200);
});
