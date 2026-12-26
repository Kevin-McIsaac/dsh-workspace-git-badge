/**
 * Pending-change secret scanner.
 *
 * It reads the staged index and the working tree for changed tracked files,
 * plus untracked files that Git does not ignore. The result carries only file
 * paths and rule names. It never carries the matched value.
 */
import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

const MAX_SCAN_BYTES = 1024 * 1024;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const GIT_TIMEOUT_MS = 3000;
const TEMPLATE_SUFFIX = /\.(?:example|sample|template|dist)$/u;

const CONTENT_RULES = [
	{ rule: "private-key", pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----/u },
	{ rule: "github-token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,})\b/u },
	{ rule: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/u },
	{ rule: "stripe-secret-key", pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/u },
	{ rule: "slack-token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/u },
	{ rule: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/u },
	{ rule: "npm-token", pattern: /\bnpm_[A-Za-z0-9]{36}\b/u },
	{ rule: "npm-auth-token", pattern: /^\s*\/\/[^\s]+:_authToken\s*=\s*\S+/mu }
];

function runGit(root, args, encoding = "utf8") {
	return new Promise((resolve, reject) => {
		execFile(
			"git",
			["--no-optional-locks", "-C", root, ...args],
			{
				encoding,
				env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
				maxBuffer: GIT_MAX_BUFFER,
				timeout: GIT_TIMEOUT_MS
			},
			(error, stdout) => {
				if (error === null) resolve(stdout);
				else reject(error);
			}
		);
	});
}

async function gitPaths(root, args) {
	const stdout = await runGit(root, args, "buffer");
	return stdout.toString("utf8").split("\0").filter((path) => path !== "");
}

function textOf(buffer) {
	if (buffer.length > MAX_SCAN_BYTES) return null;
	if (buffer.includes(0)) return null;
	return buffer.toString("utf8");
}

async function readIndex(root, path) {
	try {
		return textOf(await runGit(root, ["show", ":" + path], "buffer"));
	} catch {
		return null;
	}
}

async function readWorking(root, path) {
	let stats;
	try {
		stats = await lstat(join(root, path));
	} catch {
		return { exists: false, content: null };
	}
	if (!stats.isFile()) return { exists: false, content: null };
	if (stats.size > MAX_SCAN_BYTES) return { exists: true, content: null };
	try {
		return { exists: true, content: textOf(await readFile(join(root, path))) };
	} catch {
		return { exists: true, content: null };
	}
}

function isTemplatePath(path) {
	return TEMPLATE_SUFFIX.test(basename(path).toLowerCase());
}

function sensitiveNameRule(path) {
	const name = basename(path).toLowerCase();
	if (name === ".env" || name.startsWith(".env.")) return "env-file";
	if (name === "id_rsa" || name === "id_ed25519" || name === "id_ecdsa" || name === "id_dsa") return "key-file";
	if (/\.(?:pem|key|p12|pfx)$/u.test(name)) return "key-file";
	if (name === "credentials.json" || /^service[-_]?account.*\.json$/u.test(name)) return "credentials-file";
	if (name === ".netrc") return "credentials-file";
	return null;
}

function scanContent(text, path, add) {
	if (text === null) return;
	for (const { rule, pattern } of CONTENT_RULES) {
		if (pattern.test(text)) add(path, rule);
	}
}

export async function scanSecrets(root = process.cwd()) {
	const top = (await runGit(root, ["rev-parse", "--show-toplevel"])).trim();
	const [staged, unstaged, untracked] = await Promise.all([
		gitPaths(top, ["diff", "--name-only", "-z", "--cached", "--diff-filter=d"]),
		gitPaths(top, ["diff", "--name-only", "-z", "--diff-filter=d"]),
		gitPaths(top, ["ls-files", "--others", "--exclude-standard", "-z"])
	]);
	const stagedSet = new Set(staged);
	const all = new Set([...staged, ...unstaged, ...untracked]);
	const findings = new Map();
	const add = (path, rule) => {
		const key = path + "|" + rule;
		if (!findings.has(key)) findings.set(key, { path, rule });
	};
	for (const path of all) {
		if (isTemplatePath(path)) continue;
		const inIndex = stagedSet.has(path);
		const indexContent = inIndex ? await readIndex(top, path) : null;
		const working = await readWorking(top, path);
		if (!inIndex && !working.exists) continue;
		const nameRule = sensitiveNameRule(path);
		if (nameRule !== null) add(path, nameRule);
		if (indexContent !== null) scanContent(indexContent, path, add);
		if (working.content !== null) scanContent(working.content, path, add);
	}
	const list = [...findings.values()].sort((a, b) => (a.path === b.path ? a.rule.localeCompare(b.rule) : a.path.localeCompare(b.path)));
	return { findings: list, total: list.length };
}
