/**
 * Secret-warning UI in the chip and the session-row hover card.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { children, createClient, elements, expand, rows, sessionsWithRunning, text } from "../test-support/client.mjs";

const SECRET_INFO = {
	branch: "feat/x",
	upstream: "origin/feat/x",
	ahead: 0,
	behind: 0,
	stagedFiles: 1,
	unstagedFiles: 0,
	untrackedFiles: 0,
	rowToken: "secret",
	rowSeverity: "error",
	rowWhyKey: "action.why.secrets.one",
	rowWhyParams: { n: 1 },
	secretTotal: 1,
	secrets: [{ path: ".env", rule: "env-file" }],
	next: {
		args: "secrets",
		why: "1 possible secret in pending changes",
		what: "review possible secrets",
		whyKey: "action.why.secrets.one",
		whyParams: { n: 1 },
		whatKey: "action.what.secrets",
		primary: true
	}
};

const ALL_RULES = ["private-key", "github-token", "aws-access-key", "stripe-secret-key", "slack-token", "google-api-key", "npm-token", "npm-auth-token", "env-file", "key-file", "credentials-file"];
const EN_LABELS = ["private key", "GitHub token", "AWS access key", "Stripe secret key", "Slack token", "Google API key", "npm token", "npm auth token", ".env file", "key file", "credentials file"];
const ZH_LABELS = ["私钥", "GitHub 令牌", "AWS 访问密钥", "Stripe 密钥", "Slack 令牌", "Google API 密钥", "npm 令牌", "npm 认证令牌", ".env 文件", "密钥文件", "凭据文件"];
const ALL_FINDINGS = ALL_RULES.map((rule, index) => ({ path: "file-" + index, rule }));
const ALL_INFO = {
	...SECRET_INFO,
	secrets: ALL_FINDINGS,
	secretTotal: ALL_FINDINGS.length,
	rowWhyKey: "action.why.secrets.other",
	rowWhyParams: { n: ALL_FINDINGS.length },
	next: {
		...SECRET_INFO.next,
		whyKey: "action.why.secrets.other",
		whyParams: { n: ALL_FINDINGS.length }
	}
};

function cardBodies(client, data, detail = data) {
	const raw = client.rawChip(data, detail);
	const cards = [];
	for (const element of elements(expand(raw))) {
		if (element.type === "Tooltip") cards.push(expand(element.props.label()));
		if (element.type === "HoverCard") cards.push(expand(element.props.content));
	}
	return cards;
}

test("the chip and row show the secret token and key glyph", () => {
	const client = createClient();
	const cell = client.rowToken(SECRET_INFO);
	assert.equal(cell.props["aria-label"], "git action: secret");
	assert.ok(children(cell).some((child) => child.type === "svg"), "the key glyph is drawn");
	const chip = client.chip(SECRET_INFO, SECRET_INFO);
	const chipButton = elements(chip).find((element) => element.type === "button" && element.props.className === "dsh-git-badge-glyph-button");
	assert.ok(chipButton, "the chip leads with the key glyph trigger");
	assert.equal(chipButton.props["aria-label"], "Show Git details for secret");
	assert.ok(elements(chipButton).some((element) => element.type === "svg"), "the chip draws the key glyph");
});

test("both hover cards show the secrets row and send /gh secrets", async () => {
	const client = createClient({ hover: true, sessions: true });
	const row = client.rowDetail(SECRET_INFO, { useSessions: sessionsWithRunning(false) });
	const rowSecrets = rows(row).find((entry) => entry.label === "secrets");
	assert.ok(rowSecrets);
	assert.equal(rowSecrets.value, ".env — .env file");
	assert.ok(rows(row).some((entry) => entry.label === "next step" && entry.value.includes("/gh secrets")));
	assert.equal(text(row).includes("/gh commit"), false);
	const rowButton = elements(row).find((element) => element.type === "button" && element.props["aria-label"] === "Send /gh secrets to the agent");
	assert.ok(rowButton);
	await rowButton.props.onClick();
	assert.deepEqual(client.prompts[0].content, [{ type: "text", text: "/gh secrets" }]);
	const chipRow = cardBodies(client, SECRET_INFO).find((body) => text(body).includes("1 possible secret in pending changes"));
	assert.ok(chipRow);
	const chipSecrets = rows(chipRow).find((entry) => entry.label === "secrets");
	assert.ok(chipSecrets);
	assert.equal(chipSecrets.value, ".env — .env file");
	assert.ok(rows(chipRow).some((entry) => entry.label === "next step" && entry.value.includes("/gh secrets")));
	assert.equal(text(chipRow).includes("/gh commit"), false);
	const chipButton = elements(chipRow).find((element) => element.type === "button" && element.props["aria-label"] === "Send /gh secrets to the agent");
	assert.ok(chipButton);
	await chipButton.props.onClick();
	assert.equal(client.prompts.length, 2);
});

test("the secret card speaks Chinese and covers every rule label", async () => {
	const client = createClient({ locale: "zh", hover: true, sessions: true });
	const cell = client.rowToken(SECRET_INFO);
	assert.equal(cell.props["aria-label"], "Git 操作：敏感信息");
	const row = client.rowDetail(ALL_INFO, { useSessions: sessionsWithRunning(false) });
	const secrets = rows(row).find((entry) => entry.label === "敏感信息");
	assert.ok(secrets);
	for (const label of ZH_LABELS) assert.ok(secrets.value.includes(label), "the card labels " + label);
	assert.ok(rows(row).some((entry) => entry.label === "下一步" && entry.value.includes("检查可能的敏感信息")));
	assert.ok(text(row).includes("敏感信息 — 待提交改动中有 11 个可能的敏感信息"), "the plural message is Chinese");
	const rowButton = elements(row).find((element) => element.type === "button" && element.props["aria-label"] === "发送 /gh secrets 给助手");
	assert.ok(rowButton);
	const chipRow = cardBodies(client, SECRET_INFO).find((body) => text(body).includes("待提交改动中有 1 个可能的敏感信息"));
	assert.ok(chipRow);
	assert.ok(rows(chipRow).some((entry) => entry.label === "敏感信息" && entry.value.includes(".env — .env 文件")));
});

test("the secret card covers every English rule label", () => {
	const client = createClient({ hover: true });
	const row = client.rowDetail(ALL_INFO, { useSessions: sessionsWithRunning(false) });
	const secrets = rows(row).find((entry) => entry.label === "secrets");
	assert.ok(secrets);
	for (const label of EN_LABELS) assert.ok(secrets.value.includes(label), "the card labels " + label);
	assert.ok(text(row).includes("secret — 11 possible secrets in pending changes"));
});
