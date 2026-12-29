import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { builtin } from "../dist/fleet/recipe.js";
import { resolveFleetTransport } from "../dist/fleet/transport.js";
import { SubagentManager } from "../dist/subagents/manager.js";
import { defaultAgentConfig } from "../dist/subagents/roles.js";

function fixture(t) {
	const cwd = mkdtempSync(join(tmpdir(), "fleet-transport-"));
	const paths = { stateDir: join(cwd, "state") };
	const managers = [];
	const open = () => {
		const manager = new SubagentManager(paths, "parent", 1);
		manager.attach();
		managers.push(manager);
		return manager;
	};
	t.after(async () => {
		for (const manager of managers) await manager.dispose();
		rmSync(cwd, { recursive: true, force: true });
	});
	const model = {
		provider: "test",
		id: "chat",
		api: "openai-completions",
		baseUrl: "https://example.invalid/v1",
		reasoning: true,
		thinkingLevelMap: { low: "low", high: null },
		contextWindow: 64000,
		maxTokens: 8192,
	};
	const registry = {
		getAvailable: () => [model],
		getAll: () => [model],
		getRegisteredProviderConfig: () => undefined,
		getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "private-key", headers: { "X-Test": "private-header" } }),
	};
	const config = defaultAgentConfig();
	const options = {
		recipe: builtin("compare"),
		paths,
		manager: open(),
		config,
		context: { model, modelRegistry: registry },
		pi: { getThinkingLevel: () => "low" },
	};
	const request = () => ({
		id: randomUUID(),
		key: "worker-1",
		role: "coder",
		cwd,
		prompt: "sealed-input",
		maxTokens: 128,
		signal: new AbortController().signal,
		scope: [],
	});
	const network = t.mock.method(globalThis, "fetch", async () =>
		Response.json({
			model: "served",
			choices: [{ finish_reason: "stop", message: { content: "{}" } }],
			usage: { prompt_tokens: 19, prompt_tokens_details: { cached_tokens: 7 }, completion_tokens: 3, cost: 0.01 },
		}),
	);
	return { options, request, network, registry, model, open };
}

test("Fleet preflights the complete plan without granting tools or substituting models", async (t) => {
	const { options, network, registry, model } = fixture(t);
	const [, coder, reviewer] = options.config.roles;
	coder.model = "missing";
	reviewer.judging = false;
	await assert.rejects(resolveFleetTransport(options), /coder[\s\S]*reviewer/);
	reviewer.judging = true;
	coder.model = "test/chat";
	for (const patch of [{ placement: "main" }, { tools: ["read"] }, { thinking: "high" }]) {
		const config = structuredClone(options.config);
		Object.assign(config.roles[1], patch);
		await assert.rejects(resolveFleetTransport({ ...options, config }));
	}
	registry.getAll = () => [model, { ...model, provider: "catalog:gateway:test" }];
	await assert.rejects(resolveFleetTransport(options));
	registry.getAll = registry.getAvailable;
	model.thinkingLevelMap = {};
	await assert.rejects(resolveFleetTransport(options), /effort/);
	model.thinkingLevelMap = { low: "low" };
	model.api = "openai-responses";
	await assert.rejects(resolveFleetTransport(options));
	model.api = "openai-completions";
	for (const auth of [
		{ ok: false, error: "private-key" },
		{ ok: true },
		{ ok: true, apiKey: "private-key", env: { KEY: "private-key" } },
	]) {
		registry.getApiKeyAndHeaders = async () => auth;
		await assert.rejects(resolveFleetTransport(options), (error) => !error.message.includes("private-key"));
	}
	assert.equal(network.mock.callCount(), 0);
	assert.deepEqual(options.manager.list(), []);
});

test("Fleet sends only fresh chat input, accounts once and recovers by ID without replay", async (t) => {
	const { options, request, network, open } = fixture(t);
	const { manager } = options;
	const { driver, roles } = await resolveFleetTransport(options);
	assert.equal(roles.reviewer.access, "read");
	const req = { ...request(), role: "reviewer", key: "judge.1" };
	let record, beforeExit;
	const launch = manager.launchFleet.bind(manager);
	t.mock.method(manager, "launchFleet", (id, input, factory) =>
		launch(id, input, (job, ...args) => {
			record = join(job.directory, "run.json");
			assert.deepEqual(job.role.tools, []);
			assert.equal(job.context ?? job.sessionFile ?? job.parentContextFile, undefined);
			return factory(job, ...args);
		}),
	);
	manager.subscribe(() => {
		if (manager.get(req.id).fleetReceipt) beforeExit = readFileSync(record);
	});
	const pending = driver.start(req);
	assert.equal(manager.get(req.id).purpose, "fleet");
	const answer = await pending;
	const [url, init] = network.mock.calls[0].arguments;
	assert.equal(url, "https://example.invalid/v1/chat/completions");
	assert.equal(init.headers.get("authorization"), "Bearer private-key");
	assert.equal(init.headers.get("x-test"), "private-header");
	const body = JSON.parse(init.body);
	assert.equal(body.reasoning_effort, "low");
	assert.equal(body.model, "chat");
	assert.equal(body.tools, undefined);
	assert.deepEqual(body.messages.slice(1), [{ role: "user", content: req.prompt }]);
	assert.equal(answer.served, "served");
	assert.equal(answer.charge.input, 19);
	assert.equal(answer.charge.stage, "judge");
	assert.deepEqual(manager.get(req.id).usage, {
		input: 12,
		output: 3,
		cacheRead: 7,
		cacheWrite: 0,
		cost: 0.01,
		costComplete: true,
		costSource: "provider",
	});
	assert.doesNotMatch(
		JSON.stringify(roles) + readFileSync(record) + beforeExit,
		/private-key|private-header|sealed-input/,
	);
	await assert.rejects(driver.start(req));
	await manager.dispose();
	const restored = open();
	const restarted = await resolveFleetTransport({ ...options, manager: restored });
	assert.deepEqual(await restarted.driver.recover(req.id), answer);
	await restored.dispose();
	// Restore the exact running snapshot from between result and exit.
	writeFileSync(record, beforeExit);
	const interrupted = open();
	assert.equal(interrupted.get(req.id).status, "interrupted");
	const recovery = await resolveFleetTransport({ ...options, manager: interrupted });
	const evidence = await recovery.driver.recover(req.id);
	assert.match(evidence.error, /interrupted/);
	assert.deepEqual(evidence.charge, answer.charge);
	assert.equal(evidence.text, answer.text);
	assert.equal(network.mock.callCount(), 1);
});

test("Fleet keeps missing usage unknown and rejects provider failures without exposing secrets", async (t) => {
	const { options, request, network } = fixture(t);
	const { driver } = await resolveFleetTransport(options);
	network.mock.mockImplementation(async () => new Response("private-key", { status: 403 }));
	const req = request();
	const answer = await driver.start(req);
	assert.equal(options.manager.get(req.id).status, "failed");
	assert.match(answer.error, /403/);
	assert.equal(answer.charge.input, null);
	assert.equal(answer.charge.cost, null);
	assert.deepEqual(await driver.recover(req.id), answer);
	network.mock.mockImplementation(async () =>
		Response.json({ model: "private-key", choices: [{ finish_reason: "stop", message: { content: "private-key" } }] }),
	);
	assert.match((await driver.start(request())).error, /credentials/);
	assert.doesNotMatch(JSON.stringify(options.manager.list()), /private-key/);
});

test("Fleet cancels queued and running jobs through the manager", async (t) => {
	const { options, request, network } = fixture(t);
	const { driver } = await resolveFleetTransport(options);
	network.mock.mockImplementation(
		async (_, { signal }) =>
			new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error("private-key")))),
	);
	const first = request(),
		second = request();
	const controller = new AbortController();
	const active = driver.start(first);
	const queued = driver.start({ ...second, signal: controller.signal });
	assert.equal(options.manager.get(second.id).status, "queued");
	controller.abort();
	await assert.rejects(queued, /cancelled/);
	await options.manager.stop(first.id);
	await assert.rejects(active, /cancelled/);
	assert.equal(network.mock.callCount(), 1);
	assert.equal(network.mock.calls[0].arguments[1].signal.aborted, true);
	assert.doesNotMatch(JSON.stringify(options.manager.list()), /private-key/);
});
