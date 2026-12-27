/**
 * The ranking order: the Config schema, the legacy JSON fallback, and the
 * settings page's reorder primitive.
 *
 * The Host order lives in a volatile Config field. DSH validates and persists
 * that field. The client page edits the shared Config form. This file proves
 * the schema contract, the live value read, and the legacy file seed without
 * booting DSH.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config, apply, nextActions, normalizeOrder, seedOrder } from "../lib/index.js";
import { fakeCtx } from "../test-support/harness.mjs";

const DEFAULT_ORDER = ["operation", "unmerged", "conflict", "review", "sync", "publish", "merge", "commit", "checks"];

test("Config exposes order as a volatile field with the default order", () => {
	const field = Config.dict?.order;
	assert.ok(field, "Config declares an order field");
	assert.equal(field.meta?.volatile, true, "the order field is volatile");
	assert.deepEqual(field.meta?.default, DEFAULT_ORDER, "the default order is complete");
});

test("normalizeOrder keeps an existing stored order valid and appends new categories", () => {
	// The migration contract: a user whose order predates `conflict` and `review`
	// keeps their ranking, with the two new categories appended (so they rank
	// last) rather than re-ranking anything silently.
	const stored = ["operation", "unmerged", "sync", "publish", "merge", "commit", "checks"];
	const normalized = normalizeOrder(stored);
	assert.deepEqual(normalized, ["operation", "unmerged", "sync", "publish", "merge", "commit", "checks", "conflict", "review"]);
	// every stored category keeps its relative position
	assert.deepEqual(normalized.filter((cat) => stored.includes(cat)), stored);
	// a partial order still normalises, and unknown names are dropped
	assert.deepEqual(
		normalizeOrder(["commit", "sync", "bogus"]),
		["commit", "sync", "operation", "unmerged", "conflict", "review", "publish", "merge", "checks"]
	);
	// garbage falls back to the full default, new categories included
	assert.deepEqual(normalizeOrder("nope"), DEFAULT_ORDER);
});

test("a pre-Config JSON file seeds the fallback order", (t) => {
	const home = mkdtempSync(join(tmpdir(), "dsh-git-badge-legacy-"));
	const previousHome = process.env.DSH_HOME;
	const { ctx, disposeAll } = fakeCtx();
	t.after(() => {
		disposeAll();
		seedOrder();
		if (previousHome === void 0) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
	});
	process.env.DSH_HOME = home;
	writeFileSync(join(home, "git-badge-next.json"), JSON.stringify({ order: ["commit", "sync"] }));
	apply(ctx);
	const next = nextActions({ git: true, upstream: "o/m", behind: 2, stagedFiles: 1 }).next;
	assert.equal(next.args, "commit", "the file's order wins and ranks commit first");
});

test("a live Config order is what nextActions ranks by", (t) => {
	const { ctx, disposeAll } = fakeCtx();
	let current = ["commit", "sync"];
	apply(ctx, { order: { get: () => current } });
	t.after(() => {
		disposeAll();
		seedOrder();
	});
	const info = { git: true, upstream: "o/m", behind: 2, stagedFiles: 1 };
	assert.equal(nextActions(info).next.args, "commit", "the Config order wins");
	current = ["sync", "commit"];
	assert.equal(nextActions(info).next.args, "pull", "a later Config value applies without a restart");
});

test("the new categories are rankable: a configured order sets the row token", (t) => {
	const { ctx, disposeAll } = fakeCtx();
	apply(ctx, { order: { get: () => ["commit", "review"] } });
	t.after(() => {
		disposeAll();
		seedOrder();
	});
	const info = {
		git: true,
		upstream: "o/m",
		stagedFiles: 1,
		pr: { number: 9, state: "passing", review: "CHANGES_REQUESTED", open: true }
	};
	assert.equal(nextActions(info).rowToken, "commit", "the configured order wins, and `review` is rankable");
});

// ---------------------------------------------------------------------------
// the page's reorder primitive (client half, pure)
// ---------------------------------------------------------------------------

test("moveCategory swaps neighbours, is immutable, and no-ops at the ends", async () => {
	const { createClient } = await import("../test-support/client.mjs");
	const { moveCategory } = createClient().internals;
	const order = ["operation", "unmerged", "sync", "publish", "merge", "commit", "checks"];
	assert.deepEqual(moveCategory(order, 2, -1), ["operation", "sync", "unmerged", "publish", "merge", "commit", "checks"], "up");
	assert.deepEqual(moveCategory(order, 2, 1), ["operation", "unmerged", "publish", "sync", "merge", "commit", "checks"], "down");
	assert.deepEqual(moveCategory(order, 0, -1), order, "top cannot move up");
	assert.deepEqual(moveCategory(order, order.length - 1, 1), order, "bottom cannot move down");
	assert.deepEqual(moveCategory(order, 99, 1), order, "out of range is a no-op");
	assert.deepEqual(order, ["operation", "unmerged", "sync", "publish", "merge", "commit", "checks"], "the input is never mutated");
});

test("the order page registers on settings.section and saves through configForms", async () => {
	const { createClient, elements, text } = await import("../test-support/client.mjs");
	const client = createClient({ settings: { order: ["operation", "sync", "commit"] } });
	assert.ok(client.slots.includes("settings.section"), "the order page uses the settings section seat");
	assert.equal(client.slots.includes("settings.plugin.item"), false, "the removed settings.plugin.item seat is not used");
	assert.deepEqual(client.settings.getCalls, ["git-badge"], "the page reads the plugin entry's Config form");
	assert.deepEqual(client.settings.served, ["git-badge"], "the page waits for the Host to serve that entry");
	const before = client.section();
	assert.match(text(before), /resume a paused merge\/rebase/, "the English help text is rendered");
	const header = elements(before).find((element) => element.type === "button" && typeof element.props["aria-label"] === "string" && element.props["aria-label"].startsWith("Collapse:"));
	assert.ok(header !== void 0, "the collapse control is rendered");
	assert.ok(elements(header).some((element) => element.type === "svg"), "the collapse control uses a local chevron icon");
	const down = elements(before).find((element) => element.type === "button" && element.props["aria-label"] === "Move down operation");
	assert.ok(down, "the page renders the first category with a move-down button");
	down.props.onClick();
	const afterMove = client.section();
	const save = elements(afterMove).find((element) => element.type === "button" && element.props.children === "Save");
	assert.ok(save && save.props.disabled === false, "a staged reorder enables Save");
	save.props.onClick();
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(client.settings.mutations.length, 1, "one write reaches the form");
	assert.deepEqual(client.settings.mutations[0][0], { op: "set", path: ["order"], value: ["sync", "operation", "commit"] });
});

test("the Settings page has an English and a Chinese message for every key", async () => {
	const { createClient } = await import("../test-support/client.mjs");
	const messages = createClient().internals.settingsMessages;
	assert.ok(messages, "the Settings table is exported for tests");
	assert.deepEqual(Object.keys(messages.zh).sort(), Object.keys(messages.en).sort());
	for (const [key, value] of Object.entries(messages.en)) {
		assert.equal(typeof value, "string", `${key} is a string`);
		assert.ok(value.length > 0, `${key} has English text`);
		assert.ok(messages.zh[key].length > 0, `${key} has Chinese text`);
	}
});

test("the Settings page speaks Chinese", async () => {
	const { createClient, elements, text } = await import("../test-support/client.mjs");
	const client = createClient({ settings: { order: ["operation", "sync", "commit"] }, locale: "zh" });
	const page = client.section();
	const body = text(page);
	assert.match(body, /Git 徽章/, "the page title is Chinese");
	assert.match(body, /徽章优先建议哪一类操作/, "the page description is Chinese");
	assert.match(body, /继续暂停的合并或变基/, "the operation help is Chinese");
	assert.match(body, /拉取，或变基并在确认后强制推送/, "the sync help is Chinese");
	assert.match(body, /暂存并提交工作区的改动/, "the commit help is Chinese");
	const down = elements(page).find((element) => element.type === "button" && element.props["aria-label"] === "下移 操作");
	assert.ok(down, "the move-down label is Chinese");
	const save = elements(page).find((element) => element.type === "button" && element.props.children === "保存");
	assert.ok(save, "the save button is Chinese");
	assert.equal(client.settings.spec.label(), "Git 徽章", "the section label is Chinese");
});
