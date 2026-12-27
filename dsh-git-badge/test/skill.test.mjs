/**
 * The shipped `gh` skill's safety contract.
 *
 * The skill is prose the agent follows, so the suite cannot execute it — but two
 * of its rules are load-bearing enough to pin: the destructive verb must show
 * the dry run first, and it must forbid the flags that widen the blast radius.
 * A skill edit that drops either is a behaviour change, and this is where it
 * fails.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeCtx } from "../test-support/harness.mjs";

const SKILL = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "skill", "gh", "SKILL.md"), "utf8");
/** Prose assertions run on the unwrapped text — the skill is hard-wrapped. */
const FLAT = SKILL.replace(/\s+/gu, " ");

test("/gh clean documents the dry run BEFORE the forced run", () => {
	const dry = SKILL.indexOf("git clean -n");
	const force = SKILL.indexOf("git clean -f");
	assert.notEqual(dry, -1, "the dry run must be documented");
	assert.notEqual(force, -1, "the forced run must be documented");
	assert.ok(dry < force, "the dry run must come first in the verb's steps");
	assert.match(FLAT, /quote its output back verbatim/, "the user approves the LIST, not the idea of cleaning");
});

test("/gh clean forbids the flags that widen the blast radius", () => {
	for (const flag of ["`-x`", "`-d`", "bare `git clean -f`"]) {
		assert.ok(FLAT.includes(flag), `the skill must name ${flag} as forbidden`);
	}
	assert.match(FLAT, /no reflog and no stash entry/, "and say why: untracked files are unrecoverable");
});

test("the hard rules tie the dry run to the clean verb", () => {
	assert.match(FLAT, /`\/gh clean`'s dry run and verbatim quote come before any `git clean -f`/);
});

test("/gh order and /gh next name the new row-only categories", () => {
	// `conflict` and `review` are ROW-ONLY: no `/gh` verb covers them, so the
	// skill must order them AND must not promise a command for them.
	assert.match(FLAT, /`conflict`/, "the order list names conflict");
	assert.match(FLAT, /`review`/, "the order list names review");
	assert.match(FLAT, /`CHANGES_REQUESTED`/, "/gh next names the changes-requested case");
	assert.match(FLAT, /`REVIEW_REQUIRED`/, "/gh next names the review-required case");
	assert.match(FLAT, /do not invent a command for it/, "and says there is no verb");
});

test("/gh push handles an upstream that names a different branch", () => {
	// A feature branch created from origin/main tracks origin/main, and a bare
	// push is refused under push.default=simple. The skill must name the refusal
	// and the command that repairs it.
	assert.match(FLAT, /push\.default=simple/, "it names the git refusal");
	assert.match(FLAT, /upstream names a different branch/, "it names the case");
});

test("/gh setup names each missing piece and keeps the fixes behind explicit consent", () => {
	for (const needle of ["/gh setup", "git init", "git config", "git remote add", "gh auth login", "git-scm.com"]) {
		assert.ok(FLAT.includes(needle), `the setup verb must document ${needle}`);
	}
	assert.match(FLAT, /Never guess a name, an email or a remote URL/, "it forbids invented identity and remotes");
	assert.match(FLAT, /do not start it yourself/, "the interactive login is not started by the agent");
	assert.match(FLAT, /Never ask the user to paste a token/, "the skill never asks for a credential in chat");
});

test("the hard rules require an explicit yes for every setup change", () => {
	assert.match(FLAT, /Never `git init`, set `user.name` or `user.email`, add a remote/, "setup changes are gated too");
});

test("/gh setup adds a README for a new repository with the git init approval", () => {
	const start = SKILL.indexOf("**No repository:**");
	const end = SKILL.indexOf("**Missing identity:**", start);
	assert.notEqual(start, -1, "the no-repository step exists");
	assert.ok(end > start, "the README rule stays inside that step");
	const noRepo = SKILL.slice(start, end).replace(/\s+/gu, " ");
	assert.match(noRepo, /README\.\*/, "it recognizes README case variants and extensions");
	assert.match(noRepo, /any letter case/, "the README check ignores case");
	assert.match(noRepo, /`# README`/, "the file has the README heading");
	assert.ok(noRepo.includes("Repo initialised by [dsh-workspace-git-badge](https://github.com/Kevin-McIsaac/dsh-workspace-git-badge)."), "the file has the requested sentence and link");
	assert.match(noRepo, /One explicit yes covers both/, "the git init approval covers the README");
	assert.match(noRepo, /Do not create a README/, "an existing README is left alone");
	assert.match(noRepo, /Do not commit the new file/, "the README is not committed by setup");
});

// ---------------------------------------------------------------------------
// the menu entry (client half): /gh clean appears only with untracked files,
// last, and carrying the host's risk gate
// ---------------------------------------------------------------------------

test("the server offers clean only with untracked files, and last", async () => {
	// the rules moved into the node half with the action list (the client renders
	// it verbatim now), so this drives nextActions directly
	const { nextActions } = await import("../lib/index.js");
	const base = { git: true, branch: "feat/x", upstream: "origin/feat/x", ahead: 0, behind: 0, dirty: false, stagedFiles: 0, unstagedFiles: 0, untrackedFiles: 0 };
	const without = nextActions({ ...base, untrackedFiles: 0 });
	assert.equal(without.actions.some((a) => a.args === "clean"), false, "nothing to clean, nothing offered");
	const withFiles = nextActions({ ...base, stagedFiles: 1, untrackedFiles: 2 });
	assert.equal(withFiles.actions[withFiles.actions.length - 1].args, "clean", "offered last");
	assert.equal(withFiles.actions[0].args, "commit", "and never the primary suggestion");
	const entry = withFiles.actions[withFiles.actions.length - 1];
	assert.equal(entry.danger, true, "flagged so the picker attaches the gate");
	assert.match(entry.what, /asks first/);
});

test("the server never suggests a pull request FROM the default branch", async () => {
	const { nextActions } = await import("../lib/index.js");
	const cleanMain = {
		git: true, branch: "main", upstream: "origin/main", ahead: 0, behind: 0,
		dirty: false, stagedFiles: 0, unstagedFiles: 0, untrackedFiles: 0, defaultBranch: true
	};
	assert.deepEqual(nextActions(cleanMain).actions, [], "clean main has nothing to offer");
	assert.equal(nextActions(cleanMain).next, null, "and no primary suggestion");
	// the same state on a FEATURE branch is the case the entry exists for
	const cleanFeature = { ...cleanMain, branch: "feat/x", upstream: "origin/feat/x", defaultBranch: false };
	assert.equal(nextActions(cleanFeature).actions[0].args, "pr");
});

test("the client renders the server's list verbatim", async () => {
	const { createClient } = await import("../test-support/client.mjs");
	const { ghSkillActions } = createClient().internals;
	const serverList = [
		{ args: "push", why: "1 ahead", what: "push", command: "git push", primary: true },
		{ args: "merge 46", why: "ready", what: "merge (squash)" },
		{ args: "clean", why: "2 untracked files", what: "remove untracked files", danger: true }
	];
	assert.deepEqual(ghSkillActions({ git: true, actions: serverList }), serverList, "verbatim, gate flags included");
	assert.deepEqual(ghSkillActions({ git: true }), [], "nothing to render");
});

test("the clean risk gate carries every field the host's confirmation renders", async () => {
	const { createClient } = await import("../test-support/client.mjs");
	const { cleanGate } = createClient().internals;
	const gate = cleanGate();
	for (const field of ["title", "description", "acknowledgeLabel", "cancelLabel", "confirmLabel"]) {
		assert.equal(typeof gate[field], "string", `${field} must be a string`);
		assert.ok(gate[field].length > 0, `${field} must not be empty`);
	}
	assert.match(gate.description, /no reflog and no stash entry/, "the gate says WHY it is dangerous");
	assert.match(gate.acknowledgeLabel, /cannot be recovered/, "the checkbox states the risk");
});

// ---------------------------------------------------------------------------
// the default branch: no pull request is ever suggested FROM main
// ---------------------------------------------------------------------------

test("the skill guards commits with the secret scanner", () => {
	assert.ok(FLAT.includes("/gh secrets"), "the skill names the secrets verb");
	assert.ok(SKILL.includes("{{SECRETS_SCAN}}"), "the packaged skill holds the scanner placeholder");
	assert.ok(SKILL.includes("{{SECRETS_SCAN_HISTORY}}"), "the packaged skill holds the history scanner placeholder");
	assert.ok(FLAT.includes("Before staging or committing, run the secret scanner"), "the next action checks before commit");
	assert.ok(FLAT.includes("first run the secret scanner from `/gh secrets`"), "the commit verb checks first");
	assert.ok(FLAT.includes("Never print a secret value"), "the hard rules keep values out of chat");
	assert.ok(FLAT.includes("Do not stage or commit when the secret scanner reports a finding"), "the hard rules block the commit path");
	assert.ok(FLAT.includes("There is no allowlist"), "the ignore policy is explicit");
});

test("/gh publish scans both scopes and asks before create and before push", () => {
	assert.ok(FLAT.includes("/gh publish"), "the publish verb exists");
	const publishAt = SKILL.indexOf("**`/gh publish`**");
	assert.notEqual(publishAt, -1, "the publish verb has its own section");
	const section = SKILL.slice(publishAt, SKILL.indexOf("- **`/gh push`**", publishAt));
	const flatSection = section.replace(/\s+/gu, " ");
	assert.match(flatSection, /git rev-parse --verify HEAD/, "it checks for a first commit");
	assert.match(flatSection, /offer to make the first commit/, "it offers the first commit");
	assert.match(flatSection, /git status --porcelain/, "it checks for files before that commit");
	assert.match(flatSection, /add a file first/, "an empty repository is told to add a file");
	assert.match(flatSection, /explicit yes\. Then stage the named files and commit/, "the first commit needs consent");
	assert.match(flatSection, /gh auth status/, "it checks the GitHub login first");
	assert.match(flatSection, /\{\{SECRETS_SCAN\}\}/, "it runs the pending scanner");
	assert.match(flatSection, /\{\{SECRETS_SCAN_HISTORY\}\}/, "it runs the history scanner");
	assert.match(flatSection, /If either reports a finding, stop/, "a finding stops the publish");
	assert.match(flatSection, /\.gitignore/, "it suggests an ignore entry for an untracked finding");
	assert.match(flatSection, /old commit/, "it explains that history is not removed by a new commit");
	assert.match(flatSection, /with `private` as the default/, "private is the default visibility");
	assert.match(flatSection, /explicit yes before you create the repository/, "creation needs consent");
	assert.match(flatSection, /explicit yes before the first push/, "the first push needs consent");
	assert.match(flatSection, /gh repo create <name> --private --source <repo-root> --remote origin/, "the create command is explicit");
	assert.match(flatSection, /git push -u origin <branch>/, "the push command is explicit");
	assert.ok(section.indexOf("{{SECRETS_SCAN_HISTORY}}") < section.indexOf("gh repo create"), "the history scan comes before the remote change");
});

test("/gh next and /gh push route a missing remote to publish", () => {
	assert.match(FLAT, /when there is no remote and the work is clean, do not push and do not invent one/, "next does not invent a remote");
	assert.match(FLAT, /If there is no remote, use `\/gh publish`/, "push points to publish");
	assert.match(FLAT, /if there is no commit yet, use the first-commit step of `\/gh publish`/, "next guides the first commit");
	assert.match(FLAT, /a new repository needs a first commit before `\/gh publish`/, "setup says the first commit comes before publish");
});

test("the hard rules gate repository creation and public visibility", () => {
	assert.match(FLAT, /Never create a GitHub repository or push to a new remote without an explicit yes for each step/);
	assert.match(FLAT, /Never make a public repository the default/);
});

test("the plugin's apply() registers the /gh skill with the host registry", async (t) => {
	// Runtime registration follows the plugin version and needs no write to the
	// user's home. This pins that apply() actually registers the packaged body.
	const { apply } = await import("../lib/index.js");
	const { ctx, registeredSkills, disposeAll } = fakeCtx({ workspaces: [], skills: {} });
	apply(ctx);
	t.after(() => disposeAll());
	assert.equal(registeredSkills.length, 1, "apply() registers exactly one skill");
	assert.equal(registeredSkills[0].name, "gh");
	assert.match(registeredSkills[0].description, /Git and GitHub operations/);
	assert.equal(registeredSkills[0].source, "runtime", "the registry's loaded definition requires a string source");
	assert.match(registeredSkills[0].content, /\/gh setup/, "the registered body includes the setup verb");
	assert.match(registeredSkills[0].content, /^# gh/m, "the body is the packaged markdown");
	assert.equal(registeredSkills[0].content.startsWith("---"), false, "frontmatter is stripped from the body");
	assert.ok(!registeredSkills[0].content.includes("{{SECRETS_SCAN}}"), "the scanner command is resolved");
	assert.ok(!registeredSkills[0].content.includes("{{SECRETS_SCAN_HISTORY}}"), "the history scanner command is resolved");
	assert.ok(registeredSkills[0].content.includes("secrets-scan.js"), "the resolved command names the scanner");
	assert.ok(registeredSkills[0].content.includes("--history"), "the resolved history command carries the flag");
});
