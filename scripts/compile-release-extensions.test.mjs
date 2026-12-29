import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { bundleTypebox } from "./bundle-typebox.mjs";
import {
	compiledExtensionResource,
	compiledExtensionResources,
	compileReleaseExtensions,
} from "./compile-release-extensions.mjs";

test("TypeBox release entries preserve exports and share the format registry", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-typebox-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	cpSync(join(import.meta.dirname, "../node_modules/typebox"), root, { recursive: true, dereference: true });
	const manifest = () => JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
	const original = manifest();
	await bundleTypebox(root);
	const packed = manifest();
	const load = (entry) => import(pathToFileURL(join(root, entry)).href);
	for (const [key, target] of Object.entries(original.exports)) {
		const entry = packed.exports[key];
		assert.equal(entry.default, entry.import);
		assert.deepEqual(Object.keys(await load(entry.import)), Object.keys(await load(target.import)));
	}
	const api = (key) => load(packed.exports[key].import);
	const { Type } = await api(".");
	assert.equal(Type.String, (await api("./type")).String);
	const { Format } = await api("./format");
	const { Compile } = await api("./compile");
	const { Check } = await api("./value");
	Format.Set("fixture", (value) => value === "ok");
	const schema = Type.String({ format: "fixture" });
	const validator = Compile(schema);
	for (const value of ["ok", "invalid"]) {
		assert.equal(Check(schema, value), value === "ok");
		assert.equal(validator.Check(value), value === "ok");
	}
});

function fixturePackage(cli, name, packageJson, files) {
	const root = join(cli, "node_modules", ...name.split("/"));
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(join(root, path, ".."), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	writeFileSync(join(root, "package.json"), `${JSON.stringify({ name, version: "1.0.0", ...packageJson }, null, 2)}\n`);
	return root;
}

test("the workflow adapter refuses an unpinned multiloop entry before bundling", async (t) => {
	const cli = mkdtempSync(join(tmpdir(), "jouzu-workflow-build-"));
	t.after(() => rmSync(cli, { recursive: true, force: true }));
	fixturePackage(cli, "pi-multiloop", {}, { "index.ts": "export default function () {}\n" });
	const manifest = { packages: [{ name: "pi-multiloop", extensions: ["index.ts"] }] };
	await assert.rejects(compileReleaseExtensions(cli, { manifest, build: assert.fail }), /pinned transform/);
});

test("only TypeScript entrypoints of package records get a compiled sibling", () => {
	assert.equal(compiledExtensionResource("src/index.ts"), "src/index.jouzu.mts");
	assert.equal(compiledExtensionResource("dist/extension.js"), undefined);
	assert.equal(compiledExtensionResource("types/index.d.ts"), undefined);
	assert.deepEqual(compiledExtensionResources({ name: "a", extensions: ["index.ts", "dist/b.js", "src/c.ts"] }), [
		["index.ts", "index.jouzu.mts"],
		["src/c.ts", "src/c.jouzu.mts"],
	]);
	assert.deepEqual(compiledExtensionResources({ name: "a", adapter: "jouzu-lazy-camoufox", extensions: ["a.ts"] }), []);
	assert.throws(() => compiledExtensionResources({ name: "a", extensions: ["../escape.ts"] }), /unsafe/u);
	assert.throws(() => compiledExtensionResources({ name: "a", extensions: ["/abs/index.ts"] }), /unsafe/u);
});

test("the build bundles local modules, keeps package imports for Pi's loader, and packs the bundle", async () => {
	const cli = mkdtempSync(join(tmpdir(), "jouzu-compile-extensions-"));
	try {
		const listed = fixturePackage(
			cli,
			"@fixture/listed",
			{ files: ["index.ts", "src/**/*.ts", "!**/*.d.ts"] },
			{
				"index.ts": [
					'import { Type } from "@sinclair/typebox";',
					'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
					'import { label } from "./src/label.js";',
					"export default function (pi: ExtensionAPI): void {",
					"\tpi.registerCommand(label, { description: String(Type) });",
					"}",
				].join("\n"),
				"src/label.ts": 'export const label: string = "fixture-command";\n',
			},
		);
		const unlisted = fixturePackage(cli, "unlisted", {}, { "src/index.ts": "export default function () {}\n" });
		const manifest = {
			packages: [
				{ name: "@fixture/listed", extensions: ["index.ts"] },
				{ name: "unlisted", extensions: ["src/index.ts", "dist/other.js"] },
				{ name: "jouzu-adapter", adapter: "jouzu-lazy-camoufox", extensions: ["dist/adapter.js"] },
			],
		};
		const written = await compileReleaseExtensions(cli, { manifest });
		assert.deepEqual(written, [join(listed, "index.jouzu.mts"), join(unlisted, "src/index.jouzu.mts")]);

		const bundle = readFileSync(join(listed, "index.jouzu.mts"), "utf8");
		assert.match(bundle, /^\/\/ Generated by the Jouzu build from index\.ts\. Do not edit\./u);
		assert.match(bundle, /"fixture-command"/u);
		assert.match(bundle, /from "@sinclair\/typebox"/u);
		assert.doesNotMatch(bundle, /\.\/src\/label/u);
		assert.deepEqual(JSON.parse(readFileSync(join(listed, "package.json"), "utf8")).files, [
			"index.ts",
			"src/**/*.ts",
			"!**/*.d.ts",
			"index.jouzu.mts",
		]);
		assert.equal(JSON.parse(readFileSync(join(unlisted, "package.json"), "utf8")).files, undefined);

		await compileReleaseExtensions(cli, { manifest });
		assert.equal(
			JSON.parse(readFileSync(join(listed, "package.json"), "utf8")).files.filter((path) => path === "index.jouzu.mts")
				.length,
			1,
		);

		rmSync(join(unlisted, "src/index.ts"));
		await assert.rejects(compileReleaseExtensions(cli, { manifest }), /entry is missing: unlisted\/src\/index\.ts/u);
	} finally {
		rmSync(cli, { recursive: true, force: true });
	}
});
