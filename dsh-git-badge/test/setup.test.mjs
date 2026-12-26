/**
 * Setup/health states: visibility for a non-repository, a setup chip, and
 * the localized setup row. The rules are in the node half; this half only
 * renders them and the new strings.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, elements, expand, rows, text } from "../test-support/client.mjs";

const NOT_REPO = {
	git: false,
	setup: { issues: [{ code: "not-repository", blocking: true }] },
	next: { args: "setup", why: "this folder is not a git repository yet", what: "finish the git setup", primary: true },
	rowToken: "setup",
	rowTokenWhy: "this folder is not a git repository yet",
	rowSeverity: "warn"
};

test("a non-repository with a setup issue shows a setup row glyph", () => {
	const client = createClient();
	const cell = client.rowToken(NOT_REPO);
	assert.ok(cell);
	assert.equal(cell.props["aria-label"], "git action: setup");
	assert.equal(text(cell), "\u2699");
});

test("a non-repository without a setup issue still shows nothing", () => {
	const client = createClient();
	assert.equal(client.rowToken({ git: false }), null);
});

test("a non-repository setup chip names set up git, and its card explains the issue", () => {
	const client = createClient({ tooltip: true, hover: true });
	const chip = client.chip(NOT_REPO, NOT_REPO);
	assert.ok(text(chip).includes("set up git"), `chip text: ${text(chip)}`);
	const tooltip = elements(expand(client.rawChip(NOT_REPO, NOT_REPO))).find((el) => el.type === "Tooltip");
	assert.ok(tooltip);
	const body = expand(tooltip.props.label());
	const bodyText = text(body);
	assert.ok(bodyText.includes("this folder is not a git repository yet"));
	assert.ok(bodyText.includes("use /gh setup to fix this"));
	assert.ok(bodyText.includes("finish the git setup"));
	assert.equal(bodyText.includes("branch"), false, "a non-repository has no branch lineage");
});

test("a repository keeps its branch and adds a setup row for a non-blocking hint", () => {
	const info = {
		branch: "main",
		rowToken: "in sync",
		rowSeverity: "success",
		rowTokenWhy: "clean and matching the remote",
		setup: { issues: [{ code: "gh-missing", blocking: false }] }
	};
	const client = createClient({ tooltip: true, hover: true });
	const tooltip = elements(expand(client.rawChip(info, info))).find((el) => el.type === "Tooltip");
	const body = expand(tooltip.props.label());
	assert.ok(text(body).includes("in sync"));
	const setup = rows(body).find((row) => row.label === "setup");
	assert.ok(setup, "the card has a setup row");
	assert.match(setup.value, /GitHub CLI is not installed/);
	assert.match(setup.value, /\/gh setup/);
	const cell = client.rowToken(info);
	assert.equal(cell.props["aria-label"], "git action: in sync");
});

test("the new setup strings follow the client locale", () => {
	const client = createClient({ tooltip: true, hover: true, locale: "zh" });
	const cell = client.rowToken(NOT_REPO);
	assert.equal(cell.props["aria-label"], "Git 操作：配置");
	const chip = client.chip(NOT_REPO, NOT_REPO);
	assert.ok(text(chip).includes("配置 Git"));
	const tooltip = elements(expand(client.rawChip(NOT_REPO, NOT_REPO))).find((el) => el.type === "Tooltip");
	const body = expand(tooltip.props.label());
	const bodyText = text(body);
	assert.ok(bodyText.includes("此文件夹还不是 Git 仓库"));
	assert.ok(bodyText.includes("运行 /gh setup 来修复"));
	assert.ok(bodyText.includes("完成 Git 配置"));
});

test("setup actions from the server are offered for a non-repository", () => {
	const { ghSkillActions } = createClient().internals;
	const actions = [{ args: "setup", why: "x", what: "y", primary: true }];
	assert.deepEqual(ghSkillActions({ ...NOT_REPO, actions }), actions);
});
