import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setCatalogSourceToken } from "../dist/catalog-sources.js";
import { MODEL_CATALOG_MEDIA_TYPE } from "../dist/model-catalog.js";
import { catalogRuntimeProvider } from "../dist/model-catalog-projection.js";
import { refreshModelCatalog } from "../dist/model-catalog-sync.js";
import { deriveProjectKey, ModelPickerStore } from "../dist/model-picker-state.js";
import { resolveJouzuPaths } from "../dist/paths.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const snapshot = fileURLToPath(new URL("../catalog/fixtures/account-snapshot-v1.json", import.meta.url));
const provider = catalogRuntimeProvider(
	"ai.example.test",
	"ai.example.gateway",
	"https://api.shisa.ai/v1/jouzu/model-catalog",
);

// Only the variables the runtime needs are passed through. An ambient provider credential would
// register another provider and change which model Pi falls back to.
const ALLOWED_ENV = ["PATH", "SystemRoot", "TEMP", "TMP", "LANG", "LC_ALL", "TZ"];

/**
 * Three available offerings: the first in catalog order (Pi's fallback), one without a priority, and
 * the recommended one, so each startup step selects a different model.
 */
function catalogDocument() {
	const document = JSON.parse(readFileSync(snapshot, "utf8"));
	const [offering] = document.modelOfferings;
	const first = { ...offering, id: "ai.example.gateway/aaa-max", modelId: "aaa-max", name: "AAA Max" };
	const other = { ...offering, id: "ai.example.gateway/mmm-mid", modelId: "mmm-mid", name: "MMM Mid" };
	const recommended = {
		...offering,
		id: "ai.example.gateway/zzz-flash",
		modelId: "zzz-flash",
		name: "ZZZ Flash",
		metadata: { default: 100 },
	};
	document.modelOfferings = [first, other, recommended];
	return document;
}

/** A home with the catalog activated for the built-in Shisa source and no saved model choice. */
async function catalogHome(t) {
	const root = mkdtempSync(join(tmpdir(), "jouzu-rpc-startup-model-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
	const home = join(root, "jouzu");
	const workspace = join(root, "workspace");
	mkdirSync(workspace, { recursive: true });
	const paths = resolveJouzuPaths({ homeOverride: home, env: {}, homeDir: root });
	for (const path of [paths.agentDir, paths.stateDir]) mkdirSync(path, { recursive: true, mode: 0o700 });
	setCatalogSourceToken(paths, "shisa-api", "fixture-key");
	const document = catalogDocument();
	const result = await refreshModelCatalog(paths, {
		env: {},
		fetch: async () =>
			new Response(JSON.stringify(document), { headers: { "content-type": MODEL_CATALOG_MEDIA_TYPE } }),
	});
	assert.equal(result.status, "activated");
	return { root, home, workspace, paths };
}

/** Start the built CLI in RPC mode and return the model of the new session. */
function rpcStartupModel(home, extraArgs = []) {
	const env = { HOME: home.root, USERPROFILE: home.root, TERM: "dumb" };
	for (const key of ALLOWED_ENV) if (process.env[key] !== undefined) env[key] = process.env[key];
	Object.assign(env, {
		JOUZU_HOME: home.home,
		JOUZU_PROFILE: "core",
		JOUZU_NO_UPDATE: "1",
		JOUZU_NO_PI_IMPORT: "1",
		JOUZU_FLOW_CONTROL: "0",
		PI_OFFLINE: "1",
		PI_TELEMETRY: "0",
	});
	const child = spawn(process.execPath, [cli, "--mode", "rpc", "--no-session", ...extraArgs], {
		cwd: home.workspace,
		env,
		stdio: ["pipe", "pipe", "pipe"],
	});
	return new Promise((resolve, reject) => {
		let stdout = "";
		let stderr = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`no get_state response; ${stderr.slice(-2000)}`));
		}, 30_000);
		child.stderr.setEncoding("utf8").on("data", (chunk) => {
			stderr += chunk;
		});
		child.stdout.setEncoding("utf8").on("data", (chunk) => {
			stdout += chunk;
			for (const line of stdout.split("\n")) {
				let frame;
				try {
					frame = JSON.parse(line);
				} catch {
					continue;
				}
				if (frame.type === "response" && frame.id === "state") {
					clearTimeout(timer);
					child.once("exit", () => resolve(frame.data?.model));
					child.stdin.end();
					return;
				}
			}
		});
		child.on("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.stdin.write(`${JSON.stringify({ id: "state", type: "get_state" })}\n`);
	});
}

test("an RPC start uses the catalog recommendation when no model choice is saved", async (t) => {
	const home = await catalogHome(t);
	const model = await rpcStartupModel(home);
	assert.equal(model?.provider, provider);
	assert.equal(model?.id, "zzz-flash");
});

test("an RPC start restores the last used model before the catalog recommendation", async (t) => {
	const home = await catalogHome(t);
	new ModelPickerStore(home.paths).recordDispatch({ provider, modelId: "mmm-mid" }, "fixture-project");
	const model = await rpcStartupModel(home);
	assert.equal(model?.provider, provider);
	assert.equal(model?.id, "mmm-mid");
});

test("an RPC start applies the project default before the last used model", async (t) => {
	const home = await catalogHome(t);
	const store = new ModelPickerStore(home.paths);
	store.recordDispatch({ provider, modelId: "zzz-flash" }, "fixture-project");
	store.setProjectDefault({ provider, modelId: "mmm-mid" }, deriveProjectKey(home.workspace));
	const model = await rpcStartupModel(home);
	assert.equal(model?.provider, provider);
	assert.equal(model?.id, "mmm-mid");
});

test("an explicit model argument takes precedence at an RPC start", async (t) => {
	const home = await catalogHome(t);
	new ModelPickerStore(home.paths).recordDispatch({ provider, modelId: "zzz-flash" }, "fixture-project");
	const model = await rpcStartupModel(home, ["--model", `${provider}/mmm-mid`]);
	assert.equal(model?.provider, provider);
	assert.equal(model?.id, "mmm-mid");
});
