import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { packedTarballEntry } from "./pack-output.mjs";

export function smokeRunner(timeout) {
	return (command, args, options = {}) => {
		const result = spawnSync(command, args, {
			cwd: resolve(import.meta.dirname, ".."),
			encoding: "utf8",
			timeout,
			maxBuffer: 16 * 1024 * 1024,
			...options,
		});
		if (result.error) throw result.error;
		assert.equal(result.signal, null, `${command} terminated by ${result.signal}`);
		assert.equal(result.status, 0, `${command} exited ${result.status}: ${result.stderr || result.stdout}`);
		return result;
	};
}

export function scrubbedHarnessEnv() {
	const env = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key === "AI_AGENT" || /^JOUZU_/u.test(key) || /^PI_CODING_AGENT(?:_|$)/u.test(key)) continue;
		env[key] = value;
	}
	return env;
}

export function installSmokeCli(temp, run, tarball = process.env.JOUZU_PACKED_TARBALL) {
	if (!tarball) {
		run("npm", ["run", "build"]);
		const packed = packedTarballEntry(
			run("npm", ["pack", "--workspace", "jouzu", "--ignore-scripts", "--json", "--pack-destination", temp]).stdout,
		);
		tarball = resolve(temp, packed.filename);
	}
	const artifact = resolve(tarball);
	const artifactIntegrity = `sha512-${createHash("sha512").update(readFileSync(artifact)).digest("base64")}`;
	const consumer = resolve(temp, "consumer");
	run("npm", ["install", "--prefix", consumer, "--ignore-scripts", "--no-audit", "--no-fund", artifact]);
	return { cli: resolve(consumer, "node_modules", "jouzu", "dist", "cli.js"), artifactIntegrity };
}
