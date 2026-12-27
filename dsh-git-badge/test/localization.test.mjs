/**
 * Full badge localization: labels, server action keys, PR state, file counts,
 * times and the clean risk gate in English and Chinese.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, elements, expand, rows, sessionsWithRunning, text } from "../test-support/client.mjs";

const BASE = {
	branch: "feat/x",
	upstream: "origin/feat/x",
	ahead: 2,
	behind: 0,
	stagedFiles: 1,
	unstagedFiles: 2,
	untrackedFiles: 3,
	untrackedMode: "all",
	operation: "rebase",
	rowToken: "push",
	rowSeverity: "business",
	rowTokenWhy: "2 ahead of origin/feat/x",
	rowWhyKey: "action.why.ahead",
	rowWhyParams: { n: 2, upstream: "origin/feat/x" },
	next: {
		args: "push",
		why: "2 ahead of origin/feat/x",
		what: "push local commits to the remote",
		whyKey: "action.why.ahead",
		whyParams: { n: 2, upstream: "origin/feat/x" },
		whatKey: "action.what.push",
		primary: true
	},
	mainAhead: 1,
	mainBehind: 0,
	mainBranch: "main",
	branchCommits: [{ sign: "+", hash: "abc1234", subject: "fix the thing", when: "2 hours ago" }],
	pr: { number: 7, state: "failing", draft: false, review: "REVIEW_REQUIRED", open: true }
};

function chipCards(client, data, detail = data) {
	const raw = client.rawChip(data, detail);
	return elements(expand(raw))
		.filter((el) => el.type === "Tooltip")
		.map((el) => expand(el.props.label()));
}

test("the chip card speaks Chinese for labels, action keys, files, operation and commits", () => {
	const client = createClient({ hover: true, locale: "zh" });
	const cards = chipCards(client, BASE, BASE);
	const card = cards.find((body) => text(body).includes("领先 origin/feat/x 2 个提交"));
	assert.ok(card, "the leading card opens with the localized action header");
	const labelRows = rows(card);
	const byLabel = (label) => labelRows.find((row) => row.label === label);
	const nextStep = byLabel("下一步")?.value ?? "";
	assert.ok(nextStep.includes("▸ /gh push"), "the button names the command");
	assert.ok(nextStep.includes("把本地提交推送到远程"), "the explanation is a separate line");
	assert.equal(byLabel("改动")?.value, "1 个已暂存 · 2 个未暂存 · 3 个未跟踪");
	assert.equal(byLabel("操作")?.value, "变基");
	assert.equal(byLabel("状态")?.value, "阻塞：检查失败");
	assert.equal(byLabel("基础分支")?.value, "领先 1，落后 0（main）");
	assert.ok(text(card).includes("2 小时前"), "git's relative commit age is localized");
});

test("the row card speaks Chinese and keeps the PR review label", () => {
	const client = createClient({ locale: "zh" });
	const card = client.rowDetail(BASE, { useSessions: sessionsWithRunning(false) });
	const labelRows = rows(card);
	const byLabel = (label) => labelRows.find((row) => row.label === label);
	assert.equal(byLabel("下一步")?.value.includes("把本地提交推送到远程"), true);
	assert.equal(byLabel("改动")?.value, "1 个已暂存 · 2 个未暂存 · 3 个未跟踪");
	assert.ok(byLabel("拉取请求")?.value.includes("需要审查"), "review.REVIEW_REQUIRED is localized");
	assert.equal(byLabel("拉取请求")?.value.includes("草稿"), false);
});

test("a Chinese draft PR still says 草稿", () => {
	const client = createClient({ locale: "zh" });
	const info = { ...BASE, pr: { ...BASE.pr, draft: true } };
	const card = client.rowDetail(info, { useSessions: sessionsWithRunning(false) });
	const prRow = rows(card).find((row) => row.label === "拉取请求");
	assert.match(prRow?.value ?? "", /草稿/);
});

test("the PR token's accessible name is Chinese", () => {
	const client = createClient({ locale: "zh" });
	const chip = client.chip(BASE, BASE);
	const token = elements(chip).find((el) => typeof el.props?.["aria-label"] === "string" && el.props["aria-label"].startsWith("拉取请求 7"));
	assert.ok(token, "the PR token carries a localized accessible name");
	assert.equal(token.props["aria-label"], "拉取请求 7，检查失败");
});

test("a non-Chinese token aria stays English", () => {
	const client = createClient();
	const chip = client.chip(BASE, BASE);
	const token = elements(chip).find((el) => typeof el.props?.["aria-label"] === "string" && el.props["aria-label"].startsWith("pull request 7"));
	assert.ok(token);
	assert.equal(token.props["aria-label"], "pull request 7, checks failing");
});

test("the token aria label is localized for merge as well", () => {
	const client = createClient({ locale: "zh" });
	const cell = client.rowToken({ ...BASE, rowToken: "merge", rowSeverity: "success" });
	assert.equal(cell.props["aria-label"], "Git 操作：合并");
});

test("the chip glyph card trigger is localized", () => {
	const client = createClient({ locale: "zh" });
	const button = elements(client.chip({ ...BASE, rowToken: "push", rowSeverity: "business" }))
		.find((element) => element.type === "button" && element.props.className === "dsh-git-badge-glyph-button");
	assert.ok(button !== void 0, "the glyph is a button");
	assert.equal(button.props["aria-label"], "显示 Git 详情：推送");
	assert.equal(button.props.title, "显示 Git 详情：推送");
});

test("a Chinese clean checkout does not compare against the translated word 干净", () => {
	const client = createClient({ locale: "zh" });
	const clean = {
		...BASE,
		stagedFiles: 0, unstagedFiles: 0, unmergedFiles: 0, untrackedFiles: 0,
		rowToken: "in sync", rowSeverity: "success", rowWhyKey: "row.why.in-sync", rowWhyParams: void 0,
		next: void 0, pr: void 0, operation: void 0, branchCommits: void 0
	};
	const card = client.rowDetail(clean, { useSessions: sessionsWithRunning(false) });
	assert.equal(rows(card).some((row) => row.label === "改动"), false, "a clean row keeps its short card");
});

test("the clean risk gate follows the locale", () => {
	const en = createClient().internals.cleanGate();
	const zh = createClient({ locale: "zh" }).internals.cleanGate();
	assert.equal(en.title, "Remove untracked files?");
	assert.equal(zh.title, "删除未跟踪文件？");
	assert.equal(zh.confirmLabel, "继续");
	assert.equal(zh.cancelLabel, "取消");
	assert.match(zh.description, /git clean -n/);
});

test("every server action i18n key has both an English and a Chinese message", () => {
	const here = dirname(fileURLToPath(import.meta.url));
	const server = readFileSync(join(here, "..", "lib", "index.js"), "utf8");
	const client = readFileSync(join(here, "..", "lib", "client.js"), "utf8");
	const keys = [...new Set([...server.matchAll(/"(?:action|row)\.(?:why|what)\.[A-Za-z0-9.-]+"/g)].map((match) => match[0].slice(1, -1)))];
	assert.ok(keys.length > 0, "the server must carry i18n keys");
	for (const key of keys) {
		const count = client.split(JSON.stringify(key) + ":").length - 1;
		assert.ok(count >= 2, `${key} must exist in both the English and the Chinese table`);
	}
});
