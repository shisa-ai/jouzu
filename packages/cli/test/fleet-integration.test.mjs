import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { builtin } from "../dist/fleet/recipe.js";
import { loadRun } from "../dist/fleet/runtime.js";
import { sandboxProblem, snapshot } from "../dist/fleet/workspace.js";
import { createMultiloopControllerExtension } from "../dist/flow-control/multiloop-extension.js";
import { multiloopWorkBinding } from "../dist/flow-control/multiloop-producer.js";
import { PiFlowAttachment } from "../dist/flow-control/pi-attachment.js";
import {
	createSubagentWaitExtension,
	fleetBinding,
	SUBAGENT_WAIT_SOURCE,
} from "../dist/flow-control/subagent-waits.js";
import { taskWorkBinding } from "../dist/flow-control/task-producer.js";
import { inspectReleaseExtensions } from "../dist/release-extensions.js";
import { createWorkflowIntegration } from "../dist/subagents/integration.js";
import { digest } from "../dist/subagents/roles.js";

const scope = { sessionId: "parent", branchId: "branch" };
const lane = { lane: "goal", runTag: "campaign" };
const assignment = { recipe: "compare", task: "Fix result in solution.py" };
const compare = builtin(assignment.recipe);
const skip = sandboxProblem() ?? false;

async function fixture(t) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "fleet-integration-")));
	let shutdown;
	t.after(async () => {
		try {
			await shutdown?.();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
	const paths = {
		agentDir: join(root, "agent"),
		configDir: join(root, "config"),
		stateDir: join(root, "state"),
		cacheDir: join(root, "cache"),
	};
	const cwd = join(root, "project");
	execFileSync("git", ["init", "-q", "--template=", cwd], {
		env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
	});
	writeFileSync(join(cwd, "solution.py"), "result = 0\n");
	writeFileSync(
		join(cwd, "test_solution.py"),
		"import unittest, solution\nclass Test(unittest.TestCase):\n    def test_result(self): self.assertEqual(solution.result, 42)\n",
	);
	const before = snapshot(cwd);
	let workers = 0;
	const network = t.mock.method(globalThis, "fetch", async (_, init) => {
		const { inputs } = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
		const reply =
			inputs.length > 1
				? { pick: 0, reason: "All pass the project check." }
				: { changes: { "solution.py": `result = 42\n# candidate ${++workers}\n` } };
		return Response.json({
			model: "chat",
			choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }],
			usage: { prompt_tokens: 19, completion_tokens: 3, cost: 0.01 },
		});
	});
	const events = createEventBus();
	const handlers = new Map(),
		commands = new Map(),
		tools = new Map();
	const workflow = createWorkflowIntegration(paths, undefined, { dashboardVisibility() {} });
	workflow.register({
		events,
		on: (name, handler) => handlers.set(name, handler),
		registerMessageRenderer() {},
		registerCommand: (name, command) => commands.set(name, command),
		registerTool: (tool) => tools.set(tool.name, tool),
		getThinkingLevel: () => "low",
		appendEntry() {},
	});
	const model = {
		provider: "test",
		id: "chat",
		api: "openai-completions",
		baseUrl: "https://example.invalid/v1",
		reasoning: true,
		thinkingLevelMap: { low: "low" },
		contextWindow: 64000,
		maxTokens: 8192,
	};
	const notices = [],
		confirmations = [],
		errors = [];
	const finished = Promise.withResolvers();
	const ctx = {
		cwd,
		model,
		mode: "tui",
		hasUI: true,
		isIdle: () => true,
		hasPendingMessages: () => false,
		sessionManager: {
			getEntries: () => [],
			getBranch: () => [],
			getSessionId: () => scope.sessionId,
			getLeafId: () => "entry",
		},
		modelRegistry: {
			getAvailable: () => [model],
			getAll: () => [model],
			getRegisteredProviderConfig: () => undefined,
			getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "fixture" }),
		},
		ui: {
			confirm: async (_, preview) => {
				confirmations.push(preview);
				return true;
			},
			notify(message, level) {
				notices.push(message);
				if (level === "error" || /^compare: (Checks passed|Failed|Stopped|No result chosen|Paused)\./.test(message))
					finished.resolve(message);
			},
		},
	};
	const attachment = await PiFlowAttachment.open(join(root, "flow"), scope);
	const task = { taskId: "1", key: "a".repeat(64), revision: "b".repeat(64), state: "active" };
	const control = { enabled: true };
	const extension = createSubagentWaitExtension({
		ingress: () => ({ branch: () => ({ attachment, workContext: { current: () => control.current } }) }),
		enabled: () => control.enabled,
		tasks: () => [task],
		onError: (error) => errors.push(error),
	});
	extension.factory({ events, on() {} });
	extension.attach(attachment, ctx.sessionManager);
	shutdown = async () => {
		await extension.detach();
		await handlers.get("session_shutdown")({}, ctx);
		await attachment.close();
		assert.deepEqual(errors, []);
	};
	await handlers.get("session_start")({}, ctx);
	let source;
	events.emit(SUBAGENT_WAIT_SOURCE, {
		sessionId: scope.sessionId,
		accept: (value) => {
			source = value;
		},
	});
	const { fleet } = workflow.service;
	const raw = fleet.recipes().find((r) => r.name === assignment.recipe).definition;
	assert.deepEqual(JSON.parse(raw), compare);
	const bridge = fleetBinding(events, scope.sessionId);
	const origin = await bridge.capture();
	const { waits } = attachment;
	return {
		ctx,
		paths,
		events,
		attachment,
		control,
		notices,
		confirmations,
		fleet,
		waits,
		origin,
		service: workflow.service,
		preview: () => fleet.preview(raw, assignment.task),
		start: () => fleet.start(raw, assignment.task),
		command: (args = "") => commands.get("fleet").handler(`compare ${args}${assignment.task}`, ctx),
		fleetCommand: (args) => commands.get("fleet").handler(args, ctx),
		completions: (prefix) => commands.get("fleet").getArgumentCompletions(prefix),
		bindTask: () => waits.deriveWorkBinding(taskWorkBinding(task.key), task.revision, origin, Date.now(), ["subagent"]),
		assign: (options) =>
			events.emit("jouzu:fleet-assignment", {
				...assignment,
				...lane,
				sessionId: scope.sessionId,
				active: () => true,
				remaining: () => 200000,
				...options,
			}),
		tool: (args = assignment) => tools.get("fleet_run").execute("call", args),
		async idle() {
			assert.equal(network.mock.callCount(), 0);
			assert.deepEqual(fleet.runs(), []);
			assert.deepEqual((await waits.authoritySnapshot()).executions, []);
		},
		async verified(owner, campaign = false, tokens = 200000) {
			if (!campaign) assert.match(await finished.promise, /^compare: Checks passed\./);
			const rows = fleet.runs();
			assert.equal(rows.length, 1);
			const [row] = rows;
			assert.equal(row.status, "Checks passed · calls: 5", row.details);
			const run = loadRun(join(paths.stateDir, "fleet-sessions", digest(scope.sessionId)), row.id);
			assert.deepEqual(run.recipe, campaign ? { ...compare, limits: { ...compare.limits, tokens } } : compare);
			assert.equal(run.task, assignment.task);
			assert.equal(run.owner.id, owner.id);
			assert.equal(run.owner.revision, owner.revision);
			assert.deepEqual(run.owner.binding, owner.binding);
			assert.equal(run.destination, campaign ? undefined : cwd);
			assert.equal(row.actions.includes("Apply"), !campaign);
			assert.equal(workers, 4);
			assert.equal(network.mock.callCount(), 5);
			for (const {
				arguments: [, init],
			} of network.mock.calls) {
				const { inputs } = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
				for (const { files } of inputs) assert.deepEqual(Object.keys(files).sort(), Object.keys(before).sort());
			}
			const ids = new Set(run.attempts.map((a) => a.id));
			assert.equal(ids.size, 5);
			const { executions } = await waits.authoritySnapshot();
			assert.equal(executions.length, 5);
			for (const execution of executions) {
				assert.ok(ids.delete(execution.execution));
				assert.equal(execution.workId, owner.id);
				assert.equal(execution.producer, "subagent");
				assert.equal(execution.predicates[0].state, "satisfied");
				const child = source.get(execution.execution);
				assert.equal(child.purpose, "fleet");
				assert.equal(child.status, "completed");
				// Successful exit promotes the temporary fleetReceipt to result.
				assert.ok(child.result);
				assert.deepEqual(JSON.parse(child.result), run.attempts.find((a) => a.id === child.id).answer);
			}
			assert.deepEqual(snapshot(cwd), before);
			return row.id;
		},
	};
}

function checkPreview(preview) {
	for (const line of [
		/Your files change only if you choose Apply changes/,
		/Checks: Python unittest/,
		/Model calls: 4–5 \(retries per unusable reply: 1\)/,
		/Stops after 30 minutes, 500,000 tokens or 24 calls/,
		/Cost limit: none/,
		/coder writes: test\/chat · low effort/,
		/reviewer reads: test\/chat · low effort/,
		/Files sent to the models \(2, [\d.]+ KB\): solution\.py, test_solution\.py/,
		/without network access/,
		/Checks on your current files: 0\/1 passed · failed: .*Error/,
		/missing package, enter another check command/,
	])
		assert.match(preview, line);
	assert.doesNotMatch(preview, / ms\b|sys\.path/);
}

test("Palette Compare requires a fresh preview and writes only on explicit Apply", { skip }, async (t) => {
	const f = await fixture(t);
	await assert.rejects(f.start(), /Preview again/);
	checkPreview(await f.preview());
	await f.idle();
	await f.start();
	const id = await f.verified(f.origin);
	await assert.rejects(f.start(), /Preview again/);
	await f.fleet.action(id, "Apply");
	assert.match(snapshot(f.ctx.cwd)["solution.py"], /^result = 42/);
});

for (const target of ["", "--task 1 "]) {
	test(`/fleet compare ${target}confirms the same preview and binds every child`, { skip }, async (t) => {
		const f = await fixture(t);
		const owner = target ? await f.bindTask() : f.origin;
		await f.command(target);
		assert.equal(f.confirmations.length, 1, f.notices.join("\n"));
		checkPreview(f.confirmations[0]);
		await f.verified(owner);
	});
}

test("fleet_run consumes only the approved assignment and exact campaign binding, without Apply", {
	skip,
}, async (t) => {
	const f = await fixture(t);
	const owner = await f.waits.activateWorkBinding(multiloopWorkBinding(lane), Date.now(), ["subagent"]);
	const charges = [];
	const budget = { reserve: (tokens) => charges.push(tokens), settle: (...usage) => charges.push(usage) };
	await assert.rejects(f.tool(), /matching, approved/);
	f.assign({ ...budget, runTag: "other" });
	await assert.rejects(f.tool(), /no live work binding/);
	f.assign(budget);
	await assert.rejects(f.tool({ ...assignment, task: "different" }), /matching, approved/);
	await f.idle();
	const response = JSON.parse((await f.tool()).content[0].text);
	assert.equal(response.status, "verified");
	assert.match(response.preview, /result = 42/);
	assert.equal(f.confirmations.length, 1);
	await assert.rejects(f.tool(), /matching, approved/);
	assert.deepEqual(charges, [200000, [5 * 19, 5 * 3]]);
	const id = await f.verified(owner, true);
	await assert.rejects(f.fleet.action(id, "Apply"), /unavailable/);
});

// Connect the bundled commands to Fleet on one event bus. Simulate the host's
// admission and setup dialogue, then inspect the actual child requests and bindings.
for (const command of ["goal", "multiloop"])
	test(`bundled /${command} --workflow compare binds every start without sending campaign state`, {
		skip,
	}, async (t) => {
		const f = await fixture(t);
		const { ctx, events, attachment } = f;
		const { createJiti } = await import(
			pathToFileURL(createRequire(import.meta.resolve("@earendil-works/pi-coding-agent")).resolve("jiti")).href
		);
		const entry = inspectReleaseExtensions().resolvedExtensions.find((e) => e.packageName === "pi-multiloop");
		assert.match(entry.path, /\.jouzu\.mts$/);
		const factory = await createJiti(import.meta.url, {
			moduleCache: false,
			alias: { "@sinclair/typebox": createRequire(import.meta.url).resolve("typebox") },
		}).import(entry.path, { default: true });
		let producer, campaign;
		const branch = {
			scope,
			attachment,
			controller: {
				register(value) {
					producer = value;
					return { async changed() {}, dispose() {} };
				},
			},
		};
		const bridge = createMultiloopControllerExtension({
			ingress: () => ({ branch: () => branch }),
			onError: assert.fail,
		});
		const handlers = new Map(),
			commands = new Map(),
			tools = new Map(),
			prompts = [];
		const pi = {
			events,
			on(name, handler) {
				if (!handlers.has(name)) handlers.set(name, []);
				handlers.get(name).push(handler);
			},
			registerMessageRenderer() {},
			appendEntry() {},
			sendMessage() {},
			sendUserMessage: (prompt) => prompts.push(prompt),
			registerTool: (tool) => tools.set(tool.name, tool),
			registerCommand: (name, value) => commands.set(name, value),
		};
		const emit = async (name, data) => {
			for (const handler of handlers.get(name) ?? []) await handler(data, ctx);
		};
		Object.assign(ctx.ui, { setStatus() {}, setWidget() {} });
		events.on("jouzu:fleet-assignment", (value) => {
			campaign = value;
		});
		bridge.factory(pi);
		factory(pi);
		await emit("session_start", {});
		try {
			const goal = command === "goal";
			await commands.get(command).handler(`--workflow compare ${goal ? "--tokens 200k " : ""}${assignment.task}`, ctx);
			let prompt;
			if (goal) {
				const signal = new AbortController().signal;
				const [intent] = await producer.snapshot(signal);
				assert.ok(intent.runnable);
				prompt = (await producer.build(intent, signal)).text;
			} else {
				const id = prompts[0].match(/setup ID ([\da-f-]+)/)[1];
				await emit("message_end", {
					message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: `compare ${id}` }] },
				});
				await emit("input", { source: "interactive", text: "go" });
				const params = {
					workflowSetup: id,
					lane: "bench",
					mode: "optimize",
					verifyCommand: "bench",
					goal: assignment.task,
					acceptanceMode: "keep-revert",
				};
				prompt = (await tools.get("multiloop_start").execute("start", params, undefined, undefined, ctx)).content[0]
					.text;
				assert.match(prompt, /keep-revert/);
			}
			const args = JSON.parse(prompt.split("\n").find((line) => line.startsWith('{"recipe"')));
			assert.deepEqual(args, assignment);
			const owner = f.waits.boundWork(multiloopWorkBinding(campaign));
			await f.idle();
			const result = JSON.parse((await f.tool(args)).content[0].text);
			assert.equal(result.status, "verified", result.evidence);
			assert.equal(await f.verified(owner, true, goal ? 200000 : compare.limits.tokens), result.id);
			assert.equal(campaign.active(), true);
			if (goal) assert.equal(campaign.remaining(), 200000 - 5 * (19 + 3));
			await assert.rejects(f.tool(args), /matching, approved/);
			await assert.rejects(f.fleet.action(result.id, "Apply"), /unavailable/);
		} finally {
			await emit("session_shutdown", {});
		}
	});

test("an approved campaign still requires consent to send the resolved snapshot", { skip }, async (t) => {
	const f = await fixture(t);
	await f.waits.activateWorkBinding(multiloopWorkBinding(lane), Date.now(), ["subagent"]);
	f.ctx.ui.confirm = async () => false;
	f.assign({ reserve: assert.fail, settle: assert.fail });
	await assert.rejects(f.tool(), /not confirmed/);
	await f.idle();
});

test("/fleet requires interactive approval and rechecks the snapshot after confirmation", { skip }, async (t) => {
	const f = await fixture(t);
	f.ctx.hasUI = false;
	await f.command();
	assert.deepEqual(f.confirmations, []);
	f.ctx.hasUI = true;
	f.ctx.ui.confirm = async () => false;
	await f.command();
	await f.idle();
	f.ctx.ui.confirm = async () => {
		writeFileSync(join(f.ctx.cwd, "solution.py"), "result = 1\n");
		return true;
	};
	await f.command();
	assert.match(f.notices.at(-1), /inputs changed/);
	await f.idle();
});

test("Palette rejects stale inputs and owner, and disabled controls prevent dispatch", { skip }, async (t) => {
	const f = await fixture(t);
	await f.preview();
	writeFileSync(join(f.ctx.cwd, "solution.py"), "result = 1\n");
	await assert.rejects(f.start(), /inputs changed/);
	await f.preview();
	f.control.current = await f.bindTask();
	await assert.rejects(f.start(), /inputs changed/);
	await f.preview();
	f.control.enabled = false;
	await assert.rejects(f.start(), /Flow control/);
	f.control.enabled = true;
	await f.preview();
	await f.service.setSubagentsEnabled(false);
	await assert.rejects(f.start(), /Enable subagents/);
	await f.command();
	assert.match(f.notices.at(-1), /Enable subagents/);
	assert.deepEqual(f.confirmations, []);
	await f.idle();
});

test("one unreadable recipe or run leaves the others usable", { skip }, async (t) => {
	const f = await fixture(t);
	const { configDir, stateDir } = f.paths;
	mkdirSync(join(configDir, "fleet"), { recursive: true, mode: 0o700 });
	writeFileSync(join(configDir, "fleet", "recipe-broken.json"), "{", { mode: 0o600 });
	const rows = f.fleet.recipes();
	const broken = rows.find((row) => row.name === "broken");
	assert.equal(broken.unavailable, true);
	assert.match(broken.details, /recipe-broken\.json/);
	assert.equal(rows.length, 10);
	f.fleet.save(JSON.stringify({ ...compare, name: "mine" }));
	assert.ok(f.fleet.recipes().some((row) => row.name === "mine"));

	await f.preview();
	const good = await f.start();
	await f.verified(f.origin);
	const root = join(stateDir, "fleet-sessions", digest(scope.sessionId));
	const bad = "00000000-0000-4000-8000-000000000000";
	mkdirSync(join(root, bad), { mode: 0o700 });
	writeFileSync(join(root, bad, "state.json"), "{}", { mode: 0o600 });
	const runs = f.fleet.runs();
	assert.deepEqual(
		runs.map((row) => row.id),
		[good, bad],
	);
	assert.deepEqual(runs[1].actions, []);
	assert.match(runs[1].label, /Unreadable/);
});

test("files and checks can be chosen for one run, and problems are explained before launch", { skip }, async (t) => {
	const f = await fixture(t);
	const { cwd } = f.ctx;
	const raw = f.fleet.recipes().find((r) => r.name === "compare").definition;
	const preview = (launch) => f.fleet.preview(raw, assignment.task, launch);
	const chosen = await preview({ files: "solution.py", checks: "python3 -m unittest" });
	assert.match(chosen, /Files sent to the models \(1, .*\): solution\.py$/m);
	assert.match(chosen, /Checks: python3 -m unittest/);
	await assert.rejects(f.start(), /Preview again/);
	await assert.rejects(preview({ files: "missing.py" }), /No project file matches missing\.py/);
	await assert.rejects(preview({ checks: "a && b" }), /without a shell/);
	writeFileSync(join(cwd, "logo.png"), Buffer.from([137, 0, 255]));
	assert.match(await preview(), /Left out of the run: logo\.png \(not text\)/);
	await assert.rejects(preview({ files: "logo.png" }), /cannot send logo\.png \(not text\)/);
	writeFileSync(join(cwd, "data.txt"), "x".repeat(60000));
	await assert.rejects(preview(), /too large to send .*In Files, choose/);
	await preview({ files: "solution.py" });
	rmSync(join(cwd, "test_solution.py"));
	await assert.rejects(preview({ files: "solution.py" }), /Enter a check command/);
	await f.idle();
});

test("/fleet explains missing input, lists recipes and accepts file and check options", { skip }, async (t) => {
	const f = await fixture(t);
	await f.fleetCommand("compare");
	assert.match(f.notices.at(-1), /Add what you want done.*\/fleet compare/);
	await f.fleetCommand("nonsense Fix it");
	assert.match(f.notices.at(-1), /No recipe is named nonsense.*adaptive, compare/);
	await f.fleetCommand("compare --files");
	assert.match(f.notices.at(-1), /^Use \/fleet RECIPE/);
	assert.deepEqual(
		f.completions("co").map((item) => item.label),
		["compare", "converge"],
	);
	assert.match(f.completions("adaptive")[0].description, /Try once.*1–5 calls/);
	assert.equal(f.completions("compare Fix"), null);
	f.ctx.ui.confirm = async (title, body) => {
		assert.match(title, /Start compare\?/);
		assert.match(body, /^Fix it\n/);
		assert.match(body, /Checks: python3 -m unittest/);
		assert.match(body, /Files sent to the models \(1,/);
		return false;
	};
	await f.fleetCommand('compare --files solution.py --check "python3 -m unittest" Fix it');
	assert.doesNotMatch(f.notices.at(-1), /python3/);
	await f.idle();
});
