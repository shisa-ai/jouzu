import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

// Only the fresh nested release install is private to Jouzu. Leave Pi's SDK, extension
// aliases and patched modules at their original URLs so they share one module graph.
export async function bundlePiDependencies(cli) {
	const scope = join(cli, "node_modules/@earendil-works");
	async function bundle(owner, name, version, entries, files) {
		const root = join(scope, owner, "node_modules", name);
		const path = join(root, "package.json");
		const pkg = JSON.parse(readFileSync(path, "utf8"));
		if (pkg.name !== name || pkg.version !== version || pkg.main !== entries[0])
			throw new Error(`Review ${name} bundle inputs after updates`);
		const esm = pkg.type === "module";
		await build({
			absWorkingDir: root,
			entryPoints: entries,
			outbase: ".",
			outdir: ".",
			allowOverwrite: true,
			bundle: true,
			packages: "external",
			platform: "node",
			target: "node22",
			format: esm ? "esm" : "cjs",
			splitting: esm,
			keepNames: true,
		});
		if (files) {
			pkg.files = files;
			writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
		}
	}
	const agent = "pi-coding-agent";
	await bundle(agent, "semver", "7.8.6", ["index.js"], ["index.js", "bin", "preload.js", "range.bnf"]);
	await bundle(agent, "undici", "8.14.0", ["index.js"], ["index.js", "lib/**/LICENSE*"]);
	// YAML's separate utility and CLI entrypoints still need their internal modules.
	await bundle(agent, "yaml", "2.9.0", ["./dist/index.js"]);
	for (const owner of [agent, "pi-agent-core", "pi-ai", "pi-mcp"]) {
		await bundle(
			owner,
			"@earendil-works/pi-schema",
			"1.10.0",
			["./dist/index.js", "./dist/formats/index.js"],
			["dist/index.js", "dist/formats/index.js", "chunk-*.js", "THIRD_PARTY_NOTICES", "CHANGELOG.md"],
		);
	}
}
