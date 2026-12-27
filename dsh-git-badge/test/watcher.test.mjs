/**
 * Watcher lifecycle: creation, debounce, unwatch, the missing-.git backoff, and
 * registry reconciliation. These run real recursive fs.watch on temp repos, so
 * every test releases its watchers in t.after — an open watcher keeps the
 * node:test process alive.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	config,
	outerGitDir,
	syncWatchers,
	unwatchWorkspace,
	watchWorkspace,
	watchers
} from "../lib/index.js";
import { fakeCtx, spyOn, waitFor } from "../test-support/harness.mjs";
import { makeRepo, makeTempDir, runGit } from "../test-support/repo.mjs";

/** Release every watcher this test may have created. */
function releaseWatchers(t) {
	t.after(() => {
		for (const key of [...watchers.keys()]) unwatchWorkspace(key);
	});
}

test("watchWorkspace attaches a watcher for a repository", async (t) => {
	const repo = await makeRepo(t);
	releaseWatchers(t);
	watchWorkspace(repo.root, repo.root);
	const record = watchers.get(repo.root);
	assert.ok(record, "expected a watcher record");
	assert.notEqual(record.watcher, null);
});

test("a change under the repository notifies the subscriber once", async (t) => {
	const repo = await makeRepo(t);
	releaseWatchers(t);
	const seen = spyOn(t);
	watchWorkspace(repo.root, repo.root, "ws-test");
	writeFileSync(join(repo.root, "x.txt"), "x\n");
	const hit = await waitFor(() => seen.length > 0);
	assert.ok(hit, "expected a change notification");
	// both fields matter: `path` for debugging, `workspace` so a client that
	// asked by id can match the event without knowing a path
	assert.equal(seen[0].path, repo.root);
	assert.equal(seen[0].workspace, "ws-test");
});

test("a repository setup change under .git notifies subscribers", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("initial");
	releaseWatchers(t);
	const seen = spyOn(t);
	watchWorkspace(repo.root, repo.root, "ws-setup");
	await runGit(repo.root, ["remote", "add", "origin", "https://example.com/repo.git"]);
	const hit = await waitFor(() => seen.length > 0);
	assert.ok(hit, "a remote change under .git notifies");
});

test("a burst of writes collapses to a single notification (debounce)", async (t) => {
	const repo = await makeRepo(t);
	releaseWatchers(t);
	const seen = spyOn(t);
	watchWorkspace(repo.root, repo.root);
	for (let index = 0; index < 5; index += 1) {
		writeFileSync(join(repo.root, `burst-${index}.txt`), "x\n");
	}
	await new Promise((resolve) => setTimeout(resolve, config.debounceMs + 700));
	assert.equal(seen.length, 1);
});

test("unwatchWorkspace closes the watcher and stops notifications", async (t) => {
	const repo = await makeRepo(t);
	releaseWatchers(t);
	const seen = spyOn(t);
	watchWorkspace(repo.root, repo.root);
	unwatchWorkspace(repo.root);
	assert.equal(watchers.has(repo.root), false);
	writeFileSync(join(repo.root, "after.txt"), "x\n");
	await new Promise((resolve) => setTimeout(resolve, config.debounceMs + 400));
	assert.equal(seen.length, 0);
});

test("a directory without .git watches its root, then upgrades to the repo watcher", async (t) => {
	const dir = await makeTempDir(t, "dsh-git-badge-nogit-");
	releaseWatchers(t);
	const seen = spyOn(t);
	watchWorkspace(dir, dir, "ws-nogit");
	const record = watchers.get(dir);
	assert.ok(record, "expected the non-repository to be remembered");
	assert.equal(record.watcher, null);
	assert.ok(record.gitInitWatcher !== null && record.gitInitWatcher !== void 0, "a root watcher waits for .git");
	assert.equal(record.gitInitPoll, undefined, "no timer runs while the watcher is healthy");
	await runGit(dir, ["init", "-b", "main"]);
	const upgraded = await waitFor(() => watchers.get(dir)?.watcher !== null, { timeoutMs: 2000 });
	assert.ok(upgraded, "the repository watcher takes over");
	const noticed = await waitFor(() => seen.some((event) => event.workspace === "ws-nogit"));
	assert.ok(noticed, "subscribers learn about the new repository");
});

test("a failed non-repository watcher falls back to the 1s .git check", async (t) => {
	const dir = await makeTempDir(t, "dsh-git-badge-nogit-");
	releaseWatchers(t);
	const originalPoll = config.gitInitPollMs;
	config.gitInitPollMs = 20;
	t.after(() => {
		config.gitInitPollMs = originalPoll;
	});
	watchWorkspace(dir, dir, "ws-nogit-fallback");
	const record = watchers.get(dir);
	assert.ok(record.gitInitWatcher !== null && record.gitInitWatcher !== void 0, "the root watcher starts healthy");
	record.gitInitWatcher.emit("error", new Error("simulated watcher failure"));
	assert.equal(record.gitInitWatcher, null, "the dead root watcher is dropped");
	assert.ok(record.gitInitPoll !== undefined, "the .git check takes over");
	await runGit(dir, ["init", "-b", "main"]);
	const upgraded = await waitFor(() => watchers.get(dir)?.watcher !== null, { timeoutMs: 2000 });
	assert.ok(upgraded, "the repository watcher takes over after the fallback");
});

test("a non-repository root watcher ignores entries other than .git", async (t) => {
	const dir = await makeTempDir(t, "dsh-git-badge-nogit-");
	releaseWatchers(t);
	const seen = spyOn(t);
	watchWorkspace(dir, dir, "ws-nogit-quiet");
	writeFileSync(join(dir, "notes.txt"), "x\n");
	await new Promise((resolve) => setTimeout(resolve, 400));
	assert.equal(seen.length, 0, "a non-.git root entry does not notify");
});

test("syncWatchers adds registered workspaces and drops unregistered ones", async (t) => {
	const first = await makeRepo(t);
	const second = await makeRepo(t);
	releaseWatchers(t);
	syncWatchers(fakeCtx({ workspaces: [first.root, second.root] }).ctx);
	assert.equal(watchers.has(first.root), true);
	assert.equal(watchers.has(second.root), true);
	syncWatchers(fakeCtx({ workspaces: [first.root] }).ctx);
	assert.equal(watchers.has(first.root), true);
	assert.equal(watchers.has(second.root), false);
});

// ---- degraded mode: the poll fallback for a workspace whose watcher failed ----

/** Run a test with a short poll interval; restores the knob afterwards. */
function withFastPoll(t) {
	const original = config.pollFallbackMs;
	config.pollFallbackMs = 120;
	t.after(() => {
		config.pollFallbackMs = original;
	});
}

test("a healthy watcher starts no fallback poll", async (t) => {
	const repo = await makeRepo(t);
	releaseWatchers(t);
	watchWorkspace(repo.root, repo.root, "ws-ok");
	const record = watchers.get(repo.root);
	assert.notEqual(record.watcher, null);
	assert.equal(record.poll, undefined, "an event-driven workspace must not poll");
});

test("a directory without .git watches only its root entries", async (t) => {
	const dir = await makeTempDir(t, "dsh-git-badge-nogit-");
	releaseWatchers(t);
	watchWorkspace(dir, dir, "ws-nogit");
	const record = watchers.get(dir);
	assert.ok(record);
	assert.equal(record.watcher, null);
	assert.equal(record.poll, undefined, "no content poll runs");
	assert.ok(record.gitInitWatcher !== null && record.gitInitWatcher !== void 0, "only a root watcher runs");
	assert.equal(record.gitInitPoll, undefined, "and no timer runs");
});

test("a watcher that errors falls back to polling and still notifies", async (t) => {
	const repo = await makeRepo(t);
	releaseWatchers(t);
	withFastPoll(t);
	const seen = spyOn(t);
	watchWorkspace(repo.root, repo.root, "ws-poll");
	// simulate the real failure mode: the watcher is established, then dies
	// (inotify budget exhausted, tree replaced, permissions changed)
	watchers.get(repo.root).watcher.emit("error", new Error("simulated watcher failure"));
	const record = watchers.get(repo.root);
	assert.equal(record.watcher, null, "the dead watcher is dropped");
	assert.ok(record.poll !== undefined, "the degraded poll takes over");
	// wait for the baseline tick before changing anything — otherwise the change
	// is simply part of the baseline and there is nothing to announce
	await waitFor(() => record.pollKey !== void 0, { timeoutMs: 2000 });
	writeFileSync(join(repo.root, "polled.txt"), "x\n");
	const hit = await waitFor(() => seen.length > 0, { timeoutMs: 4000 });
	assert.ok(hit, "expected the fallback poll to notice the change");
	assert.equal(seen[0].workspace, "ws-poll");
	assert.equal(seen[0].path, repo.root);
});

test("the fallback poll reports a ref change it cannot see in the worktree", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("initial");
	releaseWatchers(t);
	withFastPoll(t);
	const seen = spyOn(t);
	watchWorkspace(repo.root, repo.root, "ws-refs");
	watchers.get(repo.root).watcher.emit("error", new Error("simulated"));
	// let the baseline tick settle before changing anything
	await waitFor(() => watchers.get(repo.root)?.pollKey !== void 0, { timeoutMs: 2000 });
	await repo.branch("feature-branch");
	const hit = await waitFor(() => seen.length > 0, { timeoutMs: 4000 });
	assert.ok(hit, "a new branch must move the refs fingerprint");
});

test("unwatchWorkspace stops the fallback poll too", async (t) => {
	const repo = await makeRepo(t);
	releaseWatchers(t);
	withFastPoll(t);
	const seen = spyOn(t);
	watchWorkspace(repo.root, repo.root, "ws-poll");
	watchers.get(repo.root).watcher.emit("error", new Error("simulated"));
	assert.ok(watchers.get(repo.root).poll !== undefined);
	unwatchWorkspace(repo.root);
	assert.equal(watchers.has(repo.root), false);
	writeFileSync(join(repo.root, "after-unwatch.txt"), "x\n");
	await new Promise((resolve) => setTimeout(resolve, 500));
	assert.equal(seen.length, 0, "a released workspace must stop notifying");
});

// ---- linked worktrees: the git dir lives OUTSIDE the worktree root ----

/** Sleep past the debounce window, for assertions that must stay silent. */
const settle = () => new Promise((resolve) => setTimeout(resolve, config.debounceMs + 500));

test("outerGitDir resolves a linked worktree's gitfile, and is null for a main worktree", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("initial");
	const linked = await repo.worktreeAdd({ name: "linked", branch: "feature" });
	assert.equal(outerGitDir(repo.root), null, "a main worktree's git dir sits inside its root");
	const dir = outerGitDir(linked);
	assert.ok(dir !== null, "a linked worktree has an out-of-tree git dir");
	assert.match(dir, /[\\/]worktrees[\\/]linked$/);
});

test("only a linked worktree needs the second watcher", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("initial");
	const linked = await repo.worktreeAdd({ name: "linked", branch: "feature" });
	releaseWatchers(t);
	watchWorkspace(repo.root, repo.root, "ws-main");
	watchWorkspace(linked, linked, "ws-linked");
	assert.equal(watchers.get(repo.root).extra, null, "a main worktree is fully covered by its root watch");
	assert.notEqual(watchers.get(linked).extra, null, "a linked worktree's git dir must be watched too");
});

test("REGRESSION: staging in a linked worktree notifies although nothing under it changes", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("initial");
	const linked = await repo.worktreeAdd({ name: "linked", branch: "feature" });
	// Dirty the tracked file BEFORE the watch exists, so no root-watch event can
	// arrive afterwards. `git add` then writes only
	// <main>/.git/worktrees/linked/index — nothing at all under `linked` — so the
	// git-dir watcher is the only thing that can possibly notify.
	writeFileSync(join(linked, "a.txt"), "changed\n");
	releaseWatchers(t);
	const seen = spyOn(t);
	watchWorkspace(linked, linked, "ws-linked");
	await runGit(linked, ["add", "a.txt"]);
	const hit = await waitFor(() => seen.length > 0, { timeoutMs: 3000 });
	assert.ok(hit, "a stage in a linked worktree must notify via the git-dir watcher");
	assert.equal(seen[0].workspace, "ws-linked");
	assert.equal(seen[0].path, linked);
});

test("unwatchWorkspace releases the linked worktree's git-dir watcher too", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("initial");
	const linked = await repo.worktreeAdd({ name: "linked", branch: "feature" });
	writeFileSync(join(linked, "a.txt"), "changed\n");
	releaseWatchers(t);
	const seen = spyOn(t);
	watchWorkspace(linked, linked, "ws-linked");
	unwatchWorkspace(linked);
	assert.equal(watchers.has(linked), false);
	// the exact operation the extra watcher exists to catch — it must stay silent
	await runGit(linked, ["add", "a.txt"]);
	await settle();
	assert.equal(seen.length, 0, "a released worktree must stop notifying");
});

test("a submodule's out-of-tree git dir is watched too", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("initial");
	const sub = await repo.submoduleAdd({ name: "sub" });
	// Dirty the tracked file BEFORE the watch exists, so no root-watch event can
	// arrive afterwards and only the git-dir watcher can possibly notify.
	writeFileSync(join(sub, "s.txt"), "changed\n");
	releaseWatchers(t);
	const seen = spyOn(t);
	watchWorkspace(sub, sub, "ws-sub");
	const record = watchers.get(sub);
	assert.notEqual(record.watcher, null, "the submodule directory is watched");
	assert.notEqual(record.extra, null, "and its git dir outside it is watched too");
	await runGit(sub, ["add", "s.txt"]);
	const hit = await waitFor(() => seen.length > 0, { timeoutMs: 3000 });
	assert.ok(hit, "staging in a submodule must notify via the git-dir watcher");
	assert.equal(seen[0].workspace, "ws-sub");
});
