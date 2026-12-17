import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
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

function newHome(t) {
	const root = mkdtempSync(join(tmpdir(), "jouzu-rpc-startup-model-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
	const home = join(root, "jouzu");
	const workspace = join(root, "workspace");
	mkdirSync(workspace, { recursive: true });
	const paths = resolveJouzuPaths({ homeOverride: home, env: {}, homeDir: root });
	for (const path of [paths.agentDir, paths.stateDir]) mkdirSync(path, { recursive: true, mode: 0o700 });
	return { root, home, workspace, paths };
}

/** A home with the catalog activated for the built-in Shisa source and no saved model choice. */
async function catalogHome(t) {
	const { root, home, workspace, paths } = newHome(t);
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

function childEnv(home) {
	const env = { HOME: home.root, USERPROFILE: home.root, TERM: "dumb" };
	for (const key of ALLOWED_ENV) if (process.env[key] !== undefined) env[key] = process.env[key];
	return Object.assign(env, {
		JOUZU_HOME: home.home,
		JOUZU_PROFILE: "core",
		JOUZU_NO_UPDATE: "1",
		JOUZU_NO_PI_IMPORT: "1",
		JOUZU_FLOW_CONTROL: "0",
		PI_OFFLINE: "1",
	});
}

/**
 * A home with a local provider, a configured default model, and a different last used model. `refused`
 * holds the models the provider answers as outside the account's plan.
 */
async function localHome(t, refused = [], unauthorized = []) {
	const models = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", () => {
			const { model } = JSON.parse(body);
			models.push(model);
			if (unauthorized.includes(model)) {
				response.writeHead(401, { "content-type": "application/json" });
				response.end(JSON.stringify({ error: { message: "Invalid API key" } }));
				return;
			}
			if (refused.includes(model)) {
				const error = { code: "model_not_in_plan", type: "model_not_in_plan", message: "Not in this plan." };
				response.writeHead(403, { "content-type": "application/json" });
				response.end(JSON.stringify({ error }));
				return;
			}
			response.writeHead(200, { "content-type": "text/event-stream" });
			for (const choice of [
				{ index: 0, delta: { role: "assistant", content: "ok" } },
				{ index: 0, delta: {}, finish_reason: "stop" },
			])
				response.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [choice] })}\n\n`);
			response.end("data: [DONE]\n\n");
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		server.close();
		server.closeAllConnections();
	});
	const home = newHome(t);
	const model = (id) => ({ id, name: id, contextWindow: 200_000, maxTokens: 1000, input: ["text"], reasoning: false });
	writeFileSync(
		join(home.paths.agentDir, "models.json"),
		JSON.stringify({
			providers: {
				fixture: {
					baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
					api: "openai-completions",
					apiKey: "fixture-key",
					models: [model("configured"), model("last-used")],
				},
			},
		}),
	);
	writeFileSync(
		join(home.paths.agentDir, "settings.json"),
		JSON.stringify({ defaultProvider: "fixture", defaultModel: "configured" }),
	);
	new ModelPickerStore(home.paths).recordDispatch({ provider: "fixture", modelId: "last-used" }, "fixture-project");
	return { home, models };
}

/** Run the built CLI to completion and return the exit code with any error output. */
function runCli(home, args) {
	const child = spawn(process.execPath, [cli, ...args], {
		cwd: home.workspace,
		env: childEnv(home),
		stdio: ["ignore", "ignore", "pipe"],
	});
	return new Promise((resolve, reject) => {
		let stderr = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`the CLI did not exit; ${stderr.slice(-2000)}`));
		}, 30_000);
		child.stderr.setEncoding("utf8").on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("exit", (code) => {
			clearTimeout(timer);
			resolve({ code, stderr });
		});
	});
}

/** Start the built CLI in RPC mode and return the model of the new session. */
function rpcStartupModel(home, extraArgs = [], modeArgs = ["--mode", "rpc"]) {
	const child = spawn(process.execPath, [cli, ...modeArgs, "--no-session", ...extraArgs], {
		cwd: home.workspace,
		env: childEnv(home),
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

/** Run RPC commands one at a time in one process and return the model after each `get_state`. */
async function rpcSequence(home, commands) {
	const child = spawn(process.execPath, [cli, "--mode", "rpc", "--no-session"], {
		cwd: home.workspace,
		env: childEnv(home),
		stdio: ["pipe", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	const seen = [];
	let wake = () => {};
	child.stderr.setEncoding("utf8").on("data", (chunk) => {
		stderr += chunk;
	});
	child.stdout.setEncoding("utf8").on("data", (chunk) => {
		stdout += chunk;
		const lines = stdout.split("\n");
		stdout = lines.pop();
		for (const line of lines) {
			try {
				seen.push(JSON.parse(line));
			} catch {
				// Not a protocol line.
			}
		}
		wake();
	});
	const exited = new Promise((resolve) => child.once("exit", resolve));
	const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
	const frame = async (match) => {
		for (;;) {
			const found = seen.find(match);
			if (found) return found;
			if (child.exitCode !== null || child.signalCode !== null)
				throw new Error(`the RPC runtime exited; ${stderr.slice(-2000)}`);
			await Promise.race([
				new Promise((resolve) => {
					wake = resolve;
				}),
				exited,
			]);
		}
	};
	try {
		const models = [];
		for (const [index, command] of commands.entries()) {
			const id = `c${index}`;
			const settled = seen.filter(({ type }) => type === "agent_settled").length;
			child.stdin.write(`${JSON.stringify({ id, ...command })}\n`);
			const response = await frame((entry) => entry.type === "response" && entry.id === id);
			assert.equal(response.success, true, JSON.stringify(response));
			if (command.type === "prompt")
				await frame(() => seen.filter(({ type }) => type === "agent_settled").length > settled);
			if (command.type === "get_state") models.push(response.data.model?.id);
		}
		return models;
	} finally {
		child.stdin.end();
		await exited;
		clearTimeout(timer);
	}
}

test("print uses the last model and keeps an explicit override local to the run", async (t) => {
	const { home, models } = await localHome(t);
	const store = new ModelPickerStore(home.paths);
	const before = store.load().state;
	for (const args of [["-p"], ["--print", "--model", "fixture/configured"]]) {
		const { code, stderr } = await runCli(home, [...args, "hi"]);
		assert.equal(code, 0, stderr);
	}
	assert.deepEqual(models, ["last-used", "configured"]);
	assert.deepEqual(store.load().state, before);
});

test("print honors the project default without saving it after an authentication failure", async (t) => {
	const { home, models } = await localHome(t, [], ["configured"]);
	const store = new ModelPickerStore(home.paths);
	store.setProjectDefault({ provider: "fixture", modelId: "configured" }, deriveProjectKey(home.workspace));
	const before = store.load().state;
	const { code } = await runCli(home, ["-p", "hi"]);
	assert.equal(code, 1);
	assert.deepEqual(models, ["configured"]);
	assert.deepEqual(store.load().state, before);
});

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

for (const [name, args] of [
	["its prompt text names RPC mode", ["--mode", "json", "--", "--mode", "rpc"]],
	["an earlier --mode names RPC", ["--mode", "rpc", "--mode", "json", "hi"]],
	["an option value names RPC mode", ["--mode", "json", "--append-system-prompt", "--mode", "rpc"]],
])
	test(`a JSON run keeps its model when ${name}`, async (t) => {
		const { home, models } = await localHome(t);
		const { code, stderr } = await runCli(home, ["--no-session", ...args]);
		assert.equal(code, 0, stderr);
		assert.ok(models.length > 0);
		assert.deepEqual([...new Set(models)], ["configured"]);
	});

test("an RPC start is recognized when a later --mode selects it", async (t) => {
	const { home } = await localHome(t);
	const model = await rpcStartupModel(home, [], ["--mode", "json", "--mode", "rpc"]);
	assert.equal(model?.id, "last-used");
});

const state = { type: "get_state" };
const newSession = { type: "new_session" };

test("every new session in an RPC process uses the catalog recommendation until a choice is saved", async (t) => {
	const home = await catalogHome(t);
	const models = await rpcSequence(home, [
		state,
		newSession,
		state,
		{ type: "set_model", provider, modelId: "mmm-mid" },
		state,
		newSession,
		state,
	]);
	assert.deepEqual(models, ["zzz-flash", "zzz-flash", "mmm-mid", "zzz-flash"]);
});

test("an RPC start uses the catalog recommendation when the last used model is gone", async (t) => {
	const home = await catalogHome(t);
	new ModelPickerStore(home.paths).recordDispatch({ provider, modelId: "gone" }, "fixture-project");
	assert.equal((await rpcStartupModel(home))?.id, "zzz-flash");
});

test("an RPC start does not restore a model the account's plan refused", async (t) => {
	const { home, models } = await localHome(t, ["configured"]);
	const [before] = await rpcSequence(home, [
		state,
		{ type: "set_model", provider: "fixture", modelId: "configured" },
		{ type: "prompt", message: "hi" },
	]);
	assert.equal(before, "last-used");
	assert.deepEqual(models, ["configured"], "the refused request is sent once");
	assert.equal((await rpcStartupModel(home))?.id, "last-used");
});
