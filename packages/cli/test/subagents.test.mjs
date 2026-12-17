import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { captureChildContext } from "../dist/subagents/context.js";
import { ChildCooldown, retryHintMs } from "../dist/subagents/cooldown.js";
import { processWorker, SubagentManager, workerEnvironment } from "../dist/subagents/manager.js";
import {
	AgentRoleStore,
	defaultAgentConfig,
	isSameModelSelector,
	parseAgentConfig,
	resolveAgentModel,
	SAME_MODEL,
} from "../dist/subagents/roles.js";
import { readSessionTrace } from "../dist/subagents/trace.js";
import { childResourceLoader } from "../dist/subagents/worker.js";
import { resolveWorkspace } from "../dist/subagents/workspace.js";

function paths() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "jouzu-agents-test-")));
	return { configDir: join(root, "config"), stateDir: join(root, "state"), cwd: root };
}
const model = { id: "test", provider: "test", api: "openai-completions" };
function fixture(maxConcurrent = 2) {
	const p = paths();
	const children = [];
	const manager = new SubagentManager(p, "parent", maxConcurrent, (launch, emit, exit) => {
		const child = {
			launch,
			emit,
			exit,
			commands: [],
			send(command) {
				this.commands.push(command);
			},
			async stop() {
				exit(false);
			},
		};
		children.push(child);
		return child;
	});
	return {
		p,
		manager,
		children,
		launch(role = defaultAgentConfig().roles[1]) {
			return manager.launch({ role, model, auth: { apiKey: "secret-never-persist" }, cwd: p.cwd, task: "Do the task" });
		},
	};
}

test("provider cooldowns respect server hints, isolate providers and allow cancellation", async () => {
	assert.equal(retryHintMs({ "retry-after": "1.5" }), 1500);
	assert.equal(retryHintMs({ "retry-after-ms": "26", "retry-after": "5" }), 26);
	assert.equal(retryHintMs({ "retry-after": new Date(8000).toUTCString() }, 3000), 5000);
	const gate = new ChildCooldown();
	const controller = new AbortController();
	const until = Date.now() + 60000;
	gate.defer(until);
	gate.defer(Date.now());
	const waiting = gate.wait(controller.signal);
	controller.abort();
	await assert.rejects(waiting, { name: "AbortError" });
	const f = fixture();
	try {
		f.launch(defaultAgentConfig().roles[2]);
		f.launch(defaultAgentConfig().roles[2]);
		f.manager.deferProvider("other", until);
		assert.ok(f.children.every((child) => !child.commands.length));
		f.children[0].emit({ type: "retry", attempt: 1, until, limited: true });
		assert.equal(f.children[1].commands[0].type, "cooldown");
		assert.ok(f.children[1].commands[0].until >= until);
		f.launch(defaultAgentConfig().roles[2]);
		f.children[0].exit(false);
		assert.equal(f.children[2].launch.cooldownUntil, until);
	} finally {
		await f.manager.dispose();
	}
});

test("usage keeps billed zero and known partial mixed totals across persistence", async () => {
	const f = fixture();
	try {
		const run = f.launch();
		const emit = (cost) =>
			f.children[0].emit({ type: "usage", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost });
		emit({ total: 0, source: "provider" });
		assert.equal(f.manager.get(run.id).usage.cost, 0);
		emit({ total: 2, source: "provider" });
		emit(null);
		emit({ total: 3, source: "estimate" });
		f.children[0].emit({ type: "result", status: "completed", text: "Done" });
		f.children[0].exit(true);
		const usage = f.manager.get(run.id).usage;
		assert.equal(usage.cost, 5);
		assert.equal(usage.costComplete, false);
		assert.equal(usage.costSource, "mixed");
		const file = join(f.children[0].launch.directory, "run.json");
		await f.manager.dispose();
		const restored = new SubagentManager(f.p, "parent", 2);
		assert.deepEqual(restored.get(run.id).usage, usage);
		await restored.dispose();
		for (const legacy of [{ cost: 2, costComplete: true }, { cost: 2 }, { cost: null, costComplete: false }]) {
			const record = JSON.parse(readFileSync(file, "utf8"));
			record.usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, ...legacy };
			writeFileSync(file, JSON.stringify(record));
			const old = new SubagentManager(f.p, "parent", 2);
			assert.deepEqual(old.get(run.id).usage, record.usage);
			await old.dispose();
		}
	} finally {
		await f.manager.dispose();
		rmSync(f.p.cwd, { recursive: true, force: true });
	}
});

test("notification handling notifies idle subscribers without changing completion time", async () => {
	const f = fixture();
	try {
		const run = f.launch();
		f.children[0].emit({ type: "result", status: "completed", text: "Done" });
		f.children[0].exit(true);
		const before = f.manager.get(run.id);
		assert.equal(before.completion.handled, false);
		let observed;
		const unsubscribe = f.manager.subscribe(() => {
			observed = f.manager.get(run.id);
		});
		f.manager.saveNotification(run.id, { handled: true });
		assert.equal(observed.completion.handled, true);
		assert.equal(observed.updatedAt, before.updatedAt);
		unsubscribe();
	} finally {
		await f.manager.dispose();
		rmSync(f.p.cwd, { recursive: true, force: true });
	}
});

test("schedule notices do not add a trailing newline to an empty result", async () => {
	for (const event of [
		{ type: "schedules_cancelled", count: 2 },
		{ type: "schedule_warning", text: "Invalid schedules preserved for inspection." },
	]) {
		const f = fixture();
		const run = f.launch();
		f.children[0].emit(event);
		f.children[0].emit({ type: "result", status: "failed", text: "" });
		f.children[0].exit(true);
		const result = f.manager.get(run.id);
		assert.ok(result.result.length > 0);
		assert.equal(result.result, result.result.trimEnd());
		assert.equal(result.scheduleWarning, event.text);
		await f.manager.dispose();
	}
});

test("cancelled child schedules remain visible in terminal results and saved run details", async () => {
	for (const status of ["completed", "failed"]) {
		const f = fixture();
		const run = f.launch();
		f.children[0].emit({ type: "schedules_cancelled", count: 2 });
		f.children[0].emit({ type: "result", status, text: "Fixture outcome." });
		f.children[0].exit(true);
		assert.match(f.manager.get(run.id).result, /^2 pending child schedules cancelled\./);
		await f.manager.dispose();
		const restored = new SubagentManager(f.p, "parent", 2);
		try {
			restored.attach();
			assert.equal(restored.get(run.id).cancelledSchedules, 2);
			assert.equal(restored.get(run.id).status, status);
			assert.match(restored.get(run.id).result, /Fixture outcome/);
		} finally {
			await restored.dispose();
		}
	}
});

test("role defaults allow 500 turns and two hours, with configurable multi-day limits", () => {
	const config = defaultAgentConfig();
	assert.ok(config.roles.every((role) => role.maxTurns === 500 && role.timeoutSeconds === 7200));
	const role = { ...config.roles[1], maxTurns: 10000, timeoutSeconds: 3 * 24 * 60 * 60 };
	assert.equal(parseAgentConfig({ ...config, roles: [role] }).roles[0].timeoutSeconds, 259200);
	for (const fields of [{ timeoutSeconds: 2147484 }, { maxTurns: Number.MAX_SAFE_INTEGER + 1 }, { maxTurns: 0 }]) {
		assert.throws(() => parseAgentConfig({ ...config, roles: [{ ...role, ...fields }] }), /Validation/);
	}
	const p = paths();
	const store = new AgentRoleStore(p);
	const saved = store.load();
	saved.config.roles[1].maxTurns = 40;
	saved.config.roles[1].timeoutSeconds = 900;
	store.save(saved.config, saved.revision);
	assert.equal(store.load().config.roles[1].maxTurns, 40, "saved user limits must not be silently migrated");
	assert.equal(store.load().config.roles[1].timeoutSeconds, 900);
});

test("recovered active records emit one interrupted completion when the parent attaches", async () => {
	const f = fixture();
	const run = f.launch();
	const path = join(f.children[0].launch.directory, "run.json");
	await f.manager.dispose();
	writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), status: "running" }));
	const completions = [];
	const manager = new SubagentManager(f.p, "parent", 2, undefined, (result) => completions.push(result));
	try {
		manager.attach();
		manager.attach();
		assert.equal(completions.length, 1);
		assert.equal(completions[0].id, run.id);
		assert.equal(completions[0].status, "interrupted");
		assert.match(manager.read(run.id).text, /"type":"terminal","status":"interrupted"/);
	} finally {
		await manager.dispose();
	}
});

test("role definitions are arbitrary, revision checked, and judging tools cannot escalate", () => {
	const p = paths();
	const store = new AgentRoleStore(p);
	const first = store.load();
	first.config.roles.push({ ...first.config.roles[2], id: "security-audit" });
	store.save(first.config, first.revision);
	assert.equal(store.load().config.roles.length, 4);
	assert.throws(() => store.save(defaultAgentConfig(), first.revision), /changed/);
	assert.throws(
		() => parseAgentConfig({ ...first.config, roles: [{ ...first.config.roles[2], tools: ["bash"] }] }),
		/reviewing/,
	);
	assert.throws(
		() => parseAgentConfig({ ...first.config, roles: [{ ...first.config.roles[2], id: "../escape" }] }),
		/role IDs/,
	);
	assert.equal(resolveAgentModel("test", [model]).provider, "test");
	assert.throws(() => resolveAgentModel("test", [model, { ...model, provider: "other" }]), /matches 2 providers/u);
});
test("concurrency and workspace-writer settings default, validate, and accept the widened limit", () => {
	const config = defaultAgentConfig();
	assert.equal(config.maxConcurrent, 4);
	assert.equal(config.workspaceWriters, "parallel");
	assert.equal(parseAgentConfig({ ...config, maxConcurrent: 32 }).maxConcurrent, 32);
	assert.throws(() => parseAgentConfig({ ...config, maxConcurrent: 33 }), /Concurrent agents must be 1–32/);
	assert.throws(() => parseAgentConfig({ ...config, maxConcurrent: 0 }), /Concurrent agents must be 1–32/);
	assert.equal(
		parseAgentConfig({ ...config, workspaceWriters: undefined }).workspaceWriters,
		"parallel",
		"configuration written before the setting existed follows the default",
	);
	assert.equal(parseAgentConfig({ ...config, workspaceWriters: "serialize" }).workspaceWriters, "serialize");
	assert.throws(() => parseAgentConfig({ ...config, workspaceWriters: "sometimes" }), /serialize or parallel/);
});
test("raised concurrency starts queued work in another workspace immediately", async () => {
	const f = fixture(1);
	const role = defaultAgentConfig().roles[1];
	const other = join(f.p.cwd, "other-workspace");
	mkdirSync(other, { recursive: true });
	f.launch(role);
	f.manager.launch({ role, model, auth: {}, cwd: other, task: "Do the task" });
	assert.equal(f.children.length, 1);
	f.manager.setConcurrency(2);
	assert.equal(f.children.length, 2);
	assert.throws(() => f.manager.setConcurrency(33), /Concurrent agents must be 1–32/);
	assert.throws(() => f.manager.setWorkspaceWriters("sometimes"), /serialize or parallel/);
	await f.manager.dispose();
});
test("child writers share one workspace by default and serialize on request", async () => {
	const f = fixture(3);
	const role = defaultAgentConfig().roles[1];
	f.launch(role);
	f.launch(role);
	assert.equal(f.children.length, 2, "the default policy admits writers in one workspace");
	f.manager.setWorkspaceWriters("serialize");
	const third = f.launch(role);
	assert.equal(f.children.length, 2, "the serialize policy holds the next writer while one runs");
	assert.equal(f.manager.get(third.id).status, "queued");
	f.manager.setWorkspaceWriters("parallel");
	assert.equal(f.children.length, 3, "sharing again starts the queued writer beside the running ones");
	await f.manager.dispose();
});
for (const sideFirst of [true, false]) {
	test(`side requests share capacity but not writer conflicts: side first=${sideFirst}`, async () => {
		const f = fixture(2);
		try {
			f.manager.setWorkspaceWriters("serialize");
			const writerRole = defaultAgentConfig().roles[1];
			const side = () =>
				f.manager.launch({
					purpose: "side-conversation",
					role: { ...writerRole, tools: [] },
					model,
					auth: {},
					cwd: f.p.cwd,
					task: "Side question",
				});
			const first = sideFirst ? side() : f.launch(writerRole);
			const second = sideFirst ? f.launch(writerRole) : side();
			assert.equal(f.manager.get(first.id).status, "starting");
			assert.equal(f.manager.get(second.id).status, "starting");
			const queuedSide = side();
			assert.equal(f.manager.get(queuedSide.id).status, "queued", "side requests still use concurrency slots");
			f.children[sideFirst ? 0 : 1].exit(true);
			assert.equal(f.manager.get(queuedSide.id).status, "starting");
			f.manager.setConcurrency(3);
			const queuedWriter = f.launch(writerRole);
			const reader = f.launch({ ...writerRole, tools: ["read"] });
			assert.equal(f.manager.get(queuedWriter.id).status, "queued", "ordinary writers remain serialized");
			assert.equal(f.manager.get(reader.id).status, "queued", "ordinary readers still wait for writers");
		} finally {
			await f.manager.dispose();
			rmSync(f.p.cwd, { recursive: true, force: true });
		}
	});
}

test("a cancelled queued side question keeps its record and can start the thread transcript on retry", async () => {
	const f = fixture(1);
	try {
		const blocker = f.launch();
		const side = {
			purpose: "side-conversation",
			role: { ...defaultAgentConfig().roles[1], tools: [] },
			model,
			auth: {},
			cwd: f.p.cwd,
			task: "Side question",
		};
		const first = f.manager.launch(side);
		assert.equal(first.status, "queued");
		await f.manager.stop(first.id, "Cancelled by user");
		assert.equal(f.manager.get(first.id).status, "cancelled");
		const retry = f.manager.launch({ ...side, task: "Retry question" }, undefined, first.id);
		assert.equal(retry.previousRunId, first.id);
		assert.equal(retry.status, "queued");
		assert.throws(
			() => f.manager.launch({ ...side, task: "Duplicate retry" }, undefined, first.id),
			/already has an active follow-up/,
		);
		await f.manager.stop(blocker.id, "Done");
		assert.equal(f.manager.get(retry.id).status, "starting");
		assert.equal(f.children[1].launch.sessionFile, undefined);
		assert.equal(f.manager.get(first.id).status, "cancelled");
	} finally {
		await f.manager.dispose();
		rmSync(f.p.cwd, { recursive: true, force: true });
	}
});

test("writer children serialize on request; result is terminal only after process exit; secrets stay out of records", async () => {
	const f = fixture();
	f.manager.setWorkspaceWriters("serialize");
	const first = f.launch();
	const second = f.launch();
	assert.equal(f.children.length, 1);
	assert.equal(f.manager.get(second.id).status, "queued");
	f.children[0].emit({ type: "result", status: "completed", text: "done" });
	assert.equal(f.manager.get(first.id).status, "starting");
	f.children[0].exit(true);
	assert.equal(f.manager.get(first.id).status, "completed");
	assert.equal(f.children.length, 2);
	const stored = JSON.stringify(f.manager.list());
	assert.equal(stored.includes("secret-never-persist"), false);
	assert.match(f.manager.read(first.id).text, /done/);
	await f.manager.dispose();
});
test("read-only children run concurrently, cancellation frees capacity, foreign IDs fail", async () => {
	const f = fixture();
	const role = defaultAgentConfig().roles[2];
	const a = f.launch(role);
	f.launch(role);
	const c = f.launch(role);
	assert.equal(f.children.length, 2);
	assert.equal(f.manager.get(c.id).status, "queued");
	await f.manager.stop(a.id);
	assert.equal(f.manager.get(a.id).status, "cancelled");
	assert.equal(f.children.length, 3);
	assert.throws(() => f.manager.get("foreign"), /parent session/);
	await f.manager.dispose();
});
test("child configuration loads released resources without reviewer project instructions", async () => {
	const p = paths();
	writeFileSync(join(p.cwd, "AGENTS.md"), "PROJECT_INJECTION");
	const launch = {
		role: defaultAgentConfig().roles[2],
		model: { id: "fixture" },
		directory: join(p.cwd, "child"),
		cwd: p.cwd,
	};
	const loader = await childResourceLoader(launch);
	assert.deepEqual(loader.getAgentsFiles().agentsFiles, []);
	assert.ok(loader.getExtensions().extensions.length > 0);
	assert.ok(loader.getSkills().skills.length > 0);
	assert.equal(
		(await childResourceLoader({ ...launch, role: defaultAgentConfig().roles[1] }))
			.getAgentsFiles()
			.agentsFiles.some((entry) => entry.content.includes("PROJECT_INJECTION")),
		true,
	);
	assert.deepEqual(workerEnvironment({ PATH: "/bin", OPENAI_API_KEY: "secret", NODE_OPTIONS: "--require bad.js" }), {
		PATH: "/bin",
		PI_SKIP_VERSION_CHECK: "1",
		NO_COLOR: "1",
	});
});
test("workspace routing resolves explicit directories and aliases without a containment fence", () => {
	const p = paths();
	const outside = paths();
	assert.equal(resolveWorkspace(p.cwd, outside.cwd), outside.cwd);
	symlinkSync(outside.cwd, join(p.cwd, "linked"));
	assert.equal(resolveWorkspace(p.cwd, "linked"), outside.cwd);
	assert.throws(() => resolveWorkspace(p.cwd, "missing"), /does not exist/);
	assert.throws(() => resolveWorkspace(p.cwd, ""), /nonempty/);
});
test("failure and timeout never become empty successful results", async () => {
	const f = fixture();
	const run = f.launch();
	f.children[0].exit(false);
	assert.equal(f.manager.get(run.id).status, "failed");
	assert.match(f.manager.get(run.id).result, /before a complete result/);
	await f.manager.dispose();
});

test("a real child reports the provider error instead of an opaque failure", { timeout: 20000 }, async () => {
	const { createServer } = await import("node:http");
	const { once } = await import("node:events");
	let requests = 0;
	const server = createServer((_req, res) => {
		requests++;
		res.writeHead(503, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ detail: "Not Found" }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const p = paths();
	let completed;
	const done = new Promise((resolve) => {
		completed = resolve;
	});
	const manager = new SubagentManager(p, "error-parent", 2, undefined, (run) => completed(run));
	try {
		const role = { ...defaultAgentConfig().roles[2], model: "fixture/test", thinking: "off" };
		const selectedModel = {
			...model,
			provider: "fixture",
			name: "Fixture",
			baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 32000,
			maxTokens: 512,
		};
		manager.launch({
			role,
			model: selectedModel,
			auth: { apiKey: "fixture-key" },
			cwd: p.cwd,
			task: "Report fixture result.",
		});
		const result = await done;
		assert.equal(result.status, "failed");
		assert.match(result.result, /Provider error: /u);
		assert.match(result.result, /503|Not Found/u);
		assert.equal(requests, 3);
		assert.equal(JSON.stringify(result).includes("fixture-key"), false);
	} finally {
		await manager.dispose();
		server.closeAllConnections();
		server.close();
	}
});

test("a real child preserves a bounded structured allowance error", { timeout: 20000 }, async () => {
	const { createServer } = await import("node:http");
	const { once } = await import("node:events");
	let requests = 0;
	const server = createServer((_req, res) => {
		requests++;
		res.writeHead(429, { "Content-Type": "application/json" });
		res.end(
			JSON.stringify({
				error: {
					code: "free_allowance_exhausted",
					type: "free_allowance_exhausted",
					message: `Add credits at https://platform.shisa.ai.\u001b\u202e\r\n${"😀".repeat(3000)}`,
				},
			}),
		);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const p = paths();
	let completed;
	const done = new Promise((resolve) => {
		completed = resolve;
	});
	const manager = new SubagentManager(p, "structured-error-parent", 2, undefined, (run) => completed(run));
	try {
		manager.launch({
			role: { ...defaultAgentConfig().roles[2], model: "fixture/test", thinking: "off" },
			model: {
				...model,
				provider: "fixture",
				name: "Fixture",
				baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
				reasoning: false,
				input: ["text"],
				contextWindow: 32000,
				maxTokens: 512,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			},
			auth: { apiKey: "fixture-key" },
			cwd: p.cwd,
			task: "Report fixture result.",
		});
		const result = await done;
		assert.equal(result.status, "failed");
		assert.equal(requests, 1);
		assert.match(result.result, /Provider error: 429: Add credits at https:\/\/platform.shisa.ai\./);
		assert.match(result.result, /\[truncated\] \(free_allowance_exhausted\)$/);
		const providerError = result.result.split("Provider error: ")[1];
		assert.ok(providerError.length <= 1800);
		assert.doesNotMatch(providerError, /[\u202e\r\n]|"type":|fixture-key/);
		assert.equal(providerError.includes("\u001b"), false);
		assert.ok(result.result.isWellFormed());
	} finally {
		await manager.dispose();
		server.closeAllConnections();
		server.close();
	}
});

test("real children retry transient limits, respect hints and resume once", {
	timeout: 20000,
}, async () => {
	const { createServer } = await import("node:http");
	const { once } = await import("node:events");
	const requests = [];
	const limited = new Map();
	// Return both 429s together so a provider-wide cooldown does not serialize the retries.
	const bothStarted = Promise.withResolvers();
	const server = createServer(async (req, res) => {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = JSON.parse(Buffer.concat(chunks).toString());
		if (body.model !== "resumed-model") {
			const times = limited.get(body.model) ?? [];
			limited.set(body.model, times);
			times.push(Date.now());
			if (times.length === 1) {
				if (limited.size === 2) bothStarted.resolve();
				try {
					await bothStarted.promise;
				} catch {
					res.destroy();
					return;
				}
				res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "3" });
				res.end(JSON.stringify({ error: { message: "Rate limit exceeded", code: "rate_limit_exceeded" } }));
				return;
			}
		}
		requests.push(body);
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.write(
			`data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "Verified fixture result." }, finish_reason: null }] })}\n\n`,
		);
		res.write(
			`data: ${JSON.stringify({ id: "test", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } })}\n\n`,
		);
		res.end("data: [DONE]\n\n");
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const p = paths();
	let completed;
	const done = new Promise((resolve) => {
		completed = resolve;
	});
	const sibling = Promise.withResolvers();
	let startupUntil;
	const factory = (launch, ...args) => {
		const worker = processWorker(launch, ...args);
		if (launch.model.id === "sibling") {
			startupUntil = Date.now() + 3000;
			worker.send({ type: "cooldown", until: startupUntil });
		}
		return worker;
	};
	const manager = new SubagentManager(p, "real-parent", 2, factory, (run) =>
		run.model.id === "sibling" ? sibling.resolve(run) : completed(run),
	);
	try {
		const role = { ...defaultAgentConfig().roles[2], model: "same", thinking: "same" };
		const selectedModel = {
			...model,
			provider: "fixture",
			name: "Fixture",
			baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
			reasoning: true,
			compat: { supportsReasoningEffort: true },
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 32000,
			maxTokens: 512,
		};
		manager.launch({
			role,
			model: selectedModel,
			thinkingLevel: "low",
			auth: { apiKey: "fixture-key" },
			cwd: p.cwd,
			task: "Report fixture result.",
		});
		manager.launch({
			role,
			model: { ...selectedModel, id: "sibling" },
			thinkingLevel: "low",
			auth: { apiKey: "fixture-key" },
			cwd: p.cwd,
			task: "Independent check.",
		});
		const timer = setTimeout(() => {
			const missing = [selectedModel.id, "sibling"].filter((id) => !limited.has(id));
			bothStarted.reject(new Error(`Missing initial requests: ${missing.join(", ")}`));
		}, 10000);
		try {
			await bothStarted.promise;
		} finally {
			clearTimeout(timer);
		}
		const result = await done;
		const peer = await sibling.promise;
		assert.equal(peer.status, "completed", peer.result);
		assert.equal(limited.get("sibling").length, 2);
		assert.ok(limited.get("sibling")[0] >= startupUntil);
		const lastStart = Math.max(...Array.from(limited.values(), (times) => times[0]));
		for (const times of limited.values()) assert.ok(times[1] - lastStart >= 3000);
		assert.equal(result.status, "completed", result.result);
		assert.equal(result.limits.compactAboveTokens, 32000 - 16384);
		assert.match(result.result, /Verified fixture/);
		assert.ok(result.sessionFile);
		assert.match(readFileSync(result.sessionFile, "utf8"), /Verified fixture/);
		const times = limited.get(selectedModel.id);
		assert.equal(times.length, 2);
		assert.ok(times[1] - times[0] >= 3000);
		assert.equal(requests.length, 2);
		requests.splice(
			requests.findIndex((r) => r.model === "sibling"),
			1,
		);
		assert.equal(requests[0].model, selectedModel.id);
		assert.equal(requests[0].reasoning_effort, "low");
		assert.ok(requests[0].tools.some((tool) => tool.function.name === "vcc_recall"));
		assert.ok(requests[0].tools.every((tool) => !["bash", "write", "edit"].includes(tool.function.name)));
		assert.equal(JSON.stringify(manager.list()).includes("fixture-key"), false);
		const resumedDone = new Promise((resolve) => {
			completed = resolve;
		});
		const resumed = manager.launch(
			{
				role,
				model: { ...selectedModel, id: "resumed-model" },
				thinkingLevel: "high",
				auth: { apiKey: "fixture-key" },
				cwd: p.cwd,
				task: "Continue from your prior answer.",
			},
			undefined,
			result.id,
		);
		const followup = await resumedDone;
		assert.equal(followup.status, "completed", followup.result);
		assert.equal(requests[1].model, "resumed-model");
		assert.equal(requests[1].reasoning_effort, "high");
		assert.equal(followup.thinkingLevel, "high");
		assert.equal(followup.previousRunId, result.id);
		assert.equal(followup.childSessionId, result.childSessionId);
		assert.notEqual(resumed.id, result.id);
		assert.ok(
			requests[1].messages.some(
				(message) => message.role === "assistant" && JSON.stringify(message.content).includes("Verified fixture"),
			),
		);
	} finally {
		await manager.dispose();
		server.closeAllConnections();
		server.close();
	}
});

test("output pagination preserves Japanese UTF-8 and resume refuses a session outside storage", async () => {
	const f = fixture();
	const run = f.launch();
	f.children[0].emit({ type: "message", role: "assistant", text: "日本語の検証" });
	let offset = 0;
	let text = "";
	do {
		const page = f.manager.read(run.id, offset, 5);
		text += page.text;
		offset = page.nextOffset;
	} while (offset !== null);
	assert.match(text, /日本語の検証/);
	assert.doesNotMatch(text, /\ufffd/);
	f.children[0].emit({ type: "ready", sessionFile: join(f.p.cwd, "outside.jsonl"), sessionId: "child" });
	writeFileSync(join(f.p.cwd, "outside.jsonl"), "{}");
	f.children[0].exit(false);
	assert.throws(
		() => f.manager.launch({ role: run.role, model, auth: {}, cwd: f.p.cwd, task: "Continue" }, undefined, run.id),
		/unavailable/,
	);
	await f.manager.dispose();
});

test("review identity changes for tracked and untracked edits", async () => {
	const { execFileSync } = await import("node:child_process");
	const { captureReviewCandidate } = await import("../dist/subagents/review.js");
	const f = fixture();
	const git = (...args) => execFileSync("git", ["-C", f.p.cwd, ...args], { stdio: "ignore" });
	git("init");
	writeFileSync(join(f.p.cwd, "tracked"), "before");
	git("add", "tracked");
	git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
	const before = captureReviewCandidate(f.p.cwd);
	assert.equal(before.coverage, "git-worktree");
	writeFileSync(join(f.p.cwd, "tracked"), "after");
	assert.notEqual(captureReviewCandidate(f.p.cwd).identity, before.identity);
	const modified = captureReviewCandidate(f.p.cwd);
	writeFileSync(join(f.p.cwd, "new-file"), "new");
	assert.notEqual(captureReviewCandidate(f.p.cwd).identity, modified.identity);
	const run = f.launch(defaultAgentConfig().roles[2]);
	writeFileSync(join(f.p.cwd, "tracked"), "after review starts");
	f.children[0].emit({ type: "result", status: "completed", text: "No findings." });
	f.children[0].exit(true);
	assert.equal(f.manager.get(run.id).review.status, "changed");
	assert.match(f.manager.get(run.id).result, /does not establish/);
	await f.manager.dispose();
});

test("review identity follows directory aliases and rejects subdirectory coverage", async () => {
	const { execFileSync } = await import("node:child_process");
	const { captureReviewCandidate } = await import("../dist/subagents/review.js");
	const root = mkdtempSync(join(tmpdir(), "jouzu-review-alias-"));
	const repo = join(root, "repo");
	const alias = join(root, "alias");
	try {
		mkdirSync(repo);
		const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
		git("init");
		git(
			"-c",
			"user.name=Fixture",
			"-c",
			"user.email=fixture@example.invalid",
			"commit",
			"--allow-empty",
			"-m",
			"fixture",
		);
		symlinkSync(repo, alias, process.platform === "win32" ? "junction" : "dir");
		const before = captureReviewCandidate(repo);
		assert.equal(before.coverage, "git-worktree");
		assert.deepEqual(captureReviewCandidate(alias), before);
		writeFileSync(join(alias, "new-file"), "changed through alias");
		assert.notEqual(captureReviewCandidate(alias).identity, before.identity);
		const nested = join(repo, "nested");
		mkdirSync(nested);
		assert.equal(captureReviewCandidate(nested).coverage, "unavailable");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("real child cancellation aborts a running shell and its process", { timeout: 60000 }, async () => {
	const { createServer } = await import("node:http");
	const { once } = await import("node:events");
	const p = paths();
	const server = createServer(async (req, res) => {
		for await (const _chunk of req) {
		}
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const delta = {
			role: "assistant",
			tool_calls: [
				{
					index: 0,
					id: "call_fixture",
					type: "function",
					function: {
						name: "bash",
						arguments: JSON.stringify({
							command: `node -e 'require("node:fs").writeFileSync("worker-shell.pid", String(process.pid)); setInterval(() => {}, 1000)'`,
						}),
					},
				},
			],
		};
		res.write(`data: ${JSON.stringify({ id: "test", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
		res.write(
			`data: ${JSON.stringify({ id: "test", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
		);
		res.end("data: [DONE]\n\n");
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const manager = new SubagentManager(p, "cancel-parent", 1);
	try {
		const selectedModel = {
			...model,
			provider: "fixture",
			name: "Fixture",
			baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 32000,
			maxTokens: 512,
		};
		const run = manager.launch({
			role: { ...defaultAgentConfig().roles[1], thinking: "off" },
			model: selectedModel,
			auth: { apiKey: "fixture-key" },
			cwd: p.cwd,
			task: "Run the assigned command",
		});
		let pid;
		// A cold runner needs to start the child, complete its model round trip, and start the shell,
		// which takes several times what a warm machine needs. Poll to a deadline rather than assuming
		// a fixed budget: the assertion below still fails if the file never appears. The file is also
		// visible before its contents land, so a read that yields no positive integer keeps polling
		// instead of ending the loop with an unparsed value.
		for (let i = 0; i < 1200; i++) {
			try {
				const candidate = Number(readFileSync(join(p.cwd, "worker-shell.pid"), "utf8"));
				if (Number.isInteger(candidate) && candidate > 0) {
					pid = candidate;
					break;
				}
			} catch {}
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
		assert.ok(pid, manager.read(run.id).text);
		await manager.stop(run.id);
		assert.equal(manager.get(run.id).status, "cancelled");
		assert.throws(() => process.kill(pid, 0), /ESRCH/);
	} finally {
		await manager.dispose();
		server.closeAllConnections();
		server.close();
	}
});

test("a killed parent process leaves no running child shell or command", { timeout: 60000 }, async (t) => {
	const { createServer } = await import("node:http");
	const { once } = await import("node:events");
	const { spawn } = await import("node:child_process");
	const p = paths();
	// Windows can retain the directory after process exit. Retry asynchronously, separately from the PID assertions.
	t.after(() => rm(p.cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
	const server = createServer(async (req, res) => {
		for await (const _chunk of req) {
		}
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const delta = {
			role: "assistant",
			tool_calls: [
				{
					index: 0,
					id: "call_fixture",
					type: "function",
					function: {
						name: "bash",
						arguments: JSON.stringify({
							command: `node -e 'require("node:fs").writeFileSync("worker-shell.pid", JSON.stringify([process.pid, process.ppid])); setInterval(() => {}, 1000)'`,
						}),
					},
				},
			],
		};
		res.write(`data: ${JSON.stringify({ id: "test", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
		res.write(
			`data: ${JSON.stringify({ id: "test", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
		);
		res.end("data: [DONE]\n\n");
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	// The parent runs in its own process so the test can kill it without a shutdown handler running.
	const script = join(p.cwd, "abrupt-parent.mjs");
	writeFileSync(
		script,
		`import { SubagentManager } from ${JSON.stringify(new URL("../dist/subagents/manager.js", import.meta.url).href)};
import { defaultAgentConfig } from ${JSON.stringify(new URL("../dist/subagents/roles.js", import.meta.url).href)};
import { subscribe } from "node:diagnostics_channel";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const { paths, model } = JSON.parse(process.argv[2]);
// Git Bash can exit before the detached Windows worker releases its working directory.
if (process.platform === "win32") subscribe("child_process", ({ process: child }) => {
	child.once("spawn", () => {
		if (child.connected && child.spawnargs.some(arg => arg.endsWith("worker.js")))
			writeFileSync(join(paths.cwd, "worker.pid"), String(child.pid));
	});
});
const manager = new SubagentManager(paths, "abrupt-parent", 1);
manager.launch({
	role: { ...defaultAgentConfig().roles[1], thinking: "off" },
	model,
	auth: { apiKey: "fixture-key" },
	cwd: paths.cwd,
	task: "Run the assigned command",
});
setInterval(() => {}, 1000);
`,
	);
	const selectedModel = {
		...model,
		provider: "fixture",
		name: "Fixture",
		baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 32000,
		maxTokens: 512,
	};
	const parent = spawn(process.execPath, [script, JSON.stringify({ paths: p, model: selectedModel })], {
		stdio: "ignore",
	});
	const alive = (pid) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch (error) {
			return error.code !== "ESRCH";
		}
	};
	let pids;
	try {
		// Poll to a deadline, as in the explicit-stop test: a cold runner needs several seconds to start
		// the child, finish the model round trip and start the shell.
		for (let i = 0; i < 1200 && !pids; i++) {
			try {
				const candidate = JSON.parse(readFileSync(join(p.cwd, "worker-shell.pid"), "utf8"));
				if (candidate.every((pid) => Number.isInteger(pid) && pid > 0)) pids = candidate;
			} catch {}
			if (!pids) await new Promise((resolve) => setTimeout(resolve, 25));
		}
		assert.ok(pids, "the child never started the shell command");
		if (process.platform === "win32") {
			const worker = Number(readFileSync(join(p.cwd, "worker.pid"), "utf8"));
			assert.ok(Number.isInteger(worker) && worker > 0);
			pids.push(worker);
		}
		parent.kill("SIGKILL");
		await once(parent, "exit");
		// Wait for the command, its parent and the Windows worker before removing the fixture.
		for (let i = 0; i < 600 && pids.some(alive); i++) await new Promise((resolve) => setTimeout(resolve, 25));
		assert.deepEqual(pids.filter(alive), [], "processes started for the child outlived the killed parent");
	} finally {
		if (parent.exitCode === null && parent.signalCode === null) parent.kill("SIGKILL");
		for (const pid of pids ?? []) {
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
		}
		server.closeAllConnections();
		server.close();
	}
});

test("large Unicode records reload and overlarge definition files fail before writing", async () => {
	const f = fixture();
	const role = { ...defaultAgentConfig().roles[1], instructions: "日".repeat(32000) };
	const run = f.manager.launch({ role, model, auth: {}, cwd: f.p.cwd, task: "語".repeat(32000) });
	role.instructions = "mutated after launch";
	assert.equal(f.children[0].launch.role.instructions, "日".repeat(32000));
	f.children[0].emit({ type: "result", status: "completed", text: "結".repeat(32000) });
	f.children[0].exit(true);
	await f.manager.dispose();
	const reopened = new SubagentManager(f.p, "parent", 2);
	reopened.attach();
	assert.equal(reopened.get(run.id).status, "completed");
	await reopened.dispose();
	const store = new AgentRoleStore(f.p);
	const snapshot = store.load();
	snapshot.config.roles = Array.from({ length: 64 }, (_, index) => ({
		...role,
		id: `role-${index}`,
		instructions: "日".repeat(32000),
	}));
	assert.throws(() => store.save(snapshot.config, snapshot.revision), /2 MB/);
	assert.equal(store.load().config.roles.length, 3);
});

test("a resumed conversation cannot start twice before its worker is ready", async () => {
	const f = fixture();
	const run = f.launch();
	const sessionFile = join(f.children[0].launch.directory, "session.jsonl");
	writeFileSync(sessionFile, "{}");
	f.children[0].emit({ type: "ready", sessionFile, sessionId: "child" });
	f.children[0].emit({ type: "result", status: "completed", text: "Done" });
	f.children[0].exit(true);
	const resume = () =>
		f.manager.launch({ role: run.role, model, auth: {}, cwd: f.p.cwd, task: "Continue" }, undefined, run.id);
	resume();
	assert.throws(resume, /active follow-up/);
	await f.manager.dispose();
});

test("agent model resolution prefers gateway offerings over local provider collisions", async () => {
	const { catalogRuntimeProvider, preferCatalogModels } = await import("../dist/model-catalog-projection.js");
	const local = { ...model, provider: "upstream" };
	const gateway = { ...local, provider: catalogRuntimeProvider("gateway.example", "upstream") };
	assert.equal(resolveAgentModel("upstream/test", [local, gateway]), gateway);
	assert.equal(resolveAgentModel("test", [local, gateway]), gateway);
	const other = { ...gateway, provider: catalogRuntimeProvider("other.example", "upstream") };
	assert.throws(
		() => resolveAgentModel("upstream/test", [local, gateway, other]),
		(error) => {
			assert.match(error.message, /matches 2 providers/u);
			assert.match(error.message, new RegExp(`${gateway.provider}/test`, "u"));
			assert.match(error.message, new RegExp(`${other.provider}/test`, "u"));
			assert.match(error.message, /Retry with the full provider\/model\./u);
			return true;
		},
	);
	const crowd = Array.from({ length: 10 }, (_value, index) => ({
		...local,
		provider: catalogRuntimeProvider(`gateway-${index}.example`, "upstream"),
	}));
	assert.throws(() => resolveAgentModel("test", crowd), /matches 10 providers: .+and 2 more\./u);
	assert.equal(resolveAgentModel(`${gateway.provider}/test`, [local, gateway, other]), gateway);
	assert.deepEqual(
		preferCatalogModels([local], [local, gateway]),
		[],
		"an unauthenticated gateway must not fall back to local credentials",
	);
});

test("the same-model selector follows the session model and stays reachable by provider", () => {
	assert.equal(SAME_MODEL, "same");
	assert.ok(isSameModelSelector("same"));
	assert.ok(isSameModelSelector("  same  "));
	assert.equal(isSameModelSelector("provider/same"), false);
	assert.equal(isSameModelSelector("samex"), false);
	assert.equal(resolveAgentModel("test/same", [{ ...model, id: "same" }]).id, "same");
});

test("the migrated subagent errors render from the resolved catalog and keep English unchanged", async () => {
	const { resolveCatalog } = await import("../dist/locale-catalog.js");
	const en = resolveCatalog("en").bundle;
	const ja = resolveCatalog("ja").bundle;
	const message = (run) => {
		try {
			run();
			return undefined;
		} catch (error) {
			return error.message;
		}
	};
	const missing = join(process.cwd(), "jouzu-missing-workspace-fixture");
	assert.equal(
		message(() => resolveWorkspace(process.cwd(), "jouzu-missing-workspace-fixture", en)),
		`Workspace: ${missing} does not exist. Choose an existing directory accessible to Jouzu; a restart is not required.`,
	);
	assert.match(
		message(() => resolveWorkspace(process.cwd(), "jouzu-missing-workspace-fixture", ja)),
		/^ワークスペース: .* は存在しません。Jouzu からアクセスできる既存のディレクトリを選んでください。/u,
	);
	assert.equal(
		message(() => resolveAgentModel("test", [], en)),
		"Model: test is unavailable. Choose an available model in Workflow.",
	);
	assert.match(
		message(() => resolveAgentModel("test", [], ja)),
		/^モデル: test は利用できません。/u,
	);
	const overlength = {
		schemaVersion: 1,
		maxConcurrent: 1,
		roles: [{ ...defaultAgentConfig().roles[0], description: "x".repeat(400) }],
	};
	assert.equal(
		message(() => parseAgentConfig(overlength, en)),
		"Validation: Description must be at most 300 characters.",
	);
	assert.match(
		message(() => parseAgentConfig(overlength, ja)),
		/^検証: Description は最大 300 文字/u,
	);
});

test("the detector-unreachable subagent failures resolve from the session bundle and keep English unchanged", async () => {
	const { resolveCatalog } = await import("../dist/locale-catalog.js");
	const en = resolveCatalog("en").bundle;
	const ja = resolveCatalog("ja").bundle;
	const message = (run) => {
		try {
			run();
			return undefined;
		} catch (error) {
			return error.message;
		}
	};
	// The launch-context argument errors are thrown before any file is opened.
	assert.equal(
		message(() => captureChildContext({ context: "bogus" }, false, "parent", [], undefined, en)),
		"Context: choose fresh, fork, or splice.",
	);
	assert.equal(
		message(() => captureChildContext({ context: "bogus" }, false, "parent", [], undefined, ja)),
		"コンテキスト: fresh、fork、splice のいずれかを選んでください。",
	);
	assert.equal(
		message(() => captureChildContext({ context: "fresh", entryIds: ["a"] }, false, "parent", [], undefined, ja)),
		"コンテキスト: entryIds は context: splice の場合にのみ有効ですが、この起動では fresh を使用しています。entryIds を省略するか、インターフェースが要求する場合は null を送ってください。選択した親エントリを共有する意図がない限り splice に切り替えないでください。",
	);
	// The trace argument error is thrown before the session path is opened.
	await assert.rejects(
		readSessionTrace("no-such-file", { offset: -1 }, en),
		(error) => error.message === "Trace: offset must be a nonnegative byte cursor and limit must be 1–100.",
	);
	const jaTrace = await readSessionTrace("no-such-file", { offset: -1 }, ja).then(
		() => undefined,
		(error) => error.message,
	);
	assert.equal(jaTrace, "トレース: offset は 0 以上のバイトカーソル、limit は 1–100 でなければなりません。");
	// The manager resolves its thrown sentences from the bundle it was constructed with.
	const p = paths();
	const enManager = new SubagentManager(p, "parent", 1, undefined, undefined, en);
	const jaManager = new SubagentManager(p, "parent", 1, undefined, undefined, ja);
	assert.equal(
		message(() => enManager.read("missing", 0)),
		"Agent run was not found in this parent session.",
	);
	const jaMessage = message(() => jaManager.read("missing", 0));
	assert.equal(jaMessage, "エージェントの実行がこの親セッションに見つかりませんでした。");
	assert.doesNotMatch(
		`${message(() => captureChildContext({ context: "bogus" }, false, "parent", [], undefined, ja))}\n${jaTrace}\n${jaMessage}`,
		/Context:|Trace:|Agent run was not found/u,
		"no English failure sentence survives the Japanese bundle",
	);
});

test("fresh child presets inherit model and effort while saved roles retain their choices", () => {
	const store = new AgentRoleStore(paths());
	const snapshot = store.load();
	const children = snapshot.config.roles.filter((role) => role.placement === "child");
	assert.deepEqual(
		children.map(({ id, model, thinking }) => ({ id, model, thinking })),
		[
			{ id: "coder", model: "same", thinking: "same" },
			{ id: "reviewer", model: "same", thinking: "same" },
		],
	);
	children[0].model = "fixture/saved-model";
	children[0].thinking = "low";
	store.save(snapshot.config, snapshot.revision);
	const saved = store.load().config.roles.find((role) => role.id === "coder");
	assert.equal(saved.model, "fixture/saved-model");
	assert.equal(saved.thinking, "low");
});
