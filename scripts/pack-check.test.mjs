import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertInstalledCatalogLock, computeCatalogDigests } from "./catalog-lock.mjs";
import {
	configureReleasePacklists,
	isPrunedDependencyMetadata,
	releaseDependencyFiles,
} from "./configure-release-packlists.mjs";
import {
	assertDefaultPackagesAbsent,
	assertExternalWebTransport,
	assertForbiddenPublicContent,
	assertLicenseFilesPresent,
	assertLocaleCatalogsConsistent,
	assertLocaleFilesPresent,
	assertNoPrunedDependencyMetadata,
	assertPiNativeHelpersPresent,
	assertProfileFilesPresent,
	assertTerminalClipboardBundlePresent,
	deriveRequiredLicenseFiles,
	deriveRequiredLocaleFiles,
	deriveRequiredProfileFiles,
	forbiddenPublicContent,
	publicContentForScan,
} from "./pack-check.mjs";

test("pack validation requires both the clipboard importer and helper", () => {
	const files = ["clipboard.js", "clipboard-tmux.js"].map((file) => ({
		path: `node_modules/@earendil-works/pi-coding-agent/dist/utils/${file}`,
	}));
	assert.doesNotThrow(() => assertTerminalClipboardBundlePresent(files));
	for (const file of files) assert.throws(() => assertTerminalClipboardBundlePresent([file]), /tarball is missing/);
});

function makeFixtureProfiles() {
	const dir = mkdtempSync(join(tmpdir(), "pack-check-"));
	const core = join(dir, "core");
	mkdirSync(join(core, "assets"), { recursive: true });
	writeFileSync(
		join(core, "manifest.json"),
		JSON.stringify({
			schemaVersion: 1,
			id: "core",
			version: 1,
			assets: [{ source: "assets/present.md", target: "skills/present/SKILL.md", sha256: "a" }],
		}),
	);
	return dir;
}

test("deriveRequiredProfileFiles lists the manifest and each declared asset", () => {
	const dir = makeFixtureProfiles();
	try {
		const required = deriveRequiredProfileFiles(dir);
		assert.ok(required.includes("dist/profiles/core/manifest.json"));
		assert.ok(required.includes("dist/profiles/core/assets/present.md"));
		assert.ok(!required.some((path) => path.includes("..")));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a manifest asset omitted from the tarball fails the presence check", () => {
	const dir = makeFixtureProfiles();
	try {
		const required = deriveRequiredProfileFiles(dir);
		// The packed listing ships the manifest but drops the declared asset.
		const packed = [{ path: "dist/profiles/core/manifest.json" }];
		assert.throws(() => assertProfileFilesPresent(packed, required), /core\/assets\/present\.md/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("all declared assets present in the tarball passes the presence check", () => {
	const dir = makeFixtureProfiles();
	try {
		const required = deriveRequiredProfileFiles(dir);
		const packed = required.map((path) => ({ path }));
		assert.doesNotThrow(() => assertProfileFilesPresent(packed, required));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

function makeFixtureCatalogs() {
	const dir = mkdtempSync(join(tmpdir(), "pack-check-locales-"));
	const locales = join(dir, "dist", "locales");
	for (const locale of ["en", "ja"]) {
		mkdirSync(join(locales, locale), { recursive: true });
		writeFileSync(join(locales, locale, "cli.ftl"), `${locale}-greeting = hello\n`);
		writeFileSync(join(locales, locale, "localization-settings.ftl"), `${locale}-settings = settings\n`);
	}
	writeFileSync(join(locales, "catalog-status.json"), '{"version":"1","locales":{}}\n');
	const { locales: digests, extra } = computeCatalogDigests(locales);
	writeFileSync(
		join(locales, "catalog.lock.json"),
		`${JSON.stringify({ version: "1", locales: digests, extra }, null, 2)}\n`,
	);
	writeFileSync(join(dir, "dist", "locale-catalog.js"), 'export const CATALOG_VERSION = "1";\n');
	return { dir, locales, loader: join(dir, "dist", "locale-catalog.js") };
}

test("deriveRequiredLocaleFiles lists the lock, the status file, and every catalog file", () => {
	const fixture = makeFixtureCatalogs();
	try {
		const required = deriveRequiredLocaleFiles(fixture.locales);
		for (const path of [
			"dist/locales/catalog.lock.json",
			"dist/locales/catalog-status.json",
			"dist/locale-catalog.js",
			"dist/locales/en/cli.ftl",
			"dist/locales/en/localization-settings.ftl",
			"dist/locales/ja/cli.ftl",
			"dist/locales/ja/localization-settings.ftl",
		]) {
			assert.ok(required.includes(path), `expected ${path} in ${required.join(", ")}`);
		}
	} finally {
		rmSync(fixture.dir, { recursive: true, force: true });
	}
});

test("a catalog dropped from the tarball fails the presence check", () => {
	const fixture = makeFixtureCatalogs();
	try {
		const required = deriveRequiredLocaleFiles(fixture.locales);
		const packed = required.filter((path) => path !== "dist/locales/ja/cli.ftl").map((path) => ({ path }));
		assert.throws(() => assertLocaleFilesPresent(packed, required), /dist\/locales\/ja\/cli\.ftl/);
	} finally {
		rmSync(fixture.dir, { recursive: true, force: true });
	}
});

test("a catalog whose bytes no longer match the lock fails the consistency check", () => {
	const fixture = makeFixtureCatalogs();
	try {
		assert.doesNotThrow(() => assertLocaleCatalogsConsistent(fixture.locales, fixture.loader));
		writeFileSync(join(fixture.locales, "ja", "cli.ftl"), "ja-greeting = こんにちは\n");
		assert.throws(
			() => assertLocaleCatalogsConsistent(fixture.locales, fixture.loader),
			/catalog digest for ja does not match the lock/,
		);
	} finally {
		rmSync(fixture.dir, { recursive: true, force: true });
	}
});

test("a lock version that disagrees with the loader fails the consistency check", () => {
	const fixture = makeFixtureCatalogs();
	try {
		writeFileSync(fixture.loader, 'export const CATALOG_VERSION = "2";\n');
		assert.throws(
			() => assertLocaleCatalogsConsistent(fixture.locales, fixture.loader),
			/does not match CATALOG_VERSION 2/,
		);
	} finally {
		rmSync(fixture.dir, { recursive: true, force: true });
	}
});

test("the installed-package lock check fails on a version or digest mismatch", () => {
	const fixture = makeFixtureCatalogs();
	try {
		assert.doesNotThrow(() => assertInstalledCatalogLock(fixture.dir, "fixture install"));
		const lockPath = join(fixture.locales, "catalog.lock.json");
		const lock = JSON.parse(readFileSync(lockPath, "utf8"));
		writeFileSync(lockPath, `${JSON.stringify({ ...lock, version: "2" }, null, 2)}\n`);
		assert.throws(
			() => assertInstalledCatalogLock(fixture.dir, "fixture install"),
			/fixture install: catalog lock version "2" does not match CATALOG_VERSION 1/,
		);
		writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
		writeFileSync(join(fixture.locales, "ja", "cli.ftl"), "ja-greeting = こんにちは\n");
		assert.throws(
			() => assertInstalledCatalogLock(fixture.dir, "fixture install"),
			/fixture install: catalog digest for ja does not match the lock/,
		);
	} finally {
		rmSync(fixture.dir, { recursive: true, force: true });
	}
});

test("the forbidden-content scan covers shipped catalogs", () => {
	const dir = mkdtempSync(join(tmpdir(), "pack-check-scan-"));
	try {
		const locale = join(dir, "dist", "locales", "ja");
		mkdirSync(locale, { recursive: true });
		const catalog = join(locale, "cli.ftl");
		const packed = [{ path: "dist/locales/ja/cli.ftl" }];
		writeFileSync(catalog, "jouzu-greeting = こんにちは\n");
		assert.doesNotThrow(() => assertForbiddenPublicContent(packed, dir, ["jouzu-dev"]));
		writeFileSync(catalog, "jouzu-greeting = jouzu-dev\n");
		assert.throws(
			() => assertForbiddenPublicContent(packed, dir, ["jouzu-dev"]),
			/dist\/locales\/ja\/cli\.ftl contains forbidden public content/,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Pi native helpers ship for every supported platform in every bundled TUI", () => {
	const roots = [
		"node_modules/@earendil-works/pi-tui/",
		"node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui/",
	];
	const helpers = [
		"native/darwin/prebuilds/darwin-x64/darwin-platform.node",
		"native/darwin/prebuilds/darwin-arm64/darwin-platform.node",
		"native/win32/prebuilds/win32-x64/win32-platform.node",
		"native/win32/prebuilds/win32-arm64/win32-platform.node",
		"native/linux/prebuilds/linux-x64/linux-platform-x11.node",
		"native/linux/prebuilds/linux-arm64/linux-platform-x11.node",
	];
	const files = roots.flatMap((root) => ["package.json", ...helpers].map((path) => ({ path: root + path })));
	assert.doesNotThrow(() => assertPiNativeHelpersPresent(files));
	assert.throws(() => assertPiNativeHelpersPresent([]), /missing the Pi TUI package/);
	for (const root of roots) {
		for (const helper of helpers) {
			assert.throws(
				() => assertPiNativeHelpersPresent(files.filter((file) => file.path !== root + helper)),
				/missing Pi native helper/,
			);
		}
	}
});

test("first-use Camoufox packages fail the default manifest and tarball checks", () => {
	assert.doesNotThrow(() =>
		assertDefaultPackagesAbsent([], { dependencies: {} }, ["@sinclair/typebox", "camoufox-js", "ua-parser-js"]),
	);
	assert.throws(
		() => assertDefaultPackagesAbsent([], { dependencies: { "camoufox-js": "0.12.0" } }, ["camoufox-js"]),
		/default/u,
	);
	assert.throws(
		() =>
			assertDefaultPackagesAbsent([{ path: "node_modules/@sinclair/typebox/package.json" }], { dependencies: {} }, [
				"@sinclair/typebox",
			]),
		/contains excluded package @sinclair\/typebox/u,
	);
	assert.throws(
		() =>
			assertDefaultPackagesAbsent(
				[{ path: "node_modules/example/node_modules/ua-parser-js/src/main/ua-parser.js" }],
				{ dependencies: {} },
				["ua-parser-js"],
			),
		/contains excluded package ua-parser-js/u,
	);
});

test("release packlists prune only dependency maps and declarations", () => {
	assert.equal(isPrunedDependencyMetadata("node_modules/pi/dist/index.js.map"), true);
	assert.equal(isPrunedDependencyMetadata("node_modules/pi/dist/index.d.mts"), true);
	assert.equal(isPrunedDependencyMetadata("node_modules/pi/extensions/state.ts"), false);
	assert.equal(isPrunedDependencyMetadata("dist/index.d.ts"), false);
	assert.deepEqual(releaseDependencyFiles(["dist", "index.d.ts", "index.js.map"]), [
		"dist",
		"!**/*.map",
		"!**/*.d.ts",
		"!**/*.d.mts",
		"!**/*.d.cts",
	]);
	assert.throws(
		() => assertNoPrunedDependencyMetadata([{ path: "node_modules/pi/dist/index.d.ts" }]),
		/pruned dependency metadata/u,
	);
	assert.doesNotThrow(() => assertNoPrunedDependencyMetadata([{ path: "dist/index.d.ts" }]));
});

test("PDF pruning keeps Node workers and does not affect other packages", () => {
	const files = releaseDependencyFiles(["dist/"], "pdf-parse");
	assert.ok(files.includes("!dist/pdf-parse/web/**"));
	assert.ok(files.includes("!dist/pdf-parse/esm/pdf.worker.mjs"));
	assert.deepEqual(releaseDependencyFiles(files, "pdf-parse"), files);
	assert.deepEqual(releaseDependencyFiles(["dist/"], "other"), releaseDependencyFiles(["dist/"]));
});

test("release packlists apply to nested installed packages", () => {
	const root = mkdtempSync(join(tmpdir(), "release-packlist-"));
	const child = join(root, "node_modules", "child");
	try {
		mkdirSync(child, { recursive: true });
		writeFileSync(join(root, "package.json"), '{"name":"parent","version":"1.0.0","files":["dist"]}\n');
		writeFileSync(join(child, "package.json"), '{"name":"child","version":"1.0.0"}\n');
		assert.equal(configureReleasePacklists([root]), 2);
		assert.deepEqual(
			JSON.parse(readFileSync(join(root, "package.json"), "utf8")).files,
			releaseDependencyFiles(["dist"]),
		);
		assert.deepEqual(JSON.parse(readFileSync(join(child, "package.json"), "utf8")).files, releaseDependencyFiles());
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("dependency licenses remain required after metadata pruning", () => {
	const root = mkdtempSync(join(tmpdir(), "release-licenses-"));
	try {
		const dependency = join(root, "node_modules", "dependency");
		const nested = join(dependency, "node_modules", "nested");
		mkdirSync(nested, { recursive: true });
		writeFileSync(join(dependency, "LICENSE"), "license");
		writeFileSync(join(nested, "NOTICE.md"), "notice");
		const packed = [
			{ path: "node_modules/dependency/package.json" },
			{ path: "node_modules/dependency/node_modules/nested/package.json" },
		];
		const required = deriveRequiredLicenseFiles(root, packed);
		assert.deepEqual(required, [
			"node_modules/dependency/LICENSE",
			"node_modules/dependency/node_modules/nested/NOTICE.md",
		]);
		assert.throws(() => assertLicenseFilesPresent([{ path: required[0] }], required), /NOTICE\.md/u);
		assert.doesNotThrow(() =>
			assertLicenseFilesPresent(
				required.map((path) => ({ path })),
				required,
			),
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("forbiddenPublicContent derives the home path at runtime and honors runbook input", () => {
	const previous = process.env.JOUZU_PRIVATE_HOME;
	try {
		delete process.env.JOUZU_PRIVATE_HOME;
		const list = forbiddenPublicContent();
		// The running machine's home path is generated at runtime.
		assert.ok(list.includes(homedir()));

		process.env.JOUZU_PRIVATE_HOME = "/srv/private, /srv/secret ";
		const withRunbook = forbiddenPublicContent();
		assert.ok(withRunbook.includes("/srv/private"));
		assert.ok(withRunbook.includes("/srv/secret"));
	} finally {
		if (previous === undefined) delete process.env.JOUZU_PRIVATE_HOME;
		else process.env.JOUZU_PRIVATE_HOME = previous;
	}
});

test("pack-check.mjs does not embed a maintainer home path in source", () => {
	const source = readFileSync(new URL("./pack-check.mjs", import.meta.url), "utf8");
	assert.ok(!/\/home\/[^"'`]*\//.test(source));
	assert.ok(!source.includes("/home/lhl"));
});

test("the public PDF worker build comment does not exempt other home paths", () => {
	const path = "node_modules/pi-webaio/node_modules/pdf-parse/dist/worker/esm/index.js";
	const marker =
		"// dataurl:/home/runner/work/pdf-parse/pdf-parse/node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs";
	assert.equal(publicContentForScan(path, `${marker}\n`).includes("/home/runner"), false);
	assert.equal(publicContentForScan(path, `${marker}\n/home/runner/private`).includes("/home/runner"), true);
	assert.equal(publicContentForScan("dist/worker.js", marker).includes("/home/runner"), true);
	assert.equal(publicContentForScan(path, marker.replace("pdf.worker", "other.worker")).includes("/home/runner"), true);
});

test("web transport stays external at every dependency depth", () => {
	const metadata = { dependencies: { "wreq-js": "3.3.0" }, bundleDependencies: [] };
	const record = { version: "3.3.0", bundled: false };
	assert.doesNotThrow(() =>
		assertExternalWebTransport([{ path: "node_modules/pi-webaio/dist/index.js" }], metadata, record),
	);
	for (const path of [
		"node_modules/wreq-js/package.json",
		"node_modules/pi-webaio/node_modules/wreq-js/index.js",
		"node_modules/pi-webaio/node_modules/@wreq-js/binding-darwin-arm64/index.node",
	]) {
		assert.throws(() => assertExternalWebTransport([{ path }], metadata, record), /transport files/);
	}
	assert.throws(
		() => assertExternalWebTransport([], { ...metadata, bundleDependencies: ["wreq-js"] }, record),
		/exact external/,
	);
	assert.throws(
		() => assertExternalWebTransport([], { dependencies: { "wreq-js": "^3.3.0" } }, record),
		/exact external/,
	);
});

test("WebAIO pruning rejects shared static and dynamic MCP imports", async () => {
	const { assertStandaloneMcpBoundary } = await import("./webaio-package-boundary.mjs");
	const root = mkdtempSync(join(tmpdir(), "jouzu-mcp-boundary-"));
	try {
		writeFileSync(join(root, "mcp-server.ts"), 'import { Server } from "@modelcontextprotocol/sdk/server/index.js";');
		writeFileSync(join(root, "jouzu-extension.ts"), 'import { fetch } from "./webfetch.js";');
		assert.doesNotThrow(() => assertStandaloneMcpBoundary(root));
		for (const source of [
			'import { Server } from "@modelcontextprotocol/sdk/server/index.js";',
			'await import("./mcp-server.js");',
			'export * from "./mcp-server.ts";',
		]) {
			writeFileSync(join(root, "jouzu-extension.ts"), source);
			assert.throws(() => assertStandaloneMcpBoundary(root), /standalone MCP server/u);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("source install preserves dependency locks and restores files after failure", async () => {
	const { installSourceDependencies } = await import("./install-source-dependencies.mjs");
	const root = mkdtempSync(join(tmpdir(), "jouzu-source-install-"));
	const manifestPath = join(root, "packages/cli/package.json");
	const lockPath = join(root, "package-lock.json");
	const manifest = '{"bundleDependencies":["extension"],"dependencies":{"extension":"1.0.0"}}\n';
	const lock = JSON.stringify({
		packages: {
			"packages/cli": JSON.parse(manifest),
			"packages/cli/node_modules/extension": { version: "1.0.0", integrity: "locked", inBundle: true },
			"node_modules/runtime/node_modules/native": { inBundle: true },
		},
	});
	try {
		mkdirSync(join(root, "packages/cli"), { recursive: true });
		writeFileSync(manifestPath, manifest);
		writeFileSync(lockPath, lock);
		assert.throws(
			() =>
				installSourceDependencies(root, () => {
					const installedLock = JSON.parse(readFileSync(lockPath, "utf8"));
					assert.equal(JSON.parse(readFileSync(manifestPath, "utf8")).bundleDependencies, undefined);
					assert.deepEqual(installedLock.packages["packages/cli/node_modules/extension"], {
						version: "1.0.0",
						integrity: "locked",
					});
					assert.equal(installedLock.packages["node_modules/runtime/node_modules/native"].inBundle, true);
					throw new Error("injected npm failure");
				}),
			/injected npm failure/u,
		);
		assert.equal(readFileSync(manifestPath, "utf8"), manifest);
		assert.equal(readFileSync(lockPath, "utf8"), lock);
		assert.equal(
			installSourceDependencies(root, () => ({ status: 17 })),
			17,
		);
		assert.equal(readFileSync(manifestPath, "utf8"), manifest);
		assert.equal(readFileSync(lockPath, "utf8"), lock);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
