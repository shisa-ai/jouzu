import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
	CatalogSourceError,
	CatalogSourceStore,
	catalogEndpointCandidates,
	catalogInsecureTransportWarning,
	catalogSourceConflict,
	catalogSourceCredentialAvailable,
	catalogSourceCredentialState,
	discoverCatalogEndpoint,
	getCatalogSourceToken,
	loadCatalogSourceRegistry,
	loadCatalogSourceTokens,
	removeCatalogSourceToken,
	resolveCatalogBearer,
	resolveCatalogSources,
	SHISA_API_CATALOG_SOURCE,
	setCatalogSourceToken,
} from "../dist/catalog-sources.js";
import { MODEL_CATALOG_MAX_BYTES } from "../dist/model-catalog.js";
import { resolveJouzuPaths } from "../dist/paths.js";
import { newShisaInstallId, shisaLinkStatePath, writeShisaLinkState } from "../dist/shisa-link/state.js";

const fixture = JSON.parse(
	readFileSync(join(import.meta.dirname, "..", "catalog", "fixtures", "account-snapshot-v1.json"), "utf8"),
);

function setup() {
	const root = mkdtempSync(join(tmpdir(), "jouzu-catalog-sources-"));
	const paths = resolveJouzuPaths({ homeOverride: join(root, "jouzu") });
	return { root, paths, registryPath: join(paths.configDir, "catalogs.json") };
}

function response(
	document = fixture,
	status = 200,
	contentType = "application/vnd.jouzu.model-catalog+json; version=1",
) {
	return new Response(status === 204 ? null : JSON.stringify(document), {
		status,
		headers: { "Content-Type": contentType },
	});
}

test("catalog source store persists labels and credential references without bearer values", () => {
	const { root, paths, registryPath } = setup();
	try {
		const store = new CatalogSourceStore(paths, { env: { SHISA_CATALOG_TOKEN: "must-not-be-written" } });
		const source = store.add({
			label: "Office pool 上手",
			url: "http://127.0.0.1:8989/v1/jouzu/model-catalog",
			auth: { type: "bearer", credentialRef: "env:SHISA_CATALOG_TOKEN" },
		});
		assert.equal(source.id, "office-pool");
		assert.equal(source.label, "Office pool 上手");
		assert.equal(source.enabled, true);
		assert.equal(loadCatalogSourceRegistry(paths).sources[0].label, "Office pool 上手");
		const bytes = readFileSync(registryPath, "utf8");
		assert.doesNotMatch(bytes, /must-not-be-written/u);
		assert.equal(JSON.parse(bytes).schemaVersion, 1);

		assert.equal(store.setEnabled(source.id, false).enabled, false);
		assert.deepEqual(
			resolveCatalogSources(paths, {}).map((candidate) => candidate.id),
			["shisa-api"],
		);
		assert.equal(store.setEnabled(source.id, true).enabled, true);
		assert.equal(store.remove(source.id).id, source.id);
		assert.deepEqual(loadCatalogSourceRegistry(paths).sources, []);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("single-source environment setup migrates only when no registry exists", () => {
	const { root, paths } = setup();
	try {
		const env = {
			JOUZU_MODEL_CATALOG_URL: "https://catalog.example/v1/jouzu/model-catalog",
			JOUZU_MODEL_CATALOG_TOKEN: "secret",
		};
		const migrated = resolveCatalogSources(paths, env, { includeDisabled: true });
		assert.deepEqual(
			migrated.map((source) => source.id),
			["shisa-api", "default"],
		);
		assert.deepEqual(migrated[1], {
			id: "default",
			label: "Environment catalog",
			url: "https://catalog.example/v1/jouzu/model-catalog",
			enabled: true,
			auth: { type: "bearer", credentialRef: "env:JOUZU_MODEL_CATALOG_TOKEN" },
		});

		new CatalogSourceStore(paths, { env }).add({
			label: "Community",
			url: "https://community.example/v1/jouzu/model-catalog",
			auth: { type: "none" },
		});
		assert.deepEqual(
			resolveCatalogSources(paths, env, { includeDisabled: true }).map((source) => source.id),
			["shisa-api", "default", "community"],
		);
		// The code-owned built-in is never materialized into the user registry.
		assert.deepEqual(
			loadCatalogSourceRegistry(paths).sources.map((source) => source.id),
			["default", "community"],
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("built-in Shisa API source resolves without a registry and never stores the key", () => {
	const { root, paths, registryPath } = setup();
	try {
		const resolved = resolveCatalogSources(paths, {});
		assert.deepEqual(resolved, [
			{
				id: "shisa-api",
				label: "Shisa API",
				url: "https://api.shisa.ai/v1/jouzu/model-catalog",
				enabled: true,
				auth: { type: "bearer", credentialRef: "env:SHISA_API_KEY" },
			},
		]);
		// Resolution is pure: no registry or overrides file is written.
		assert.equal(existsSync(registryPath), false);
		assert.equal(existsSync(join(paths.configDir, "catalog-overrides.json")), false);
		// A missing key fails before any request can be constructed.
		assert.throws(() => resolveCatalogBearer(resolved[0], {}), /SHISA_API_KEY is not set/u);
		assert.equal(resolveCatalogBearer(resolved[0], { SHISA_API_KEY: "sk-test" }), "sk-test");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a matching manual registration supersedes the built-in descriptor", () => {
	const { root, paths } = setup();
	try {
		const store = new CatalogSourceStore(paths, { env: {} });
		const manual = store.add({
			id: "shisa",
			label: "My Shisa",
			url: "https://api.shisa.ai/v1/jouzu/model-catalog",
			auth: { type: "bearer", credentialRef: "env:SHISA_API_KEY" },
		});
		store.setEnabled(manual.id, false);
		const resolved = resolveCatalogSources(paths, {}, { includeDisabled: true });
		assert.deepEqual(
			resolved.map((source) => source.id),
			["shisa"],
		);
		assert.equal(resolved[0].label, "My Shisa");
		assert.equal(resolved[0].enabled, false);
		assert.equal(catalogSourceConflict(resolved[0]), undefined);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a conflicting registry entry claims the reserved id and blocks the built-in source", () => {
	const { root, paths, registryPath } = setup();
	try {
		// The store suffixes colliding adds, so a conflict only arrives through a
		// hand-edited registry file.
		mkdirSync(paths.configDir, { recursive: true });
		writeFileSync(
			registryPath,
			`${JSON.stringify({
				schemaVersion: 1,
				sources: [
					{
						id: "shisa-api",
						label: "Elsewhere",
						url: "https://catalog.example/v1/jouzu/model-catalog",
						enabled: true,
						auth: { type: "none" },
					},
				],
			})}\n`,
		);
		const resolved = resolveCatalogSources(paths, {}, { includeDisabled: true });
		assert.deepEqual(
			resolved.map((source) => source.id),
			["shisa-api"],
		);
		assert.equal(resolved[0].url, "https://catalog.example/v1/jouzu/model-catalog");
		assert.match(catalogSourceConflict(resolved[0]) ?? "", /reserved for the built-in Shisa API catalog/u);
		assert.equal(catalogSourceConflict(resolved[0])?.includes("catalog.example"), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("disabling the code-owned built-in writes only an override and re-enabling removes it", () => {
	const { root, paths, registryPath } = setup();
	try {
		const overridesPath = join(paths.configDir, "catalog-overrides.json");
		const store = new CatalogSourceStore(paths, { env: {} });
		const builtin = store.list().find((source) => source.id === "shisa-api");
		assert.equal(store.isCodeOwned(builtin), true);

		const disabled = store.setEnabled("shisa-api", false);
		assert.equal(disabled.enabled, false);
		assert.equal(existsSync(registryPath), false);
		const bytes = readFileSync(overridesPath, "utf8");
		assert.deepEqual(JSON.parse(bytes), { schemaVersion: 1, overrides: { "shisa-api": { enabled: false } } });
		assert.doesNotMatch(bytes, /SHISA_API_KEY|sk-/u);
		assert.equal(
			resolveCatalogSources(paths, {}).some((source) => source.id === "shisa-api"),
			false,
		);
		assert.equal(resolveCatalogSources(paths, {}, { includeDisabled: true })[0].enabled, false);

		store.setEnabled("shisa-api", true);
		assert.equal(existsSync(overridesPath), false);
		assert.equal(resolveCatalogSources(paths, {})[0].id, "shisa-api");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("the code-owned built-in cannot be edited or removed", () => {
	const { root, paths } = setup();
	try {
		const store = new CatalogSourceStore(paths, { env: {} });
		assert.throws(
			() => store.update("shisa-api", { label: "x", url: "https://example.test/catalog", auth: { type: "none" } }),
			/can only be enabled or disabled/u,
		);
		assert.throws(() => store.remove("shisa-api"), /can only be enabled or disabled/u);
		// A label colliding with the reserved id gets a suffixed id instead.
		const added = store.add({
			label: "Shisa API",
			url: "https://community.example/v1/jouzu/model-catalog",
			auth: { type: "none" },
		});
		assert.equal(added.id, "shisa-api-2");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("catalog overrides reject unsafe files", () => {
	const { root, paths } = setup();
	try {
		const overridesPath = join(paths.configDir, "catalog-overrides.json");
		mkdirSync(paths.configDir, { recursive: true });
		writeFileSync(overridesPath, '{"schemaVersion":1,"overrides":[]}');
		assert.throws(() => resolveCatalogSources(paths, {}), /overrides object/u);
		writeFileSync(overridesPath, '{"schemaVersion":1,"overrides":{"shisa-api":{"enabled":"no"}}}');
		assert.throws(() => resolveCatalogSources(paths, {}), /enabled must be boolean/u);
		writeFileSync(overridesPath, '{"schemaVersion":1,"overrides":{"shisa-api":{"url":"https://x.test"}}}');
		assert.throws(() => resolveCatalogSources(paths, {}), /unknown field/u);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("endpoint candidates preserve exact URLs and complete host or partial v1 inputs", () => {
	assert.deepEqual(catalogEndpointCandidates("http://127.0.0.1:8989"), [
		"http://127.0.0.1:8989/",
		"http://127.0.0.1:8989/v1/jouzu/model-catalog",
	]);
	assert.deepEqual(catalogEndpointCandidates("127.0.0.1:8989/v1"), [
		"http://127.0.0.1:8989/v1",
		"http://127.0.0.1:8989/v1/jouzu/model-catalog",
	]);
	assert.deepEqual(catalogEndpointCandidates("catalog.example/custom"), [
		"https://catalog.example/custom",
		"https://catalog.example/custom/v1/jouzu/model-catalog",
	]);
	assert.deepEqual(catalogEndpointCandidates("https://catalog.example/exact.json"), [
		"https://catalog.example/exact.json",
		"https://catalog.example/exact.json/v1/jouzu/model-catalog",
	]);
});

test("endpoint discovery tries exact then conventional path with source-scoped bearer auth", async () => {
	const calls = [];
	const result = await discoverCatalogEndpoint("127.0.0.1:8989", {
		auth: { type: "bearer", credentialRef: "env:POOL_TOKEN" },
		env: { POOL_TOKEN: "fixture-token" },
		fetch: async (url, init) => {
			calls.push({ url: String(url), headers: new Headers(init.headers), redirect: init.redirect });
			return calls.length === 1 ? response({}, 200, "text/html") : response();
		},
	});
	assert.equal(result.url, "http://127.0.0.1:8989/v1/jouzu/model-catalog");
	assert.equal(result.document.catalogId, fixture.catalogId);
	assert.equal(calls.length, 2);
	assert.equal(calls[0].headers.get("authorization"), "Bearer fixture-token");
	assert.equal(calls[1].redirect, "error");
});

test("discovery releases rejected responses before requesting the fallback", async () => {
	for (const [status, type, length] of [
		[503, "text/plain", 1],
		[200, "text/plain", 1],
		[200, "application/vnd.jouzu.model-catalog+json; version=1", MODEL_CATALOG_MAX_BYTES + 1],
	]) {
		let firstSignal;
		let released = false;
		await discoverCatalogEndpoint("https://catalog.example/custom", {
			auth: { type: "none" },
			fetch: async (_, { signal }) => {
				if (firstSignal) {
					released = firstSignal.aborted;
					return response();
				}
				firstSignal = signal;
				return new Response(new ReadableStream(), {
					status,
					headers: { "Content-Type": type, "Content-Length": String(length) },
				});
			},
		});
		assert.equal(released, true, `${status} ${type} ${length}`);
	}
});

test("endpoint discovery cancels an oversized stream before trying the conventional path", async () => {
	let calls = 0;
	let pulls = 0;
	let cancelled = false;
	const result = await discoverCatalogEndpoint("https://catalog.example/custom", {
		auth: { type: "none" },
		fetch: async () => {
			calls += 1;
			if (calls > 1) return response();
			const body = new ReadableStream({
				pull(controller) {
					if (pulls < 20) controller.enqueue(new Uint8Array(MODEL_CATALOG_MAX_BYTES / 16));
					else controller.close();
					pulls += 1;
				},
				cancel() {
					cancelled = true;
				},
			});
			return new Response(body, {
				status: 200,
				headers: {
					"Content-Type": "application/vnd.jouzu.model-catalog+json; version=1",
					"Content-Length": "1",
				},
			});
		},
	});
	assert.equal(result.url, "https://catalog.example/custom/v1/jouzu/model-catalog");
	assert.equal(calls, 2);
	assert.equal(cancelled, true);
	assert.ok(pulls < 20);
});

test("endpoint discovery honors cancellation before and during candidate requests", async () => {
	const alreadyCanceled = new AbortController();
	alreadyCanceled.abort();
	let calls = 0;
	await assert.rejects(
		discoverCatalogEndpoint("https://catalog.example/custom", {
			auth: { type: "none" },
			signal: alreadyCanceled.signal,
			fetch: async () => {
				calls += 1;
				throw new Error("must not fetch");
			},
		}),
		/canceled/u,
	);
	assert.equal(calls, 0);

	const canceledDuringFetch = new AbortController();
	await assert.rejects(
		discoverCatalogEndpoint("https://catalog.example/custom", {
			auth: { type: "none" },
			signal: canceledDuringFetch.signal,
			fetch: async () => {
				calls += 1;
				canceledDuringFetch.abort();
				throw new DOMException("canceled", "AbortError");
			},
		}),
		/canceled/u,
	);
	assert.equal(calls, 1);
});

test("endpoint discovery explains missing and rejected bearer credentials", async () => {
	await assert.rejects(
		discoverCatalogEndpoint("127.0.0.1:8989", {
			auth: { type: "bearer", credentialRef: "env:POOL_TOKEN" },
			env: {},
			fetch: async () => response({}, 401),
		}),
		(error) => {
			assert.match(error.message, /POOL_TOKEN is not set in this Jouzu process/u);
			assert.match(error.message, /Export it before starting Jouzu/u);
			return true;
		},
	);

	await assert.rejects(
		discoverCatalogEndpoint("127.0.0.1:8989", {
			auth: { type: "bearer", credentialRef: "env:POOL_TOKEN" },
			env: { POOL_TOKEN: "rejected-token" },
			fetch: async () => response({}, 401),
		}),
		(error) => {
			assert.match(error.message, /Catalog authentication failed \(HTTP 401\)/u);
			assert.match(error.message, /POOL_TOKEN/u);
			assert.doesNotMatch(error.message, /rejected-token/u);
			return true;
		},
	);
});

test("endpoint discovery preserves safe nested transport codes without exposing bearer values", async () => {
	await assert.rejects(
		discoverCatalogEndpoint("https://catalog.example/custom", {
			auth: { type: "bearer", credentialRef: "env:POOL_TOKEN" },
			env: { POOL_TOKEN: "fixture-secret" },
			fetch: async () => {
				throw new TypeError("fetch failed fixture-secret", {
					cause: Object.assign(new Error("private details fixture-secret"), { code: "SELF_SIGNED_CERT_IN_CHAIN" }),
				});
			},
		}),
		(error) => {
			assert.match(error.message, /SELF_SIGNED_CERT_IN_CHAIN/u);
			assert.match(error.message, /trusted certificates/u);
			assert.doesNotMatch(error.message, /fixture-secret|private details/u);
			return true;
		},
	);
});

test("catalog registry rejects unsafe files, labels, sources, and credential references", () => {
	const { root, paths, registryPath } = setup();
	try {
		mkdirSync(paths.configDir, { recursive: true });
		writeFileSync(registryPath, '{"schemaVersion":1,"sources":[],"sources":[]}');
		assert.throws(() => loadCatalogSourceRegistry(paths), /duplicate object key/u);
		writeFileSync(registryPath, '{"schemaVersion":1,"sources":[]}');
		const target = join(root, "target.json");
		writeFileSync(target, '{"schemaVersion":1,"sources":[]}');
		rmSync(registryPath);
		symlinkSync(target, registryPath);
		assert.throws(() => loadCatalogSourceRegistry(paths), /regular file/u);
		rmSync(registryPath);

		const store = new CatalogSourceStore(paths);
		assert.throws(
			() => store.add({ label: "bad\u001b", url: "https://example.test/catalog", auth: { type: "none" } }),
			CatalogSourceError,
		);
		assert.throws(
			() =>
				store.add({
					label: "Bad auth",
					url: "https://example.test/catalog",
					auth: { type: "bearer", credentialRef: "literal-secret" },
				}),
			/environment credential reference/u,
		);
		const cleartext = store.add({ label: "Cleartext", url: "http://example.test/catalog", auth: { type: "none" } });
		assert.equal(cleartext.url, "http://example.test/catalog");
		assert.match(catalogInsecureTransportWarning(cleartext.url), /plain text/u);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("source URL validation rejects credentials, queries, and fragments", () => {
	for (const url of [
		"https://user:pass@example.test/catalog",
		"https://example.test/catalog?q=1",
		"https://example.test/catalog#part",
	]) {
		assert.throws(() => catalogEndpointCandidates(url), /credentials|query|fragment/);
	}
	assert.equal(catalogEndpointCandidates("http://localhost:8080/catalog")[0], "http://localhost:8080/catalog");
});

test("plain HTTP is allowed but flagged as an insecure transport", () => {
	assert.equal(catalogInsecureTransportWarning("https://example.test/catalog"), undefined);
	assert.equal(catalogInsecureTransportWarning("http://localhost:8080/catalog"), undefined);
	assert.equal(catalogInsecureTransportWarning("http://127.0.0.1:8989/v1/jouzu/model-catalog"), undefined);
	assert.match(catalogInsecureTransportWarning("http://example.test/catalog"), /plain text/u);
	assert.match(catalogInsecureTransportWarning("http://192.168.1.10:8080/v1/jouzu/model-catalog"), /plain text/u);
	assert.equal(catalogInsecureTransportWarning("not a url"), undefined);
});

test("saved tokens live in a private store and never in the registry", () => {
	const { root, paths } = setup();
	try {
		const store = new CatalogSourceStore(paths, { env: {} });
		const source = store.add({
			label: "Office pool",
			url: "https://catalog.example/v1/jouzu/model-catalog",
			auth: { type: "bearer", credentialRef: "env:OFFICE_POOL_TOKEN" },
		});
		const credentialsPath = join(paths.configDir, "catalog-credentials.json");
		assert.equal(existsSync(credentialsPath), false);

		setCatalogSourceToken(paths, source.id, "  sk-office-secret  ");
		assert.equal(getCatalogSourceToken(paths, source.id), "sk-office-secret");
		const bytes = readFileSync(credentialsPath, "utf8");
		assert.match(bytes, /sk-office-secret/u);
		assert.doesNotMatch(readFileSync(join(paths.configDir, "catalogs.json"), "utf8"), /sk-office-secret/u);
		assert.equal(JSON.parse(bytes).schemaVersion, 1);

		// Update, remove, and the empty store deletes its own file.
		setCatalogSourceToken(paths, source.id, "sk-rotated");
		assert.equal(getCatalogSourceToken(paths, source.id), "sk-rotated");
		removeCatalogSourceToken(paths, source.id);
		assert.equal(getCatalogSourceToken(paths, source.id), undefined);
		assert.equal(existsSync(credentialsPath), false);

		assert.throws(() => setCatalogSourceToken(paths, source.id, "no\nnewlines"), CatalogSourceError);
		assert.throws(() => setCatalogSourceToken(paths, source.id, " ".repeat(10)), CatalogSourceError);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("bearer resolution prefers the environment over a saved token", () => {
	const { root, paths } = setup();
	try {
		const store = new CatalogSourceStore(paths, { env: {} });
		const source = store.add({
			label: "Office pool",
			url: "https://catalog.example/v1/jouzu/model-catalog",
			auth: { type: "bearer", credentialRef: "env:OFFICE_POOL_TOKEN" },
		});
		assert.throws(() => resolveCatalogBearer(source, {}, paths), /OFFICE_POOL_TOKEN is not set/u);
		assert.equal(catalogSourceCredentialAvailable(source, {}, paths), false);
		assert.deepEqual(catalogSourceCredentialState(source, {}, paths), {
			name: "OFFICE_POOL_TOKEN",
			envSet: false,
			stored: false,
		});

		setCatalogSourceToken(paths, source.id, "sk-saved");
		assert.equal(resolveCatalogBearer(source, {}, paths), "sk-saved");
		assert.equal(catalogSourceCredentialAvailable(source, {}, paths), true);
		assert.deepEqual(catalogSourceCredentialState(source, {}, paths), {
			name: "OFFICE_POOL_TOKEN",
			envSet: false,
			stored: true,
		});

		// The environment overrides the saved token.
		assert.equal(resolveCatalogBearer(source, { OFFICE_POOL_TOKEN: "sk-env" }, paths), "sk-env");
		// Without paths, only the environment is consulted.
		assert.equal(resolveCatalogBearer(source, { OFFICE_POOL_TOKEN: "sk-env" }), "sk-env");
		assert.throws(() => resolveCatalogBearer(source, {}), /OFFICE_POOL_TOKEN is not set/u);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("removing a source or dropping bearer auth removes its saved token", () => {
	const { root, paths } = setup();
	try {
		const store = new CatalogSourceStore(paths, { env: {} });
		const source = store.add({
			label: "Office pool",
			url: "https://catalog.example/v1/jouzu/model-catalog",
			auth: { type: "bearer", credentialRef: "env:OFFICE_POOL_TOKEN" },
		});
		setCatalogSourceToken(paths, source.id, "sk-saved");
		assert.equal(Object.keys(loadCatalogSourceTokens(paths)).length, 1);

		store.update(source.id, {
			label: "Office pool",
			url: "https://catalog.example/v1/jouzu/model-catalog",
			auth: { type: "none" },
		});
		assert.equal(getCatalogSourceToken(paths, source.id), undefined);
		assert.equal(existsSync(join(paths.configDir, "catalog-credentials.json")), false);

		setCatalogSourceToken(paths, source.id, "sk-saved-again");
		store.remove(source.id);
		assert.equal(Object.keys(loadCatalogSourceTokens(paths)).length, 0);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("Shisa catalog follows the sign-in's catalog URL only when the sign-in is the credential", async () => {
	const { root, paths } = setup();
	try {
		mkdirSync(paths.agentDir, { recursive: true });
		const login = { type: "oauth", access: "sk-login-fixture", refresh: "", expires: Number.MAX_SAFE_INTEGER };
		writeFileSync(join(paths.agentDir, "auth.json"), JSON.stringify({ shisa: login }), { mode: 0o600 });
		const link = async (modelCatalogUrl) =>
			writeShisaLinkState(
				shisaLinkStatePath(paths),
				{
					install_id: newShisaInstallId(),
					authorization_id: "authorization",
					api_key_uuid: "key",
					org: { id: "org", name: "Example Org", slug: "example" },
					endpoints: {
						openai_base_url: "https://staging.example.test/openai/v1",
						model_catalog_url: modelCatalogUrl,
						asr_realtime_url: "wss://staging.example.test/ws/asr/realtime",
					},
					link_token: "link-secret",
					acked: true,
				},
				paths.stateDir,
			);
		const builtin = (env = {}) => resolveCatalogSources(paths, env).find((source) => source.id === "shisa-api");

		assert.equal(builtin().url, SHISA_API_CATALOG_SOURCE.url, "no sign-in keeps the default URL");

		const staging = "https://staging.example.test/v1/jouzu/model-catalog";
		await link(staging);
		const source = builtin();
		assert.equal(source.url, staging);
		assert.equal(catalogSourceConflict(source, undefined, paths), undefined);
		assert.equal(resolveCatalogBearer(source, {}, paths), login.access);
		assert.equal(catalogSourceCredentialState(source, {}, paths).login, true);
		assert.throws(
			() => resolveCatalogBearer({ ...source, url: "https://unrelated.example/v1/jouzu/model-catalog" }, {}, paths),
			/not set/,
			"the sign-in token is sent only to the signed-in catalog URL",
		);

		assert.equal(builtin({ SHISA_API_KEY: "sk-env-fixture" }).url, SHISA_API_CATALOG_SOURCE.url);
		setCatalogSourceToken(paths, "shisa-api", "sk-catalog-fixture");
		assert.equal(builtin().url, SHISA_API_CATALOG_SOURCE.url, "a saved catalog token keeps the default URL");
		removeCatalogSourceToken(paths, "shisa-api");

		for (const unsafe of [
			"http://staging.example.test/v1/jouzu/model-catalog",
			"https://user:pass@staging.example.test/v1/jouzu/model-catalog",
			"https://staging.example.test/v1/jouzu/model-catalog?x=1",
			"ftp://staging.example.test/v1/jouzu/model-catalog",
		]) {
			await link(unsafe);
			assert.equal(builtin().url, SHISA_API_CATALOG_SOURCE.url, unsafe);
		}
		await link("http://127.0.0.1:8788/v1/jouzu/model-catalog");
		assert.equal(builtin().url, "http://127.0.0.1:8788/v1/jouzu/model-catalog", "local development gateway");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("Shisa catalog uses saved login after explicit credentials, without sharing it with other endpoints", () => {
	const { root, paths } = setup();
	try {
		mkdirSync(paths.agentDir, { recursive: true });
		const authPath = join(paths.agentDir, "auth.json");
		const save = (credential) => writeFileSync(authPath, JSON.stringify({ shisa: credential }), { mode: 0o600 });
		const source = SHISA_API_CATALOG_SOURCE;
		const login = { type: "oauth", access: "sk-login-fixture", refresh: "", expires: Number.MAX_SAFE_INTEGER };
		save(login);
		assert.equal(resolveCatalogBearer(source, {}, paths), login.access);
		assert.equal(catalogSourceCredentialAvailable(source, {}, paths), true);
		assert.equal(catalogSourceCredentialState(source, {}, paths).login, true);
		setCatalogSourceToken(paths, source.id, "sk-catalog-fixture");
		assert.equal(resolveCatalogBearer(source, {}, paths), "sk-catalog-fixture");
		assert.equal(resolveCatalogBearer(source, { SHISA_API_KEY: "sk-env-fixture" }, paths), "sk-env-fixture");
		removeCatalogSourceToken(paths, source.id);
		for (const other of [
			{ ...source, url: "https://unrelated.example/catalog" },
			{ ...source, url: `${source.url}?copy=1` },
			{ ...source, auth: { type: "bearer", credentialRef: "env:OTHER_KEY" } },
		])
			assert.throws(() => resolveCatalogBearer(other, {}, paths), /not set/);
		for (const invalid of [
			{ ...login, expires: 0 },
			{ ...login, access: "" },
			{ ...login, access: "bad\ntoken" },
			{ type: "oauth" },
		]) {
			save(invalid);
			assert.equal(catalogSourceCredentialAvailable(source, {}, paths), false);
			assert.throws(() => resolveCatalogBearer(source, {}, paths), /not set/);
		}
		save(login);
		assert.equal(resolveCatalogBearer(source, {}, paths), login.access);
		writeFileSync(authPath, "{}");
		assert.equal(catalogSourceCredentialAvailable(source, {}, paths), false, "logout is visible without restarting");
		writeFileSync(authPath, "invalid auth json");
		assert.equal(catalogSourceCredentialAvailable(source, {}, paths), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
