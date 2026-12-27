#!/usr/bin/env node
import { scanHistorySecrets, scanSecrets } from "./secrets.js";

try {
	const history = process.argv.includes("--history");
	const { findings, total } = history
		? await scanHistorySecrets(process.cwd())
		: await scanSecrets(process.cwd());
	const scope = history ? "commit history" : "pending changes";
	if (findings.length === 0) {
		console.log("No possible secrets in " + scope + ".");
	} else {
		console.log("Possible secrets in " + scope + " (" + total + "):");
		for (const finding of findings) console.log("- " + finding.path + " — " + finding.rule);
		process.exitCode = 1;
	}
} catch (error) {
	console.error("Secret scan failed: " + (error?.message ?? String(error)));
	process.exitCode = 2;
}
