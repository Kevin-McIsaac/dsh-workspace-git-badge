#!/usr/bin/env node
import { scanSecrets } from "./secrets.js";

try {
	const { findings, total } = await scanSecrets(process.cwd());
	if (findings.length === 0) {
		console.log("No possible secrets in pending changes.");
	} else {
		console.log("Possible secrets in pending changes (" + total + "):");
		for (const finding of findings) console.log("- " + finding.path + " — " + finding.rule);
		process.exitCode = 1;
	}
} catch (error) {
	console.error("Secret scan failed: " + (error?.message ?? String(error)));
	process.exitCode = 2;
}
