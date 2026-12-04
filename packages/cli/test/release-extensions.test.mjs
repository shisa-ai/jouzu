import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { compiledExtensionResources } from "../../../scripts/compile-release-extensions.mjs";
import { resolveCatalog } from "../dist/locale-catalog.js";
import {
	compiledReleaseExtensionResource,
	consolidateReleaseToolConflicts,
	createReleaseExtensionDiagnostics,
	ensureReleaseRuntimeCompatibility,
	formatReleaseExtensionFailure,
	inspectReleaseExtensions,
	markReleaseExtensionUnavailable,
	omitOptionalReleaseExtensionFailures,
	probeReleaseRuntimeCompatibility,
	repairRuntimeDependencyRedirect,
	suppressConfiguredReleaseResources,
	usesReleaseExtensions,
	withReleaseExtensionArguments,
} from "../dist/release-extensions.js";

const adapterCompatibilityStatus = inspectReleaseExtensions();
probeReleaseRuntimeCompatibility(adapterCompatibilityStatus);
ensureReleaseRuntimeCompatibility(adapterCompatibilityStatus);
const {
	createJouzuCamoufoxExtension,
	ensureJouzuCamoufoxRuntimeInstalled,
	resolveCamoufoxRuntimePaths,
	shouldDisableCamoufoxWebGl,
	validateBundledCamoufoxRuntimeLock,
	withJouzuCamoufoxLibraryPath,
} = await import("../dist/camoufox-adapter.js");

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const camoufoxRuntimePackageJson = JSON.parse(
	readFileSync(new URL("../camoufox-runtime/package.json", import.meta.url), "utf8"),
);
const manifest = JSON.parse(readFileSync(new URL("../release-extensions.json", import.meta.url), "utf8"));
const thirdPartyNotices = readFileSync(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url), "utf8");

const expectedExtensions = [
	"@lhl/pi-tasks",
	"@sting8k/pi-vcc",
	"@vanillagreen/pi-background-tasks",
	"jouzu-camoufox-adapter",
	"pi-code-previews",
	"pi-multiloop",
	"pi-schedule-prompt",
	"pi-skill-dollar",
	"pi-webaio",
];
const expectedPiTasks = {
	version: "0.6.1",
	commit: "ec7eb8625a98b15926fba7377f22614c12b524d7",
};
const expectedCompatibility = ["@napi-rs/canvas", "esbuild", "typebox", "wreq-js"];

function packageNames(records) {
	return records.map((record) => record.name).sort();
}

test("the release manifest and bundle list contain the selected extension set", () => {
	assert.equal(manifest.schemaVersion, 1);
	assert.deepEqual(packageNames(manifest.packages), expectedExtensions);
	assert.deepEqual(packageNames(manifest.compatibilityDependencies), expectedCompatibility);
	assert.deepEqual(
		[...packageJson.bundleDependencies].sort(),
		[
			"@agentclientprotocol/sdk",
			"zod",
			"@earendil-works/pi-agent-core",
			"@earendil-works/pi-ai",
			"@earendil-works/pi-codemode",
			"@earendil-works/pi-coding-agent",
			"@earendil-works/pi-mcp",
			"@earendil-works/pi-telemetry",
			"@earendil-works/pi-tui",
			"@picovoice/pvrecorder-node",
			"get-east-asian-width",
			"marked",
			"partial-json",
			"ws",
			...expectedExtensions.filter((name) => name !== "jouzu-camoufox-adapter"),
			"typebox",
		].sort(),
	);
	const piTasksExtension = manifest.packages.find((record) => record.name === "@lhl/pi-tasks");
	assert.deepEqual({ version: piTasksExtension?.version, commit: piTasksExtension?.commit }, expectedPiTasks);
	for (const record of manifest.compatibilityDependencies) {
		assert.equal(record.bundled, record.name === "typebox" ? undefined : false);
	}
	const webaioExtension = manifest.packages.find((record) => record.name === "pi-webaio");
	assert.equal(webaioExtension.optional, undefined);
	assert.deepEqual(webaioExtension.tools, ["web_fetch", "batch_web_fetch"]);
	assert.deepEqual(webaioExtension.extensions, ["dist/src/jouzu-extension.js"]);
	assert.deepEqual(webaioExtension.dependencyRemovals, ["playwright", "wreq-js", "@modelcontextprotocol/sdk"]);
	assert.deepEqual(manifest.runtimeDependencyRedirects, []);
	const camoufoxAdapter = manifest.packages.find((record) => record.name === "jouzu-camoufox-adapter");
	assert.equal(camoufoxAdapter.optional, true);
	assert.equal(camoufoxAdapter.adapter, "jouzu-lazy-camoufox");
	assert.deepEqual(camoufoxAdapter.tools, ["tff-fetch_url", "tff-search_web"]);
	assert.deepEqual(camoufoxAdapter.extensions, ["dist/camoufox-adapter.js"]);
	for (const record of [...manifest.packages, ...manifest.compatibilityDependencies]) {
		if (!record.adapter)
			assert.equal(packageJson.dependencies[record.name], record.commit ? record.source : record.version);
		assert.match(record.repository, /^https:\/\//u);
		assert.ok(record.license);
		assert.ok(record.licenseEvidence);
		if (record.integrity) assert.match(record.integrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/u);
		if (!record.adapter) {
			const noticePin = record.commit ? `\`${record.commit}\`` : record.version;
			assert.ok(
				thirdPartyNotices.includes(`| \`${record.name}\` | ${noticePin}`),
				`${record.name} notice does not identify ${noticePin}`,
			);
		}
	}
});

test("the default runtime uses modern TypeBox and keeps legacy TypeBox optional", () => {
	assert.equal(packageJson.dependencies.typebox, "1.3.27");
	assert.equal(packageJson.dependencies["@sinclair/typebox"], undefined);
	assert.ok(packageJson.bundleDependencies.includes("typebox"));
	assert.equal(camoufoxRuntimePackageJson.dependencies["@sinclair/typebox"], "0.34.52");
});

test("all release-owned resources resolve to the exact installed package versions", () => {
	const status = inspectReleaseExtensions();
	assert.deepEqual(status.errors, []);
	assert.equal(status.extensionCount, 9);
	assert.equal(status.skillCount, 1);
	assert.equal(status.resolvedExtensionPaths.length, 9);
	assert.ok(status.resolvedExtensionPaths.some((path) => path.endsWith("camoufox-adapter.js")));
	assert.equal(status.resolvedSkillPaths.length, 1);
	assert.deepEqual(
		Object.keys(status.resolvedPackageRoots).sort(),
		[...expectedExtensions.filter((name) => name !== "jouzu-camoufox-adapter"), ...expectedCompatibility].sort(),
	);
	for (const path of [...status.resolvedExtensionPaths, ...status.resolvedSkillPaths]) {
		assert.equal(existsSync(path), true, path);
	}
});

test("TypeScript release entrypoints load from the bundles the build writes beside them", () => {
	const status = inspectReleaseExtensions();
	let compiled = 0;
	for (const record of manifest.packages.filter((candidate) => !candidate.adapter)) {
		const built = new Map(compiledExtensionResources(record));
		const paths = status.resolvedExtensions
			.filter((entry) => entry.packageName === record.name)
			.map((entry) => entry.path);
		assert.equal(paths.length, record.extensions.length, record.name);
		for (const [index, resource] of record.extensions.entries()) {
			const loaded = compiledReleaseExtensionResource(resource);
			assert.equal(loaded, built.get(resource) ?? resource, `${record.name}/${resource}`);
			assert.equal(paths[index], join(status.resolvedPackageRoots[record.name], loaded));
			if (loaded === resource) continue;
			compiled += 1;
			assert.match(loaded, /\.jouzu\.mts$/u);
			assert.equal(existsSync(join(status.resolvedPackageRoots[record.name], resource)), true, resource);
			assert.match(readFileSync(paths[index], "utf8"), /^\/\/ Generated by the Jouzu build from /u);
		}
	}
	assert.equal(compiled, 6);
});

test("an invalid Camoufox idle delay disables only the optional browser adapter", () => {
	const previous = process.env.JOUZU_CAMOUFOX_IDLE_STOP_MS;
	process.env.JOUZU_CAMOUFOX_IDLE_STOP_MS = "soon";
	try {
		const status = inspectReleaseExtensions();
		assert.deepEqual(status.errors, []);
		assert.equal(status.degradedExtensions.length, 1);
		const failure = status.degradedExtensions[0];
		assert.equal(failure.packageName, "jouzu-camoufox-adapter");
		assert.deepEqual(failure.tools, ["tff-fetch_url", "tff-search_web"]);
		assert.match(failure.error, /JOUZU_CAMOUFOX_IDLE_STOP_MS.*soon/u);
		assert.equal(status.resolvedExtensionPaths.length, 8);
		assert.equal(
			status.resolvedExtensionPaths.some((path) => path.endsWith("camoufox-adapter.js")),
			false,
		);
		const args = withReleaseExtensionArguments(["--mode", "rpc", "--no-session"], status);
		assert.equal(args.filter((value) => value === "--extension").length, 8);
		assert.ok(!args.some((value) => value.endsWith("camoufox-adapter.js")));
	} finally {
		if (previous === undefined) delete process.env.JOUZU_CAMOUFOX_IDLE_STOP_MS;
		else process.env.JOUZU_CAMOUFOX_IDLE_STOP_MS = previous;
	}
});

test("the selected native runtime dependencies load on the host", () => {
	const status = inspectReleaseExtensions();
	probeReleaseRuntimeCompatibility(status);
	assert.deepEqual(status.errors, []);
	assert.deepEqual(status.degradedExtensions, []);
});

test("the pi-webaio entrypoint loads its required native transport", async () => {
	const status = inspectReleaseExtensions();
	const root = status.resolvedPackageRoots["pi-webaio"];
	assert.ok(root);
	const packageRequire = createRequire(join(root, "package.json"));
	assert.equal(
		packageRequire.resolve("wreq-js"),
		createRequire(new URL("../package.json", import.meta.url)).resolve("wreq-js"),
	);
	const wreq = packageRequire("wreq-js");
	assert.ok(wreq.getProfiles().includes("chrome_145"));
	const webfetch = await import(pathToFileURL(join(root, "dist/src/webfetch.js")).href);
	assert.equal(typeof webfetch.fetchPage, "function");
});

test("an incompatible nested native dependency redirects to the exact direct package", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-native-redirect-"));
	try {
		const modules = join(root, "node_modules");
		const consumer = join(modules, "camoufox-js");
		const replacement = join(modules, "impit");
		const nested = join(consumer, "node_modules", "impit");
		mkdirSync(nested, { recursive: true });
		mkdirSync(replacement, { recursive: true });
		writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "camoufox-js", version: "0.12.0" }));
		writeFileSync(
			join(nested, "package.json"),
			JSON.stringify({ name: "impit", version: "0.14.4", main: "index.cjs" }),
		);
		writeFileSync(join(nested, "index.cjs"), "module.exports = { incompatible: true };\n");
		writeFileSync(
			join(replacement, "package.json"),
			JSON.stringify({ name: "impit", version: "0.11.0", main: "index.cjs" }),
		);
		writeFileSync(join(replacement, "index.cjs"), "module.exports = { compatible: true };\n");
		const record = { consumer: "camoufox-js", dependency: "impit", version: "0.11.0" };
		const roots = { "camoufox-js": consumer, impit: replacement };
		assert.equal(repairRuntimeDependencyRedirect(record, roots), true);
		assert.equal(existsSync(nested), false);
		assert.equal(repairRuntimeDependencyRedirect(record, roots), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("release resources are added to sessions but not Pi package commands", () => {
	const session = withReleaseExtensionArguments(["--mode", "rpc", "--no-session"]);
	assert.equal(session.filter((value) => value === "--extension").length, 9);
	assert.equal(session.filter((value) => value === "--skill").length, 1);
	assert.deepEqual(session.slice(-3), ["--mode", "rpc", "--no-session"]);
	assert.equal(usesReleaseExtensions(["--mode", "rpc"]), true);
	for (const command of ["config", "install", "list", "remove", "uninstall", "update"]) {
		assert.equal(usesReleaseExtensions([command, "fixture"]), false);
		assert.deepEqual(withReleaseExtensionArguments([command, "fixture"]), [command, "fixture"]);
	}
});

test("matching configured package entrypoints are suppressed without hiding unrelated resources", () => {
	const status = inspectReleaseExtensions();
	const metadata = (baseDir) => ({ source: "fixture", scope: "user", origin: "package", baseDir });
	const extensions = manifest.packages
		.filter((record) => !record.adapter)
		.flatMap((record) =>
			record.extensions.map((resource) => ({
				path: join(status.resolvedPackageRoots[record.name], resource),
				enabled: true,
				metadata: metadata(status.resolvedPackageRoots[record.name]),
			})),
		);
	const skills = manifest.packages.flatMap((record) =>
		record.skills.map((resource) => ({
			path: join(status.resolvedPackageRoots[record.name], resource),
			enabled: true,
			metadata: metadata(status.resolvedPackageRoots[record.name]),
		})),
	);
	const unrelated = {
		path: join(status.resolvedPackageRoots["@sting8k/pi-vcc"], "package.json"),
		enabled: true,
		metadata: metadata(status.resolvedPackageRoots["@sting8k/pi-vcc"]),
	};
	const topLevel = { ...extensions[0], metadata: { ...extensions[0].metadata, origin: "top-level" } };
	const resolved = suppressConfiguredReleaseResources(
		{ extensions: [...extensions, unrelated, topLevel], skills, prompts: [], themes: [] },
		status.manifest,
	);
	assert.equal(resolved.extensions.filter((resource) => !resource.enabled).length, 8);
	assert.equal(resolved.skills.filter((resource) => !resource.enabled).length, 1);
	assert.equal(resolved.extensions.at(-2).enabled, true);
	assert.equal(resolved.extensions.at(-1).enabled, true);
});

test("optional release extension load failures are omitted while required failures remain fatal", () => {
	const status = inspectReleaseExtensions();
	const optional = status.resolvedExtensions.find((record) => record.packageName === "jouzu-camoufox-adapter");
	const required = status.resolvedExtensions.find((record) => record.packageName === "pi-webaio");
	assert.ok(optional);
	assert.ok(required);
	const loaded = {
		extensions: [],
		runtime: {},
		errors: [
			{ path: optional.path, error: "native binding is unavailable" },
			{ path: required.path, error: "required extension failed" },
		],
	};
	const result = omitOptionalReleaseExtensionFailures(loaded, status);
	assert.deepEqual(result.errors, [{ path: required.path, error: "required extension failed" }]);
	assert.deepEqual(omitOptionalReleaseExtensionFailures(loaded, status).errors, result.errors);
	assert.equal(status.degradedExtensions.length, 1);
	assert.deepEqual(status.degradedExtensions[0].tools, ["tff-fetch_url", "tff-search_web"]);
	assert.ok(!status.resolvedExtensionPaths.includes(optional.path));
	assert.match(
		formatReleaseExtensionFailure(status.degradedExtensions[0]),
		/Disabled tools: tff-fetch_url, tff-search_web/u,
	);
	assert.match(formatReleaseExtensionFailure(status.degradedExtensions[0]), /Run `jz doctor` for details/u);
});

test("native extension diagnostics retain verbose cause details", () => {
	const status = inspectReleaseExtensions();
	const failure = new Error("impit couldn't load native bindings.", {
		cause: new Error("Cannot find module '@apify/impit-win32-x64-msvc'"),
	});
	assert.equal(markReleaseExtensionUnavailable(status, "jouzu-camoufox-adapter", failure), true);
	const degraded = status.degradedExtensions.find((candidate) => candidate.packageName === "jouzu-camoufox-adapter");
	assert.equal(
		degraded?.error,
		"impit couldn't load native bindings.\nCaused by: Cannot find module '@apify/impit-win32-x64-msvc'",
	);
	assert.match(
		formatReleaseExtensionFailure(degraded),
		/Caused by: Cannot find module '@apify\/impit-win32-x64-msvc'/u,
	);
});

test("formatReleaseExtensionFailure renders from the resolved bundle", () => {
	const failure = {
		packageName: "pi-webaio",
		packageVersion: "1.0.0",
		tools: ["tff-fetch_url", "tff-search_web"],
		error: "native binding is unavailable",
	};
	const ja = resolveCatalog("ja").bundle;
	const japanese = formatReleaseExtensionFailure(failure, ja);
	const tools = ja.format("jouzu.cli.releaseExtensions.disabledTools", { tools: "tff-fetch_url, tff-search_web" });
	assert.equal(
		japanese,
		ja.format("jouzu.cli.releaseExtensions.unavailable", {
			package: "pi-webaio",
			version: "1.0.0",
			tools: ` ${tools}`,
			error: "native binding is unavailable",
		}),
		"the sentence renders from the ja catalog",
	);
	assert.ok(japanese.includes(tools), "the tools fragment renders from the ja catalog");
	assert.match(japanese, /native binding is unavailable/u, "the upstream error stays verbatim");
	assert.doesNotMatch(japanese, /Optional extension|Run `jz doctor` for details/u, "no English sentence survives");
	assert.equal(
		formatReleaseExtensionFailure(failure),
		"Optional extension pi-webaio@1.0.0 is unavailable. Disabled tools: tff-fetch_url, tff-search_web. native binding is unavailable Run `jz doctor` for details.",
		"the default catalog stays byte-identical to the former literal",
	);
});

test("degraded optional extensions report disabled tools when a session starts", async () => {
	const status = inspectReleaseExtensions();
	const optional = status.resolvedExtensions.find((record) => record.packageName === "jouzu-camoufox-adapter");
	assert.ok(optional);
	omitOptionalReleaseExtensionFailures(
		{
			extensions: [],
			runtime: {},
			errors: [{ path: optional.path, error: "native binding is unavailable" }],
		},
		status,
	);
	let sessionStart;
	createReleaseExtensionDiagnostics(status).factory({
		on(event, handler) {
			if (event === "session_start") sessionStart = handler;
		},
	});
	assert.ok(sessionStart);
	const notifications = [];
	await sessionStart(
		{ type: "session_start", reason: "startup" },
		{
			hasUI: true,
			ui: {
				notify(message, severity) {
					notifications.push({ message, severity });
				},
			},
		},
	);
	assert.equal(notifications.length, 1);
	assert.equal(notifications[0].severity, "warning");
	assert.match(notifications[0].message, /Disabled tools: tff-fetch_url, tff-search_web/u);
});

test("conflicts with release-owned tools are consolidated by extension", () => {
	const releasePath = join(process.cwd(), "release-extension.ts");
	const otherPath = join(process.cwd(), "other-extension.ts");
	const result = consolidateReleaseToolConflicts(
		{
			extensions: [],
			runtime: {},
			errors: [
				{ path: "user-extension.ts", error: `Tool "beta" conflicts with ${releasePath}` },
				{ path: "user-extension.ts", error: `Tool "alpha" conflicts with ${releasePath}` },
				{ path: "other.ts", error: `Tool "gamma" conflicts with ${otherPath}` },
			],
		},
		[releasePath],
	);
	assert.deepEqual(result.errors, [
		{
			path: "user-extension.ts",
			error:
				'conflicts with Jouzu release-owned tools "alpha", "beta"; disable this extension or its package with `jz config`',
		},
		{ path: "other.ts", error: `Tool "gamma" conflicts with ${otherPath}` },
	]);
});

function materializeCamoufoxRuntime(stagingRoot) {
	const runtimeLock = JSON.parse(
		readFileSync(new URL("../camoufox-runtime/package-lock.json", import.meta.url), "utf8"),
	);
	const runtimeManifest = JSON.parse(
		readFileSync(new URL("../camoufox-runtime/package.json", import.meta.url), "utf8"),
	);
	for (const name of Object.keys(runtimeManifest.dependencies)) {
		const root = join(stagingRoot, "node_modules", ...name.split("/"));
		mkdirSync(root, { recursive: true });
		writeFileSync(
			join(root, "package.json"),
			JSON.stringify({ name, version: runtimeLock.packages[`node_modules/${name}`].version }),
		);
	}
}

test("the first-use Camoufox runtime install is exact, verified, and reused", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "jouzu-camoufox-state-"));
	let installCalls = 0;
	try {
		assert.doesNotThrow(() => validateBundledCamoufoxRuntimeLock());
		const first = await ensureJouzuCamoufoxRuntimeInstalled(stateDir, undefined, {
			async install(stagingRoot) {
				installCalls += 1;
				materializeCamoufoxRuntime(stagingRoot);
			},
		});
		assert.equal(first.installRoot, resolveCamoufoxRuntimePaths(stateDir).installRoot);
		assert.equal(existsSync(first.receipt), true);
		assert.equal(installCalls, 1);
		await ensureJouzuCamoufoxRuntimeInstalled(stateDir, undefined, {
			async install() {
				throw new Error("must not reinstall a verified runtime");
			},
		});
		assert.equal(installCalls, 1);

		writeFileSync(join(first.installRoot, "node_modules", "camoufox-js", "package.json"), "{}\n");
		await ensureJouzuCamoufoxRuntimeInstalled(stateDir, undefined, {
			async install(stagingRoot) {
				installCalls += 1;
				materializeCamoufoxRuntime(stagingRoot);
			},
		});
		assert.equal(installCalls, 2);
	} finally {
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a cancelled first-use Camoufox install leaves no partial runtime and can retry", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "jouzu-camoufox-cancel-"));
	const controller = new AbortController();
	try {
		const cancelled = ensureJouzuCamoufoxRuntimeInstalled(stateDir, controller.signal, {
			async install(_stagingRoot, signal) {
				controller.abort(new Error("cancel fixture"));
				signal.throwIfAborted();
			},
		});
		await assert.rejects(cancelled, /cancel fixture/u);
		assert.equal(existsSync(resolveCamoufoxRuntimePaths(stateDir).installRoot), false);
		await ensureJouzuCamoufoxRuntimeInstalled(stateDir, undefined, {
			async install(stagingRoot) {
				materializeCamoufoxRuntime(stagingRoot);
			},
		});
		assert.equal(existsSync(resolveCamoufoxRuntimePaths(stateDir).receipt), true);
	} finally {
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("Camoufox disables WebGL only for an incompatible native SQLite binding", async () => {
	class Database {
		close() {}
	}
	assert.equal(await shouldDisableCamoufoxWebGl(async () => ({ default: Database })), false);
	assert.equal(
		await shouldDisableCamoufoxWebGl(async () => {
			throw new Error("/lib64/libc.so.6: version `GLIBC_2.34' not found");
		}),
		true,
	);
	await assert.rejects(
		shouldDisableCamoufoxWebGl(async () => {
			throw new Error("database is corrupt");
		}),
		/database is corrupt/u,
	);
});

test("Camoufox scopes a compatibility library path to the browser child", () => {
	const options = withJouzuCamoufoxLibraryPath(
		{ env: { EXISTING: "kept" } },
		{ JOUZU_CAMOUFOX_LIBRARY_PATH: "/opt/jouzu/lib", LD_LIBRARY_PATH: "/usr/local/lib", HOME: "/home/test" },
	);
	assert.deepEqual(options.env, {
		JOUZU_CAMOUFOX_LIBRARY_PATH: "/opt/jouzu/lib",
		LD_LIBRARY_PATH: "/opt/jouzu/lib:/usr/local/lib",
		HOME: "/home/test",
		EXISTING: "kept",
	});
	assert.deepEqual(withJouzuCamoufoxLibraryPath({ env: { EXISTING: "kept" } }, {}), {
		env: { EXISTING: "kept" },
	});
});

test("the Jouzu Camoufox adapter registers both tools without installing its runtime", () => {
	const stateDir = mkdtempSync(join(tmpdir(), "jouzu-camoufox-lazy-"));
	const tools = [];
	const handlers = new Map();
	const pi = {
		registerTool(tool) {
			tools.push(tool.name);
		},
		on(event, handler) {
			handlers.set(event, handler);
		},
	};
	try {
		assert.doesNotThrow(() => createJouzuCamoufoxExtension(pi, stateDir));
		assert.deepEqual(tools.sort(), ["tff-fetch_url", "tff-search_web"]);
		assert.equal(handlers.has("session_start"), true);
		assert.equal(handlers.has("session_shutdown"), true);
		assert.equal(existsSync(resolveCamoufoxRuntimePaths(stateDir).root), false);
	} finally {
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("the Jouzu Camoufox tools declare sequential execution", () => {
	const stateDir = mkdtempSync(join(tmpdir(), "jouzu-camoufox-sequential-"));
	const tools = new Map();
	const pi = {
		registerTool(tool) {
			tools.set(tool.name, tool);
		},
		on() {},
	};
	try {
		createJouzuCamoufoxExtension(pi, stateDir);
		assert.deepEqual([...tools.keys()].sort(), ["tff-fetch_url", "tff-search_web"]);
		// The two tools share one Camoufox browser and context, so a batch that
		// started them together could close a page the other was navigating.
		for (const name of ["tff-fetch_url", "tff-search_web"]) {
			assert.equal(tools.get(name).executionMode, "sequential", `${name} must declare sequential execution`);
		}
	} finally {
		rmSync(stateDir, { recursive: true, force: true });
	}
});
