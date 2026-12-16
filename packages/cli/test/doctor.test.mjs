import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CatalogMessageId, catalogMessageText, defaultCatalog } from "../dist/cli-messages.js";
import { createDoctorReport, formatDoctorReport, stateLockValue } from "../dist/doctor.js";
import { loadCatalog } from "../dist/locale-catalog.js";
import { describeCatalogRegistrationEffect, describeCatalogRegistrationGaps } from "../dist/model-catalog.js";
import { ModelPickerStore } from "../dist/model-picker-state.js";
import { STATE_LOCK_STALE_MS } from "../dist/state-lock.js";
import { DOCTOR_DEFAULT_ISSUE_IDS, DOCTOR_FIELD_IDS } from "./fixtures/machine-contract.mjs";

const ESCAPE = String.fromCharCode(27);
const ANSI_SEQUENCE = new RegExp(`${ESCAPE}\\[[0-9;]*m`, "gu");

function stripAnsi(value) {
	return value.replace(ANSI_SEQUENCE, "");
}

/** Render every assertion at a fixed width without color, so layout is deterministic. */
const RENDER = { colorEnabled: false, columns: 100 };

function render(result) {
	return formatDoctorReport(result.report, RENDER);
}

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Collapse the renderer's alignment and wrapping so message assertions stay readable. */
function flat(text) {
	return text.replace(/\s+/gu, " ");
}

/** Wrapped CJK text breaks anywhere, so compare catalog text with all whitespace removed. */
function dense(text) {
	return text.replace(/\s+/gu, "");
}

/** Assert one aligned label and value row of the rendered report. */
function assertField(text, label, value) {
	assert.match(
		text,
		new RegExp(`^ +${escapeRegExp(label)} {2,}${escapeRegExp(value)}$`, "mu"),
		`expected the row "${label}  ${value}"`,
	);
}

function metadata(overrides = {}) {
	return {
		jouzuVersion: "0.1.0",
		displayVersion: "0.1.0",
		build: undefined,
		piVersion: "0.84.2",
		profileSchemaVersion: 1,
		lock: {
			schemaVersion: 2,
			repository: "https://github.com/earendil-works/pi-mono",
			tag: "v0.84.2",
			tagCommit: "914cf1472e715297caa30db4b9535d534a9eb718",
			commit: "914cf1472e715297caa30db4b9535d534a9eb718",
			packages: {},
			reviewedAt: "2026-08-20",
			compatibilityStatus: "qualified",
			deviations: [],
			...overrides,
		},
	};
}

function paths(root) {
	return {
		agentDir: join(root, "agent"),
		stateDir: join(root, "state"),
		cacheDir: join(root, "cache"),
		sessionDir: join(root, "state", "sessions"),
		profileStatePath: join(root, "state", "profile-state.json"),
		backupDir: join(root, "state", "backups"),
	};
}

test("doctor reports an injected healthy Linux runtime without mutating roots", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-unit-"));
	rmSync(root, { recursive: true, force: true });
	const report = createDoctorReport({
		metadata: metadata(),
		paths: paths(root),
		profile: { id: "ja", source: "default" },
		piRuntimeVersion: "0.84.2",
		executable: "/opt/jouzu/node_modules/jouzu/dist/cli.js",
		env: { HOME: "/home/利用者", ANTHROPIC_API_KEY: "must-not-appear", HTTPS_PROXY: "must-not-appear" },
		platform: "linux",
		architecture: "x64",
		nodeVersion: "v22.19.0",
		locale: "ja-JP",
		commandPaths: { git: "/usr/bin/git", bash: "/usr/bin/bash", npm: "/usr/bin/npm" },
		keybindingPlan: {
			schemaVersion: 1,
			defaultsVersion: 1,
			configPath: "/home/利用者/.config/jouzu/agent/keybindings.json",
			statePath: "/home/利用者/.local/state/jouzu/keybindings-state.json",
			configExists: true,
			policy: "applied",
			status: "converged",
			portabilityWarnings: [],
			actions: [],
		},
		updateStatus: {
			policy: "auto-restart",
			installChannel: "global-npm",
			startupEligible: true,
			state: {
				schemaVersion: 1,
				policy: "auto-restart",
				channel: "latest",
				lastCheckedAt: null,
				nextCheckAt: null,
				lastResult: "never",
				installedVersion: "0.1.0",
				latestVersion: null,
				latestIntegrity: null,
				previousVersion: null,
				lastUpdatedAt: null,
				lastErrorCode: null,
			},
		},
	});
	assert.equal(report.healthy, true);
	const healthy = render(report);
	assertField(healthy, "Platform", "linux x64");
	assertField(healthy, "Locale", "ja-JP");
	assertField(healthy, "Provider environment", "present");
	assertField(healthy, "Proxy configured", "yes");
	assertField(healthy, "Self-update policy", "auto-restart");
	assertField(healthy, "Automatic startup update", "eligible");
	assertField(healthy, "Keybinding defaults", "converged");
	assertField(healthy, "Model picker state", "absent");
	assertField(healthy, "Optional Camoufox runtime", "not installed; installs on first browser tool use");
	assertField(healthy, "Camoufox runtime install lock", "free");
	assertField(healthy, "Optional Cua Driver", "unsupported");
	assertField(healthy, "Jouzu default follow-up key", "ctrl+enter");
	assertField(healthy, "Jouzu default dequeue key", "ctrl+up");
	assert.doesNotMatch(healthy, /must-not-appear/);
	assert.equal(rmSync(root, { recursive: true, force: true }), undefined);
});

test("doctor reports the UI locale separately from the OS locale", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-ui-locale-"));
	try {
		const reportFor = (uiLocale) =>
			createDoctorReport({
				...healthyContext(root),
				locale: "ja-JP",
				...(uiLocale ? { uiLocale } : { uiLocale: undefined }),
			});

		const resolved = reportFor({ requested: "auto", effective: "ja", source: "os" });
		const resolvedText = render(resolved);
		assertField(resolvedText, "Locale", "ja-JP");
		assertField(resolvedText, "UI locale requested", "auto");
		assertField(resolvedText, "UI locale effective", "ja");
		assertField(resolvedText, "UI locale source", "os");
		assertField(resolvedText, "UI locale fallback reason", "none");
		// The OS locale keeps its own key, section, label, and value.
		assert.deepEqual(
			resolved.report.fields.find((field) => field.id === "locale"),
			{ id: "locale", section: "platform", label: "Locale", value: "ja-JP" },
		);

		const fallback = reportFor({
			requested: "auto",
			effective: "en",
			source: "os",
			fallback: {
				requested: "fr_FR.UTF-8",
				effective: "en",
				reason: "unsupported OS locale candidate: fr_FR.UTF-8",
			},
		});
		const fallbackText = render(fallback);
		assertField(fallbackText, "UI locale effective", "en");
		assertField(fallbackText, "UI locale fallback reason", "unsupported OS locale candidate: fr_FR.UTF-8");
		assertField(fallbackText, "Locale", "ja-JP");

		const absent = reportFor(undefined);
		const absentText = render(absent);
		assertField(absentText, "UI locale requested", "unavailable");
		assertField(absentText, "UI locale effective", "unavailable");
		assertField(absentText, "UI locale source", "unavailable");
		assertField(absentText, "UI locale fallback reason", "unavailable");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor reports the response language and artifact policy with requested, effective, and source", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-language-"));
	try {
		const result = createDoctorReport({
			...healthyContext(root),
			responseLanguage: { requested: "ja", effective: "ja", source: "config" },
			artifactPolicy: {
				requested: { documentation: "project" },
				effective: { comments: "preserve", documentation: "project", commits: "project", reviews: "project" },
				source: "config",
				fieldSources: {
					comments: "builtin",
					documentation: "config",
					commits: "builtin",
					reviews: "builtin",
				},
			},
			projectPolicy: { status: "untrusted" },
		});
		const text = render(result);
		assertField(text, "Response language requested", "ja");
		assertField(text, "Response language effective", "ja");
		assertField(text, "Response language source", "config");
		assertField(text, "Artifact policy requested", "documentation=project");
		// The full effective policy is wider than the render column, so the row wraps;
		// compare it against the flattened report.
		assert.ok(
			flat(text).includes(
				"Artifact policy effective comments=preserve documentation=project commits=project reviews=project",
			),
			"the effective artifact policy is rendered",
		);
		assertField(text, "Artifact policy source", "config");
		assertField(text, "Project language policy", "untrusted");

		// The machine keys carry the same values for the `--json` report.
		const fieldValue = (id) => result.report.fields.find((field) => field.id === id)?.value;
		assert.equal(fieldValue("language.responseLanguage.requested"), "ja");
		assert.equal(fieldValue("language.responseLanguage.effective"), "ja");
		assert.equal(fieldValue("language.responseLanguage.source"), "config");
		assert.equal(fieldValue("language.artifactPolicy.source"), "config");
		assert.equal(fieldValue("language.projectPolicy"), "untrusted");
		for (const id of [
			"language.responseLanguage.requested",
			"language.responseLanguage.effective",
			"language.responseLanguage.source",
			"language.artifactPolicy.requested",
			"language.artifactPolicy.effective",
			"language.artifactPolicy.source",
			"language.projectPolicy",
		]) {
			assert.equal(result.report.fields.find((field) => field.id === id)?.section, "localization");
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor reports an unset language contract as unavailable", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-language-absent-"));
	try {
		const text = render(createDoctorReport(healthyContext(root)));
		assertField(text, "Response language requested", "unavailable");
		assertField(text, "Response language effective", "unavailable");
		assertField(text, "Response language source", "unavailable");
		assertField(text, "Artifact policy effective", "unavailable");
		assertField(text, "Project language policy", "unavailable");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor reports a trusted project policy's fields and an invalid policy's reason", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-language-policy-"));
	try {
		const trusted = render(
			createDoctorReport({
				...healthyContext(root),
				responseLanguage: { requested: "ja", effective: "ja", source: "config" },
				artifactPolicy: {
					requested: { documentation: "en" },
					effective: { comments: "preserve", documentation: "en", commits: "project", reviews: "project" },
					source: "project",
					fieldSources: { comments: "builtin", documentation: "project", commits: "builtin", reviews: "builtin" },
				},
				// A trusted policy renders the fields it supplied, so a reader can see
				// what crossed the trust boundary.
				projectPolicy: { status: "ok", artifactPolicy: { documentation: "en" } },
			}),
		);
		assertField(trusted, "Project language policy", "documentation=en");

		// An invalid file names the reason it was left untouched.
		const invalid = render(
			createDoctorReport({
				...healthyContext(root),
				responseLanguage: { requested: "auto", effective: "auto", source: "builtin" },
				artifactPolicy: {
					requested: {},
					effective: { comments: "preserve", documentation: "project", commits: "project", reviews: "project" },
					source: "builtin",
					fieldSources: {
						comments: "builtin",
						documentation: "builtin",
						commits: "builtin",
						reviews: "builtin",
					},
				},
				projectPolicy: { status: "invalid", reason: "the project policy is not a regular file" },
			}),
		);
		assertField(invalid, "Project language policy", "the project policy is not a regular file");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor keeps the UI locale and the response language on independent sources", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-language-independent-"));
	try {
		// A Japanese UI locale must not move the response language, and vice versa.
		const result = createDoctorReport({
			...healthyContext(root),
			uiLocale: { requested: "ja", effective: "ja", source: "cli" },
			responseLanguage: { requested: "en", effective: "en", source: "config" },
			artifactPolicy: {
				requested: {},
				effective: { comments: "preserve", documentation: "project", commits: "project", reviews: "project" },
				source: "builtin",
				fieldSources: { comments: "builtin", documentation: "builtin", commits: "builtin", reviews: "builtin" },
			},
			projectPolicy: { status: "untrusted" },
		});
		const fieldValue = (id) => result.report.fields.find((field) => field.id === id)?.value;
		assert.equal(fieldValue("localization.effective"), "ja");
		assert.equal(fieldValue("localization.source"), "cli");
		assert.equal(fieldValue("language.responseLanguage.effective"), "en");
		assert.equal(fieldValue("language.responseLanguage.source"), "config");
		// Each setting keeps its own source, so neither is derived from the other.
		assert.notEqual(fieldValue("localization.source"), fieldValue("language.responseLanguage.source"));
		const text = render(result);
		assertField(text, "UI locale effective", "ja");
		assertField(text, "Response language effective", "en");
		assertField(text, "Response language source", "config");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor summarizes catalog gaps per source and points to the catalog detail", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-catalog-"));
	rmSync(root, { recursive: true, force: true });
	const reportFor = (extra) =>
		createDoctorReport({
			metadata: metadata(),
			paths: paths(root),
			profile: { id: "core", source: "default" },
			piRuntimeVersion: "0.84.2",
			executable: "/opt/jouzu/node_modules/jouzu/dist/cli.js",
			env: { HOME: "/home/user", ANTHROPIC_API_KEY: "redacted" },
			platform: "linux",
			commandPaths: { git: "/usr/bin/git", bash: "/usr/bin/bash", npm: "/usr/bin/npm" },
			...extra,
		});
	const source = (overrides) => ({
		sourceId: "codex-pool",
		label: "codex-pool",
		offerings: 36,
		thinkingLevelGaps: [],
		registrationGaps: [],
		...overrides,
	});

	const complete = reportFor({ catalogSources: [source({})] });
	const completeText = render(complete);
	assertField(completeText, "Model registration", "complete");
	assertField(completeText, "Thinking levels", "complete");
	assertField(completeText, "codex-pool", "36 offerings · 36 can add a model · 0 without thinking levels");
	assert.doesNotMatch(completeText, /jz catalog status codex-pool/u);
	assert.equal(complete.healthy, true);

	const gaps = reportFor({
		catalogSources: [
			source({
				thinkingLevelGaps: [
					{ providerId: "aiand", modelId: "deepseek-ai/deepseek-v4-flash" },
					{ providerId: "aiand", modelId: "qwen/qwen3.6-27b" },
				],
			}),
			source({
				sourceId: "shisa-api",
				label: "Shisa API",
				offerings: 10,
				registrationGaps: Array.from({ length: 10 }, (_, index) => ({
					providerId: "shisa",
					modelId: `model-${index}`,
					missing:
						index < 4 ? ["textModality", "contextWindow", "maxOutputTokens"] : ["textModality", "maxOutputTokens"],
				})),
			}),
		],
	});
	const gapsText = render(gaps);
	assertField(gapsText, "Offerings", "46");
	assertField(gapsText, "Model registration", "36 of 46 offerings can add a model");
	assertField(gapsText, "Thinking levels", "2 of 46 offerings without declared levels");
	assertField(gapsText, "Shisa API", "10 offerings · 0 can add a model · 0 without thinking levels");
	// The source is the key column, so a reader sees which catalog to fix before reading the text.
	assert.match(
		flat(gapsText),
		/⚠ shisa-api 0 of 10 offerings carry the fields a new model needs \(10 no text input, 4 no context window, 10 no maximum output tokens\)/u,
	);
	assert.match(flat(gapsText), /never reaches the model list. Run "jz catalog status shisa-api" for the list/u);
	assert.match(flat(gapsText), /⚠ codex-pool 2 of 36 offerings declare no thinking levels/u);
	assert.equal(gaps.healthy, true, "a catalog gap is a warning, not a problem");

	const unconfigured = reportFor({ catalogSources: [] });
	assertField(render(unconfigured), "Model registration", "no active catalog");
	assertField(render(unconfigured), "Thinking levels", "no active catalog");

	const unavailable = reportFor({ catalogDiagnostic: "cached catalog digest mismatch" });
	const unavailableText = render(unavailable);
	assertField(unavailableText, "Model registration", "unavailable");
	assertField(unavailableText, "Thinking levels", "unavailable");
	assert.match(flat(unavailableText), /Catalog status is unavailable: cached catalog digest mismatch/u);

	assert.equal(rmSync(root, { recursive: true, force: true }), undefined);
});

test("doctor reports model picker counts and unreadable state without rewriting it", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-model-picker-"));
	try {
		const resolvedPaths = paths(root);
		const store = new ModelPickerStore(resolvedPaths);
		store.toggleFavorite({ provider: "anthropic", modelId: "claude-test" }, new Date("2026-08-23T00:00:00.000Z"));
		store.recordDispatch({ provider: "anthropic", modelId: "claude-test" }, "a".repeat(64), {
			now: new Date("2026-08-23T00:00:01.000Z"),
		});
		const reportFor = () =>
			createDoctorReport({
				metadata: metadata(),
				paths: resolvedPaths,
				profile: { id: "core", source: "default" },
				piRuntimeVersion: "0.84.2",
				executable: "/opt/jouzu/node_modules/jouzu/dist/cli.js",
				env: { HOME: "/home/user", ANTHROPIC_API_KEY: "redacted" },
				platform: "linux",
				commandPaths: { git: "/usr/bin/git", bash: "/usr/bin/bash", npm: "/usr/bin/npm" },
			});
		assert.match(
			flat(render(reportFor())),
			/Model picker state 0 project defaults; 1 favorites; 1 global recents; 1 project scopes/u,
		);

		const statePath = join(root, "state", "model-picker.json");
		writeFileSync(statePath, "{ broken");
		const unreadable = reportFor();
		const unreadableText = render(unreadable);
		assertField(unreadableText, "Model picker state", "unreadable");
		assert.match(flat(unreadableText), /⚠ modelPicker Model picker state is unreadable:/u);
		assert.equal(readFileSync(statePath, "utf8"), "{ broken");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor fails closed for unsupported Windows prerequisites and Pi drift", () => {
	const root = "C:\\Users\\利用者\\Jouzu 上手";
	const report = createDoctorReport({
		metadata: metadata({ compatibilityStatus: "pending" }),
		paths: {
			agentDir: `${root}\\agent`,
			stateDir: `${root}\\state`,
			cacheDir: `${root}\\cache`,
			sessionDir: `${root}\\state\\sessions`,
			profileStatePath: `${root}\\state\\profile-state.json`,
			backupDir: `${root}\\state\\backups`,
		},
		profile: { id: "core", source: "command line" },
		piRuntimeVersion: "0.85.0",
		executable: "C:\\Program Files\\nodejs\\node_modules\\jouzu\\dist\\cli.js",
		env: { USERPROFILE: "C:\\Users\\利用者", PATH: "" },
		platform: "win32",
		architecture: "x64",
		nodeVersion: "v20.18.0",
		locale: "ja-JP",
		commandPaths: { git: null, bash: null, npm: null },
	});
	assert.equal(report.healthy, false);
	const unsupported = flat(render(report));
	assert.match(unsupported, /Node v20\.18\.0 is unsupported/u);
	assert.match(unsupported, /Git was not found/u);
	assert.match(unsupported, /Bash was not found; install Bash or Git Bash/u);
	assert.match(unsupported, /npm was not found on PATH/u);
	assert.match(unsupported, /Pinned Pi 0\.84\.2 does not match loaded runtime 0\.85\.0/u);
	assert.match(unsupported, /Pi lock status is pending/u);
	assert.match(unsupported, /✗ \d+ problems/u);
});

test("doctor reports a Pi runtime load failure as action required", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-pi-fail-"));
	rmSync(root, { recursive: true, force: true });
	const report = createDoctorReport({
		metadata: metadata(),
		paths: paths(root),
		profile: { id: "core", source: "default" },
		piRuntimeVersion: "unavailable",
		piRuntimeDiagnostic: "Cannot find module '@earendil-works/pi-coding-agent'",
		executable: "/opt/jouzu/node_modules/jouzu/dist/cli.js",
		env: { HOME: "/home/user" },
		platform: "linux",
		commandPaths: { git: "/usr/bin/git", bash: "/usr/bin/bash", npm: "/usr/bin/npm" },
	});
	assert.equal(report.healthy, false);
	assert.match(flat(render(report)), /Pi runtime could not be loaded: Cannot find module/u);
	assert.match(flat(render(report)), /✗ \d+ problem/u);
	assert.equal(rmSync(root, { recursive: true, force: true }), undefined);
});

test("doctor reports a Pi version mismatch as action required", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-pi-version-"));
	rmSync(root, { recursive: true, force: true });
	const report = createDoctorReport({
		metadata: metadata(),
		paths: paths(root),
		profile: { id: "core", source: "default" },
		piRuntimeVersion: "0.85.0",
		executable: "/opt/jouzu/node_modules/jouzu/dist/cli.js",
		env: { HOME: "/home/user" },
		platform: "linux",
		commandPaths: { git: "/usr/bin/git", bash: "/usr/bin/bash", npm: "/usr/bin/npm" },
	});
	assert.equal(report.healthy, false);
	assert.match(flat(render(report)), /Pinned Pi 0\.84\.2 does not match loaded runtime 0\.85\.0/u);
	assert.match(flat(render(report)), /✗ \d+ problem/u);
	assert.equal(rmSync(root, { recursive: true, force: true }), undefined);
});

test("doctor reports degraded optional extensions and disabled tools as action required", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-optional-extension-"));
	try {
		const report = createDoctorReport({
			...healthyContext(root),
			releaseExtensionStatus: {
				manifest: { schemaVersion: 1, packages: [], compatibilityDependencies: [], runtimeDependencyRedirects: [] },
				extensionCount: 10,
				skillCount: 2,
				resolvedExtensions: [],
				resolvedExtensionPaths: Array.from({ length: 9 }, (_, index) => `/extension-${index}.js`),
				resolvedSkillPaths: ["/skill-1.md", "/skill-2.md"],
				resolvedPackageRoots: {},
				degradedExtensions: [
					{
						packageName: "fixture-fetch-extension",
						packageVersion: "1.2.3",
						tools: ["web_fetch", "batch_web_fetch"],
						error: "/lib64/libc.so.6: version `GLIBC_2.34' not found",
					},
				],
				errors: [],
			},
		});
		assert.equal(report.healthy, false);
		const degraded = render(report);
		assertField(degraded, "Release-owned extensions", "10 selected; 9 ready; 1 optional unavailable");
		assert.match(flat(degraded), /Optional release extensions are unavailable: fixture-fetch-extension@1\.2\.3/u);
		assert.match(flat(degraded), /disabled tools: web_fetch, batch_web_fetch/u);
		assert.match(flat(degraded), /GLIBC_2\.34/u);
		assert.match(flat(degraded), /rerun `jz doctor`/u);
		assert.ok(report.report.issues.some((issue) => issue.id === "extensions.optionalUnavailable"));
		assert.match(flat(degraded), /✗ \d+ problem/u);
		const ja = loadCatalog("ja");
		const japanese = formatDoctorReport(report.report, {
			colorEnabled: false,
			columns: 120,
			locale: "ja",
			catalog: ja,
		});
		const disabledTools = ja.format(CatalogMessageId.doctorProblemExtensionsDisabledTools, {
			tools: "web_fetch, batch_web_fetch",
		});
		assert.ok(dense(japanese).includes(dense(disabledTools)), "the ja render localizes the disabled-tools fragment");
		assert.ok(
			!flat(japanese).includes("disabled tools"),
			"the ja render localizes the disabled-tools fragment instead of embedding the English one",
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor inspects optional Cua Driver without installing or starting it", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-cua-"));
	try {
		const context = { ...healthyContext(root), platform: "darwin", architecture: "arm64" };
		const report = createDoctorReport(context);
		assertField(render(report), "Optional Cua Driver", "absent");
		assert.equal(report.healthy, true);
		assert.equal(existsSync(join(context.paths.stateDir, "cua-driver-runtime")), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor reports invalid optional Camoufox runtime state as action required", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-camoufox-"));
	try {
		const installRoot = join(root, "state", "camoufox-runtime", "v1.0.0");
		mkdirSync(installRoot, { recursive: true });
		const report = createDoctorReport(healthyContext(root));
		assert.equal(report.healthy, false);
		const camoufox = render(report);
		assertField(camoufox, "Optional Camoufox runtime", "invalid");
		assert.match(flat(camoufox), /The optional Camoufox runtime is invalid/u);
		assert.match(flat(camoufox), /remove that directory and retry a browser tool/u);
		assert.ok(report.report.issues.some((issue) => issue.id === "camoufox.runtimeInvalid"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor reports a leftover profile lock as action required", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-lock-"));
	try {
		const stateDir = join(root, "state");
		mkdirSync(stateDir, { recursive: true });
		const lock = join(stateDir, "profile.lock");
		writeFileSync(lock, "");
		const past = new Date(Date.now() - 31 * 60 * 1000);
		utimesSync(lock, past, past);
		const report = createDoctorReport({
			metadata: metadata(),
			paths: paths(root),
			profile: { id: "core", source: "default" },
			piRuntimeVersion: "0.84.2",
			executable: "/opt/jouzu/node_modules/jouzu/dist/cli.js",
			env: { HOME: "/home/user" },
			platform: "linux",
			commandPaths: { git: "/usr/bin/git", bash: "/usr/bin/bash", npm: "/usr/bin/npm" },
		});
		assert.equal(report.healthy, false);
		const locked = render(report);
		assert.match(flat(locked), /Profile lock owner unknown \(/u);
		assert.match(flat(locked), /leftover state lock blocks Jouzu operations/u);
		assert.match(flat(locked), /✗ \d+ problem/u);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor maps every updater install channel to user-facing text", () => {
	const cases = [
		["global-npm", "global npm install"],
		["local-npm", "local npm install"],
		["ephemeral-npx", "npx install"],
		["source", "source checkout"],
		["other", "other"],
	];
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-channel-"));
	rmSync(root, { recursive: true, force: true });
	for (const [channel, expected] of cases) {
		const report = createDoctorReport({
			metadata: metadata(),
			paths: paths(root),
			profile: { id: "core", source: "default" },
			piRuntimeVersion: "0.84.2",
			executable: "/any/executable",
			env: { HOME: "/home/user" },
			platform: "linux",
			commandPaths: { git: "/usr/bin/git", bash: "/usr/bin/bash", npm: "/usr/bin/npm" },
			updateStatus: {
				policy: "off",
				installChannel: channel,
				startupEligible: false,
				state: {
					schemaVersion: 1,
					policy: "off",
					channel: "latest",
					lastCheckedAt: null,
					nextCheckAt: null,
					lastResult: "never",
					installedVersion: "0.1.0",
					latestVersion: null,
					latestIntegrity: null,
					previousVersion: null,
					lastUpdatedAt: null,
					lastErrorCode: null,
				},
			},
		});
		assertField(render(report), "Install channel", expected);
	}
	assert.equal(rmSync(root, { recursive: true, force: true }), undefined);
});

function healthyContext(root) {
	return {
		metadata: metadata(),
		paths: paths(root),
		profile: { id: "core", source: "default" },
		piRuntimeVersion: "0.84.2",
		executable: "/opt/jouzu/dist/cli.js",
		env: { HOME: root },
		platform: "linux",
		architecture: "x64",
		nodeVersion: "v22.19.0",
		locale: "en-US",
		uiLocale: { requested: "auto", effective: "en", source: "builtin" },
		commandPaths: { git: "/usr/bin/git", bash: "/usr/bin/bash", npm: "/usr/bin/npm" },
	};
}

test("doctor exposes a structured report whose text rendering matches it", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-report-"));
	try {
		const result = createDoctorReport(healthyContext(root));
		const report = result.report;

		assert.equal(report.schemaVersion, 1);
		assert.equal(report.experimental, true);
		assert.equal(report.healthy, result.healthy);
		assert.ok(report.fields.length > 30, "the report carries every observed field");

		// Experimental schema 1 still requires unique machine keys within one report.
		const ids = report.fields.map((field) => field.id);
		assert.equal(new Set(ids).size, ids.length, "field identifiers are unique");
		for (const required of [
			"jouzu.version",
			"pi.runtime",
			"camoufox.runtime",
			"node",
			"git",
			"paths.stateDir",
			"packages.count",
		]) {
			assert.ok(ids.includes(required), `expected a ${required} field`);
		}
		const issueIds = report.issues.map((issue) => issue.id);
		assert.equal(new Set(issueIds).size, issueIds.length, "issue identifiers are unique");

		// The text output is a pure rendering of the report, not a second source of truth.
		assert.equal(formatDoctorReport(report), result.text);

		// Every field appears in the text as its label followed by its value.
		const text = formatDoctorReport(report, RENDER);
		const flattened = flat(text);
		for (const field of report.fields) {
			assert.ok(
				flattened.includes(flat(`${field.label} ${field.value}`)),
				`${field.id} must appear in the text report`,
			);
		}
		assert.match(text, /^Jouzu doctor /u);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor field and issue identifiers are a stable machine contract", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-contract-"));
	try {
		const report = createDoctorReport(healthyContext(root)).report;
		assert.deepEqual(
			report.fields.map((field) => field.id),
			DOCTOR_FIELD_IDS,
		);
		assert.deepEqual(
			report.issues.map((issue) => issue.id),
			DOCTOR_DEFAULT_ISSUE_IDS,
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor issues drive health and the rendered notes block", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-issues-"));
	try {
		const result = createDoctorReport({
			...healthyContext(root),
			piRuntimeVersion: "0.84.1",
			commandPaths: { git: null, bash: "/usr/bin/bash", npm: "/usr/bin/npm" },
		});

		const problems = result.report.issues.filter((issue) => issue.severity === "problem");
		assert.ok(
			problems.some((issue) => issue.id === "git.missing"),
			"a missing Git is reported as a problem",
		);
		assert.ok(
			problems.some((issue) => issue.id === "pi.versionMismatch"),
			"a Pi pin mismatch is reported as a problem",
		);
		assert.equal(result.healthy, false, "any problem makes the report unhealthy");
		const text = formatDoctorReport(result.report, RENDER);
		const flattened = flat(text);
		assert.match(text, /^Notes$/mu);
		assert.match(text, /✗ \d+ problem/u);
		assert.match(text, /^ {3}✗ /mu, "a problem carries the problem marker");
		for (const issue of problems) {
			assert.ok(flattened.includes(flat(issue.message)), `${issue.id} must be listed`);
		}

		const warnings = result.report.issues.filter((issue) => issue.severity === "warning");
		assert.ok(
			warnings.some((issue) => issue.id === "profile.notApplied"),
			"an unapplied profile is a warning, not a problem",
		);
		assert.match(text, /^ {3}⚠ /mu, "a warning carries the warning marker");
		for (const issue of warnings) {
			assert.ok(flattened.includes(flat(issue.message)), `${issue.id} must be listed`);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

const MINIMAL_REPORT = {
	schemaVersion: 1,
	experimental: true,
	healthy: true,
	fields: [{ id: "a", section: "runtime", label: "A", value: "1" }],
	issues: [],
	notes: ["Note text."],
};

test("a report without issues omits the notes block", () => {
	assert.equal(
		formatDoctorReport(MINIMAL_REPORT, { colorEnabled: false, columns: 40 }),
		[
			"Jouzu doctor",
			"",
			"Runtime",
			"   A  1",
			"",
			"   Note text.",
			"",
			"─".repeat(40),
			"✓ 0 problems · ✓ 0 warnings",
			"",
			'   Run "jz doctor --json" for the same',
			'   report as JSON, or "jz catalog',
			'   status" for catalog detail.',
		].join("\n"),
	);
});

test("doctor styling is opt-in and every marker survives without color", () => {
	const plain = formatDoctorReport(MINIMAL_REPORT, { colorEnabled: false, columns: 40 });
	assert.ok(!plain.includes(ESCAPE), "a report without color emits no escape sequences");

	const colored = formatDoctorReport(MINIMAL_REPORT, { colorEnabled: true, colorMode: "16", columns: 40 });
	assert.ok(colored.includes(`${ESCAPE}[1mJouzu doctor${ESCAPE}[22m`), "the command name is bold");
	assert.ok(colored.includes(`${ESCAPE}[32m✓${ESCAPE}[39m 0 problems`), "a clean count is green");
	// Stripping the styling returns the same report, so color adds no meaning of its own.
	assert.equal(stripAnsi(colored), plain);
});

test("renders doctor labels and chrome from the ja catalog", () => {
	const report = {
		...MINIMAL_REPORT,
		fields: [
			{ id: "jouzu.version", section: "runtime", label: "Jouzu version", value: "0.1.0" },
			{ id: "a", section: "runtime", label: "A", value: "1" },
		],
	};
	const text = formatDoctorReport(report, {
		colorEnabled: false,
		columns: 100,
		locale: "ja",
		catalog: loadCatalog("ja"),
	});
	assert.match(text, /Jouzu 診断/u);
	assert.match(text, /実行環境/u);
	assert.match(text, /Jouzu バージョン/u);
	// A field with no mapped catalog ID keeps the label the report carries.
	assert.match(text, /A {2,}1/u);
	assert.match(text, /`jz doctor --json`/u);
});

test("doctor warning text renders from the ja catalog while the report stays English", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-warning-ja-"));
	try {
		const result = createDoctorReport(healthyContext(root));
		const provider = result.report.issues.find((issue) => issue.id === "provider.unconfigured");
		assert.ok(provider, "the unconfigured-provider warning is present");
		assert.equal(
			provider.message,
			"No obvious provider credential or custom model configuration was found; use /login or provider environment variables",
			"the machine report keeps the English message",
		);
		const japanese = formatDoctorReport(result.report, {
			colorEnabled: false,
			columns: 100,
			locale: "ja",
			catalog: loadCatalog("ja"),
		});
		assert.match(flat(japanese), /プロバイダーの資格情報、カスタムモデル設定が見つかりませんでした/u);
		assert.ok(!japanese.includes("No obvious provider"), "the ja render does not fall back to the English message");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor catalog warnings render their embedded gap text from the ja catalog", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-catalog-ja-"));
	rmSync(root, { recursive: true, force: true });
	try {
		const result = createDoctorReport({
			...healthyContext(root),
			catalogSources: [
				{
					sourceId: "codex-pool",
					label: "codex-pool",
					offerings: 2,
					thinkingLevelGaps: [],
					registrationGaps: [{ providerId: "p", modelId: "m", missing: ["textModality"] }],
				},
			],
		});
		const registration = result.report.issues.find((issue) => issue.id === "catalog.registration.codex-pool");
		assert.ok(registration, "the catalog registration warning is present");
		// The machine report keeps the English fragments the old code built inline.
		assert.match(registration.message, /1 of 2 offerings carry the fields a new model needs/u);
		assert.match(registration.message, /An offering for a model Pi does not already provide is dropped/u);
		const ja = loadCatalog("ja");
		const japanese = formatDoctorReport(result.report, {
			colorEnabled: false,
			columns: 100,
			locale: "ja",
			catalog: ja,
		});
		const expected = ja.format(CatalogMessageId.doctorWarningCatalogRegistration, {
			complete: 1,
			total: 2,
			gaps: describeCatalogRegistrationGaps([{ providerId: "p", modelId: "m", missing: ["textModality"] }], ja),
			effect: describeCatalogRegistrationEffect(ja),
			sourceId: "codex-pool",
		});
		assert.ok(dense(japanese).includes(dense(expected)), "the warning renders from the ja catalog");
		assert.ok(!japanese.includes("offerings carry the fields"), "the ja render does not embed the English fragments");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("doctor migrates the settings.json package warnings through the catalog", () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-doctor-packages-"));
	try {
		mkdirSync(join(root, "agent"), { recursive: true });
		writeFileSync(join(root, "agent", "settings.json"), JSON.stringify({ packages: "not-an-array" }));
		const result = createDoctorReport(healthyContext(root));
		const issue = result.report.issues.find((candidate) => candidate.id === "packages.invalid");
		assert.ok(issue, "the invalid-packages warning is present");
		assert.equal(issue.message, "settings.json packages is not an array");
		const japanese = formatDoctorReport(result.report, {
			colorEnabled: false,
			columns: 100,
			locale: "ja",
			catalog: loadCatalog("ja"),
		});
		assert.match(flat(japanese), /settings.json の packages が配列ではありません/u);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("lock field values render from the catalog in both locales", () => {
	const states = [
		[{ exists: false, status: "free", ageMs: null }, "free", "空き"],
		[
			{ exists: true, status: "held-live", ageMs: 12_000 },
			"held by a live process (12s)",
			"実行中のプロセスが保持しています（12s）",
		],
		[
			{ exists: true, status: "held-dead", ageMs: 12_000 },
			"left by a dead process (12s; recoverable after 30m 0s)",
			"終了したプロセスが残しています（12s、30m 0s 後に回復可能）",
		],
		[
			{ exists: true, status: "owner-unknown", ageMs: 12_000 },
			"owner unknown (12s; recoverable after 30m 0s)",
			"所有者を特定できません（12s、30m 0s 後に回復可能）",
		],
		[
			{ exists: true, status: "unreadable", ageMs: null },
			"unreadable (lock inspection failed)",
			"読み取れません（ロックの検査に失敗しました）",
		],
		[
			{ exists: true, status: "invalid", ageMs: null },
			"invalid (not a regular lock file)",
			"無効です（通常のロックファイルではありません）",
		],
	];
	const japaneseCatalog = loadCatalog("ja");
	for (const [inspection, english, japanese] of states) {
		const ref = stateLockValue(inspection, STATE_LOCK_STALE_MS);
		assert.equal(catalogMessageText(defaultCatalog(), ref), english, `${inspection.status} in en`);
		assert.equal(catalogMessageText(japaneseCatalog, ref), japanese, `${inspection.status} in ja`);
		assert.doesNotMatch(japanese, /[A-Za-z]{3,}/u, `${inspection.status} keeps an English word`);
	}
});
