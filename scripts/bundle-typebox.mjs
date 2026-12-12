import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

// Run only on a fresh, private release install, never on source-only workspace junctions.
// All public entrypoints must share one graph: e.g. Format.Set affects Value.Check and Compile.
export async function bundleTypebox(root) {
	const path = join(root, "package.json");
	const pkg = JSON.parse(readFileSync(path, "utf8"));
	if (pkg.name !== "typebox" || pkg.version !== "1.3.27") throw new Error("Review TypeBox bundle inputs after updates");
	const entryPoints = [];
	for (const [key, target] of Object.entries(pkg.exports)) {
		const entry = key === "." ? "index.mjs" : `${key.slice(2)}/index.mjs`;
		if (!/^\.(?:\/[a-z]+)?$/.test(key) || target.import !== `./build/${entry}` || target.default !== target.import) {
			throw new Error(`Unexpected TypeBox export: ${key}`);
		}
		entryPoints.push(target.import);
		const runtime = `./jouzu/${entry}`;
		pkg.exports[key] = { types: target.import.replace(/\.mjs$/, ".d.mts"), import: runtime, default: runtime };
	}
	await build({
		absWorkingDir: root,
		entryPoints,
		outbase: "build",
		outdir: "jouzu",
		outExtension: { ".js": ".mjs" },
		bundle: true,
		splitting: true,
		platform: "node",
		format: "esm",
		target: "node22",
		keepNames: true,
	});
	pkg.module = pkg.exports["."].import;
	pkg.files = ["jouzu", "license", "readme.md"];
	writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
}
