/**
 * Click-to-act: the next-step row sends the /gh message through the session
 * service and shows the send state. The UI stays in the existing cards.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, elements, expand, sessionsWithRunning, text } from "../test-support/client.mjs";

const INFO = {
	branch: "feat/x",
	upstream: "origin/feat/x",
	ahead: 2,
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
	}
};

function chipCards(client, data, props = {}) {
	const raw = client.rawChip(data, data, props);
	const cards = [];
	for (const el of elements(expand(raw))) {
		if (el.type === "Tooltip") cards.push(expand(el.props.label()));
		if (el.type === "HoverCard") cards.push(expand(el.props.content));
	}
	return cards;
}

function findButton(card, label) {
	return elements(card).find((el) => el.type === "button" && el.props["aria-label"] === label);
}

test("the chip's next step is a button that sends the /gh invocation", async () => {
	const client = createClient({ tooltip: true, hover: true, sessions: true });
	const card = chipCards(client, INFO, { useSessions: sessionsWithRunning(false) })
		.find((body) => text(body).includes("Send") || text(body).includes("next step"));
	const button = findButton(card, "Send /gh push to the agent");
	assert.ok(button, "the next-step row renders a button when the sessions service exists");
	assert.equal(button.props.type, "button");
	await button.props.onClick();
	assert.equal(client.prompts.length, 1, "one click sends one message");
	assert.deepEqual(client.prompts[0].content, [{ type: "text", text: "/gh push" }]);
	assert.equal(client.prompts[0].mode, "queue");
});

test("the chip card uses a content-sized preview HoverCard when a sender exists", () => {
	const client = createClient({ tooltip: true, hover: true, sessions: true });
	const raw = client.rawChip(INFO, INFO, { useSessions: sessionsWithRunning(false) });
	const nodes = elements(expand(raw));
	const hover = nodes.find((el) => el.type === "HoverCard");
	assert.ok(hover, "the pointer may rest on the card");
	assert.equal(hover.props.variant, "preview", "the preview layout, not the 244px compact card");
	const anchor = expand(hover.props.anchor);
	const widthAnchor = elements(anchor).find((el) => el.props?.ref === hover.props.widthAnchorRef);
	assert.ok(widthAnchor, "the hidden measurement anchor sits inside the card anchor");
	assert.equal(widthAnchor.props.style.width, "max-content", "the card follows the content width");
	assert.equal(widthAnchor.props.style.maxWidth, "min(360px, calc(100vw - 112px))", "with a 360px cap");
	assert.equal(widthAnchor.props.style.padding, "0 24px", "the padding cancels the preview insets");
	const measured = elements(widthAnchor).find((el) => el.props?.style?.width === "max-content" && el.props?.style?.padding === "12px 16px");
	assert.ok(measured, "the hidden measurement card supplies the content width");
	const content = expand(hover.props.content);
	const root = elements(content).find((el) => el.props?.style?.padding === "12px 16px");
	assert.ok(root, "the preview content carries its own padding");
	assert.equal(root.props.style.width, "100%");
});

test("the session-row card offers the same action, including /gh setup", async () => {
	const client = createClient({ sessions: true });
	const push = client.rowDetail(INFO, { useSessions: sessionsWithRunning(false) });
	const pushButton = findButton(push, "Send /gh push to the agent");
	assert.ok(pushButton, "the row card's next-step row is actionable");
	await pushButton.props.onClick();
	assert.deepEqual(client.prompts[0].content, [{ type: "text", text: "/gh push" }]);

	const noRepo = {
		git: false,
		setup: { issues: [{ code: "not-repository", blocking: true }] },
		next: { args: "setup", why: "this folder is not a git repository yet", what: "finish the git setup", primary: true },
		rowToken: "setup",
		rowSeverity: "warn"
	};
	const setup = client.rowDetail(noRepo, { useSessions: sessionsWithRunning(false) });
	const setupButton = findButton(setup, "Send /gh setup to the agent");
	assert.ok(setupButton, "a setup card can send /gh setup");
	await setupButton.props.onClick();
	assert.deepEqual(client.prompts[1].content, [{ type: "text", text: "/gh setup" }]);
});

test("without the sessions service the card keeps the plain next-step text", () => {
	const client = createClient({ tooltip: true, hover: true });
	const cards = chipCards(client, INFO, { useSessions: sessionsWithRunning(false) });
	const card = cards.find((body) => text(body).includes("\u25B8 /gh push"));
	assert.ok(card, "the text is still there");
	assert.equal(elements(card).some((el) => el.type === "button"), false, "no dead button without a sender");
});

test("the send status maps sending, running, done and failed", () => {
	const { nextStepStatusKey } = createClient().internals;
	assert.equal(nextStepStatusKey("idle", false, false), void 0);
	assert.equal(nextStepStatusKey("sending", false, false), "action.sending");
	assert.equal(nextStepStatusKey("sent", false, false), "action.sent");
	assert.equal(nextStepStatusKey("sent", true, false), "action.running");
	assert.equal(nextStepStatusKey("sent", false, true), "action.done");
	assert.equal(nextStepStatusKey("failed", false, false), "action.failed");
});

test("the action button is localized", async () => {
	const client = createClient({ tooltip: true, hover: true, locale: "zh", sessions: true });
	const card = chipCards(client, INFO, { useSessions: sessionsWithRunning(false) })
		.find((body) => text(body).includes("领先 origin/feat/x 2 个提交"));
	const button = findButton(card, "发送 /gh push 给助手");
	assert.ok(button, "the button's accessible name follows the locale");
	await button.props.onClick();
	assert.deepEqual(client.prompts[0].content, [{ type: "text", text: "/gh push" }]);
});
