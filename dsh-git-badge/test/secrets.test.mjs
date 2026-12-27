/**
 * Pending-change secret scanner plus its status and action integration.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gitStatus, nextActions } from "../lib/index.js";
import { scanHistorySecrets, scanSecrets } from "../lib/secrets.js";
import { makeRepo } from "../test-support/repo.mjs";

const NL = String.fromCharCode(10);
const SCAN_SCRIPT = fileURLToPath(new URL("../lib/secrets-scan.js", import.meta.url));
const ghToken = () => "ghp_" + "a".repeat(36);
const awsKey = () => "AKIA" + "ABCDEFGHIJKLMNOP";
const privateKeyHeader = () => ["-----BEGIN", "RSA", "PRIVATE KEY-----"].join(" ");
const pairs = (result) => result.findings.map((finding) => finding.path + ":" + finding.rule);

test("the scanner finds high-confidence content and file names", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("base");
	const gh = ghToken();
	const aws = awsKey();
	await repo.write(".env", "TOKEN=" + gh + NL + "AWS=" + aws + NL);
	await repo.write(".env.example", "TOKEN=" + gh + NL);
	await repo.write("key.pem", privateKeyHeader() + NL);
	await repo.write("src/config.js", "const token = " + JSON.stringify(gh) + ";" + NL);
	const result = await scanSecrets(repo.root);
	const found = pairs(result);
	assert.ok(found.includes(".env:env-file"));
	assert.ok(found.includes(".env:github-token"));
	assert.ok(found.includes(".env:aws-access-key"));
	assert.ok(found.includes("key.pem:key-file"));
	assert.ok(found.includes("key.pem:private-key"));
	assert.ok(found.includes("src/config.js:github-token"));
	assert.equal(found.some((entry) => entry.startsWith(".env.example:")), false, "template files are skipped");
	assert.equal(result.total, result.findings.length);
	assert.equal(JSON.stringify(result).includes(gh), false, "secret values are not returned");
	assert.equal(JSON.stringify(result).includes(aws), false);
});

test("the scanner detects every content rule and credential file name", async (t) => {
	const repo = await makeRepo(t);
	await repo.write("private-key.txt", privateKeyHeader() + NL);
	await repo.write("github.txt", ghToken() + NL);
	await repo.write("aws.txt", awsKey() + NL);
	await repo.write("stripe.txt", "sk_live_" + "a".repeat(24) + NL);
	await repo.write("slack.txt", "xoxb-" + "a".repeat(12) + NL);
	await repo.write("google.txt", "AIza" + "a".repeat(35) + NL);
	await repo.write("npm.txt", "npm_" + "a".repeat(36) + NL);
	await repo.write("npmrc.txt", "//registry.example.com/:_authToken=" + "abc123" + NL);
	await repo.write(".netrc", "machine example.com" + NL);
	await repo.write("service-account.json", "{}" + NL);
	const found = pairs(await scanSecrets(repo.root));
	const expected = [
		"private-key.txt:private-key",
		"github.txt:github-token",
		"aws.txt:aws-access-key",
		"stripe.txt:stripe-secret-key",
		"slack.txt:slack-token",
		"google.txt:google-api-key",
		"npm.txt:npm-token",
		"npmrc.txt:npm-auth-token",
		".netrc:credentials-file",
		"service-account.json:credentials-file"
	];
	for (const entry of expected) assert.ok(found.includes(entry), "the scanner reports " + entry);
});

test("the scanner checks pending changes only and honors .gitignore", async (t) => {
	const repo = await makeRepo(t);
	const gh = ghToken();
	await repo.commit("history", { "old.txt": gh + NL });
	assert.deepEqual((await scanSecrets(repo.root)).findings, []);
	await repo.write(".env", gh + NL);
	assert.ok((await scanSecrets(repo.root)).findings.some((finding) => finding.path === ".env"));
	await repo.write(".gitignore", ".env" + NL);
	assert.deepEqual((await scanSecrets(repo.root)).findings, []);
});

test("the scanner reads the staged index and the working tree", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("base", { "tracked.txt": "clean" + NL });
	const gh = ghToken();
	await repo.write("staged.txt", gh + NL);
	await repo.git(["add", "staged.txt"]);
	await repo.write("staged.txt", "clean now" + NL);
	await repo.write("tracked.txt", gh + NL);
	const found = pairs(await scanSecrets(repo.root));
	assert.ok(found.includes("staged.txt:github-token"), "the staged index is scanned");
	assert.ok(found.includes("tracked.txt:github-token"), "the working tree is scanned");
});

test("the scanner skips templates, binary files, and large files", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("base");
	const gh = ghToken();
	await repo.write(".env.example", gh + NL);
	await repo.write("blob.dat", Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(gh + NL)]));
	await repo.write("large.txt", "x".repeat(1024 * 1024 + 16) + gh + NL);
	assert.deepEqual((await scanSecrets(repo.root)).findings, []);
});

test("gitStatus attaches secret findings and suppresses commit", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("base");
	const gh = ghToken();
	await repo.write(".env", gh + NL);
	const info = await gitStatus(repo.root, true, true);
	assert.ok(Array.isArray(info.secrets));
	assert.ok(info.secrets.some((finding) => finding.path === ".env" && finding.rule === "env-file"));
	assert.equal(info.secretTotal, 2);
	assert.equal(info.next?.args, "secrets");
	assert.equal(info.rowToken, "secret");
	assert.equal(info.rowSeverity, "error");
	assert.equal(info.actions.some((action) => action.args === "secrets"), true);
	assert.equal(info.actions.some((action) => action.args === "commit"), false);
	await repo.write(".gitignore", ".env" + NL);
	const later = await gitStatus(repo.root, true, true);
	assert.equal(later.secrets, void 0);
	assert.equal(later.actions.some((action) => action.args === "commit"), true);
});

test("the secret precondition outranks actions and suppresses commit", () => {
	const info = {
		git: true,
		branch: "feat/x",
		upstream: "origin/feat/x",
		ahead: 0,
		behind: 0,
		stagedFiles: 1,
		unstagedFiles: 0,
		untrackedFiles: 0,
		secrets: [{ path: ".env", rule: "env-file" }],
		secretTotal: 1
	};
	const verdict = nextActions(info);
	assert.equal(verdict.next?.args, "secrets");
	assert.equal(verdict.rowToken, "secret");
	assert.equal(verdict.rowSeverity, "error");
	assert.equal(verdict.rowWhyKey, "action.why.secrets.one");
	assert.deepEqual(verdict.actions.map((action) => action.args), ["secrets"]);
	const blocked = nextActions({ ...info, setup: { issues: [{ code: "not-repository", blocking: true }] } });
	assert.equal(blocked.actions[0].args, "setup");
	assert.equal(blocked.rowToken, "setup");
	assert.equal(blocked.actions.some((action) => action.args === "commit"), false);
});

test("the skill script reports findings and exits 1 without the value", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("base");
	const gh = ghToken();
	await repo.write(".env", gh + NL);
	const run = spawnSync(process.execPath, [SCAN_SCRIPT], { cwd: repo.root, encoding: "utf8" });
	assert.equal(run.status, 1);
	assert.equal(run.stdout.includes(".env — env-file"), true);
	assert.equal(run.stdout.includes(".env — github-token"), true);
	assert.equal(run.stdout.includes(gh), false, "the script never prints the value");
});

test("the history scanner finds secrets in old commits, even after the file is deleted", async (t) => {
	const repo = await makeRepo(t);
	const gh = ghToken();
	await repo.commit("base");
	await repo.write("old.txt", gh + NL);
	await repo.commit("leak");
	await repo.unlink("old.txt");
	await repo.commit("remove the file", {});
	assert.deepEqual((await scanSecrets(repo.root)).findings, [], "pending changes are clean");
	const result = await scanHistorySecrets(repo.root);
	assert.ok(pairs(result).includes("old.txt:github-token"), "the old blob is still found");
	assert.equal(JSON.stringify(result).includes(gh), false, "secret values are not returned");
	assert.equal(result.total, result.findings.length);
});

test("the history scanner checks every ref and sensitive historical file names", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("base");
	await repo.git(["checkout", "-b", "other"]);
	await repo.write("branch-secret.txt", ghToken() + NL);
	await repo.commit("branch leak");
	await repo.git(["checkout", "main"]);
	await repo.write(".env", "SAFE_VALUE=1" + NL);
	await repo.commit("env file");
	await repo.unlink(".env");
	await repo.commit("remove env", {});
	const found = pairs(await scanHistorySecrets(repo.root));
	assert.ok(found.includes("branch-secret.txt:github-token"), "a non-checked-out branch is scanned");
	assert.ok(found.includes(".env:env-file"), "a sensitive name in history is reported");
});

test("the history scanner skips templates and binary history", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("base");
	const gh = ghToken();
	await repo.write(".env.example", gh + NL);
	await repo.write("blob.dat", Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(gh + NL)]));
	await repo.commit("template and binary");
	assert.deepEqual((await scanHistorySecrets(repo.root)).findings, []);
});

test("the history scanner reports a sensitive name even for a large blob", async (t) => {
	const repo = await makeRepo(t);
	await repo.commit("base");
	await repo.write(".env", "x".repeat(1024 * 1024 + 16));
	await repo.commit("large env file");
	assert.ok(pairs(await scanHistorySecrets(repo.root)).includes(".env:env-file"));
});

test("the history scanner answers clean for a repository with no commits", async (t) => {
	const repo = await makeRepo(t);
	const result = await scanHistorySecrets(repo.root);
	assert.deepEqual(result.findings, []);
	assert.equal(result.total, 0);
});

test("the scanner script's --history mode reports history findings without the value", async (t) => {
	const repo = await makeRepo(t);
	const gh = ghToken();
	await repo.commit("base");
	await repo.write("old.txt", gh + NL);
	await repo.commit("leak");
	await repo.unlink("old.txt");
	await repo.commit("remove", {});
	const run = spawnSync(process.execPath, [SCAN_SCRIPT, "--history"], { cwd: repo.root, encoding: "utf8" });
	assert.equal(run.status, 1);
	assert.match(run.stdout, /Possible secrets in commit history/);
	assert.ok(run.stdout.includes("old.txt — github-token"));
	assert.equal(run.stdout.includes(gh), false, "the script never prints the value");
});
