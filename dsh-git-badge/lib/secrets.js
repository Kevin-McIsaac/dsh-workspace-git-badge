/**
 * Secret scanner for pending changes and committed history.
 *
 * `scanSecrets` reads the staged index and the working tree for changed tracked
 * files, plus untracked files that Git does not ignore. `scanHistorySecrets`
 * reads every blob reachable from the repository's refs. Both results carry
 * only file paths and rule names. Neither result carries the matched value.
 */
import { execFile, spawn } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

const MAX_SCAN_BYTES = 1024 * 1024;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const GIT_TIMEOUT_MS = 3000;
const HISTORY_GIT_TIMEOUT_MS = 15000;
const HISTORY_GIT_MAX_BUFFER = 64 * 1024 * 1024;
const MAX_HISTORY_BLOBS = 5000;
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

function runGit(root, args, encoding = "utf8", options = {}) {
	const timeout = options.timeout ?? GIT_TIMEOUT_MS;
	const maxBuffer = options.maxBuffer ?? GIT_MAX_BUFFER;
	return new Promise((resolve, reject) => {
		execFile(
			"git",
			["--no-optional-locks", "-C", root, ...args],
			{
				encoding,
				env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
				maxBuffer,
				timeout
			},
			(error, stdout) => {
				if (error === null) resolve(stdout);
				else reject(error);
			}
		);
	});
}

/** Run git with a stdin body and capture the stdout bytes. */
function runGitInput(root, args, input, options = {}) {
	const timeout = options.timeout ?? GIT_TIMEOUT_MS;
	const maxBuffer = options.maxBuffer ?? GIT_MAX_BUFFER;
	return new Promise((resolve, reject) => {
		const child = spawn("git", ["--no-optional-locks", "-C", root, ...args], {
			env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
			stdio: ["pipe", "pipe", "pipe"]
		});
		const chunks = [];
		let size = 0;
		let stderr = "";
		let settled = false;
		const finish = (error, value) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (error !== null) {
				child.kill("SIGKILL");
				reject(error);
				return;
			}
			resolve(value);
		};
		const timer = setTimeout(() => finish(new Error("git " + args[0] + " timed out")), timeout);
		child.stdout.on("data", (chunk) => {
			size += chunk.length;
			if (size > maxBuffer) {
				finish(new Error("git " + args[0] + " output is too large"));
				return;
			}
			chunks.push(chunk);
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString("utf8");
			if (stderr.length > 4096) stderr = stderr.slice(-4096);
		});
		child.on("error", (error) => finish(error));
		child.on("close", (code) => {
			if (code !== 0) finish(new Error(stderr.trim() === "" ? "git " + args[0] + " failed" : stderr.trim()));
			else finish(null, Buffer.concat(chunks));
		});
		child.stdin.on("error", () => {});
		child.stdin.end(input);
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
	return resultOf(findings);
}

function resultOf(findings) {
	const list = [...findings.values()].sort((a, b) => (a.path === b.path ? a.rule.localeCompare(b.rule) : a.path.localeCompare(b.path)));
	return { findings: list, total: list.length };
}

/**
 * Scan every blob that the repository's refs can reach. Names are checked on the
 * blob's paths, and content is checked once per unique blob. The result carries
 * only paths and rule names. A history too large to scan fails instead of
 * returning a partial "clean" answer.
 */
export async function scanHistorySecrets(root = process.cwd()) {
	const top = (await runGit(root, ["rev-parse", "--show-toplevel"])).trim();
	const historyOptions = { timeout: HISTORY_GIT_TIMEOUT_MS, maxBuffer: HISTORY_GIT_MAX_BUFFER };
	const listing = await runGit(top, ["rev-list", "--objects", "--all"], "utf8", historyOptions);
	const pathsByOid = new Map();
	for (const line of listing.split("\n")) {
		if (line === "") continue;
		const separator = line.indexOf(" ");
		if (separator === -1) continue;
		const oid = line.slice(0, separator);
		const path = line.slice(separator + 1);
		if (oid === "" || path === "") continue;
		let paths = pathsByOid.get(oid);
		if (paths === void 0) {
			paths = new Set();
			pathsByOid.set(oid, paths);
		}
		paths.add(path);
	}
	if (pathsByOid.size === 0) return { findings: [], total: 0 };
	const checked = await runGitInput(top, ["cat-file", "--batch-check"], [...pathsByOid.keys()].join("\n") + "\n", historyOptions);
	const namedBlobOids = [];
	const contentBlobOids = [];
	for (const line of checked.toString("utf8").split("\n")) {
		if (line === "") continue;
		const [oid, type, sizeText] = line.split(" ");
		if (type !== "blob") continue;
		namedBlobOids.push(oid);
		const size = Number.parseInt(sizeText, 10);
		if (Number.isFinite(size) && size <= MAX_SCAN_BYTES) contentBlobOids.push(oid);
	}
	if (namedBlobOids.length > MAX_HISTORY_BLOBS) throw new Error("history is too large to scan safely");
	const findings = new Map();
	const add = (path, rule) => {
		const key = path + "|" + rule;
		if (!findings.has(key)) findings.set(key, { path, rule });
	};
	for (const oid of namedBlobOids) {
		for (const path of pathsByOid.get(oid) ?? []) {
			if (isTemplatePath(path)) continue;
			const nameRule = sensitiveNameRule(path);
			if (nameRule !== null) add(path, nameRule);
		}
	}
	if (contentBlobOids.length === 0) return resultOf(findings);
	const batch = await runGitInput(top, ["cat-file", "--batch"], contentBlobOids.join("\n") + "\n", historyOptions);
	let offset = 0;
	while (offset < batch.length) {
		const newline = batch.indexOf(10, offset);
		if (newline === -1) break;
		const [oid, type, sizeText] = batch.subarray(offset, newline).toString("utf8").split(" ");
		const size = Number.parseInt(sizeText, 10);
		if (!Number.isFinite(size)) break;
		const start = newline + 1;
		const end = start + size;
		if (end > batch.length) break;
		const content = batch.subarray(start, end);
		offset = end + 1;
		if (type !== "blob") continue;
		const text = textOf(content);
		if (text === null) continue;
		for (const path of pathsByOid.get(oid) ?? []) {
			if (isTemplatePath(path)) continue;
			scanContent(text, path, add);
		}
	}
	return resultOf(findings);
}
