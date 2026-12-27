/**
 * First-publish UI: the no-remote warning, its Publish action, and the
 * bilingual label. The node half owns the action; this half renders it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, elements, expand, rows, sessionsWithRunning, text } from "../test-support/client.mjs";

const PUBLISH = {
	args: "publish",
	why: "this work exists only on this computer",
	what: "publish the repository to GitHub",
	whyKey: "action.why.no-remote",
	whatKey: "action.what.publish-github"
};

const INFO = {
	branch: "main",
	rowToken: "publish",
	rowSeverity: "warn",
	rowTokenWhy: "this work exists only on this computer",
	rowWhyKey: "row.why.no-remote",
	setup: { issues: [{ code: "no-remote", blocking: false }] },
	actions: [PUBLISH]
};

const UNBORN = {
	branch: "main",
	rowToken: "commit",
	rowSeverity: "warn",
	rowWhyKey: "action.why.unborn",
	setup: { issues: [{ code: "no-remote", blocking: false }] },
	actions: []
};

function chipBody(client, data) {
	const tooltip = elements(expand(client.rawChip(data, data))).find((element) => element.type === "Tooltip");
	return expand(tooltip.props.label());
}

test("both cards warn that the work is only on this computer and offer /gh publish", () => {
	const client = createClient({ hover: true });
	const chip = chipBody(client, INFO);
	const row = client.rowDetail(INFO);
	for (const [name, card] of [["chip", chip], ["row", row]]) {
		assert.ok(text(card).includes("publish \u2014 this work exists only on this computer"), `${name} header carries the warning`);
		assert.equal(rows(card).some((r) => r.label === "setup"), false, `${name} card does not repeat the no-remote setup hint`);
		const publish = rows(card).find((r) => r.label === "publish");
		assert.ok(publish, `${name} card has a publish row`);
		assert.match(publish.value, /this work exists only on this computer/, `${name} row repeats the warning`);
		assert.match(publish.value, /\/gh publish/, `${name} row shows the command`);
		assert.match(publish.value, /publish the repository to GitHub/, `${name} row explains the command`);
	}
});

test("the publish row sends /gh publish to the agent", async () => {
	const client = createClient({ sessions: true });
	const card = client.rowDetail(INFO, { useSessions: sessionsWithRunning(false) });
	const button = elements(card).find((element) => element.type === "button" && element.props["aria-label"] === "Send /gh publish to the agent");
	assert.ok(button, "the publish row has a click-to-act button");
	await button.props.onClick();
	assert.deepEqual(client.prompts[0].content, [{ type: "text", text: "/gh publish" }]);
});

test("the publish row speaks Chinese", () => {
	const client = createClient({ locale: "zh" });
	const card = client.rowDetail(INFO);
	const publish = rows(card).find((r) => r.label === "发布");
	assert.ok(publish, "the publish row is localized");
	assert.match(publish.value, /这些工作只保存在这台电脑上/);
	assert.match(publish.value, /\/gh publish/);
	assert.ok(text(card).includes("发布 \u2014 这些工作只保存在这台电脑上"));
});

test("the publish token is drawn and carries the publish action name", () => {
	const client = createClient();
	const cell = client.rowToken(INFO);
	assert.equal(cell.props["aria-label"], "git action: publish");
	assert.ok(elements(cell).some((element) => element.type === "svg"), "the publish token uses the drawn arrow");
});

test("an unborn repository shows the no-commits warning and no Publish row", () => {
	const client = createClient();
	const row = client.rowDetail(UNBORN);
	assert.ok(text(row).includes("commit \u2014 no commits yet \u2014 add a file to save"), "the header names the missing commit");
	assert.equal(rows(row).some((r) => r.label === "publish"), false, "no dead-end Publish action");
	assert.equal(rows(row).some((r) => r.label === "setup"), false, "the no-remote setup hint stays hidden");
});
