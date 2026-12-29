import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { builtin } from "../dist/fleet/recipe.js";
import { loadRun } from "../dist/fleet/runtime.js";
import { sandboxProblem, snapshot } from "../dist/fleet/workspace.js";
import { multiloopWorkBinding } from "../dist/flow-control/multiloop-producer.js";
import { PiFlowAttachment } from "../dist/flow-control/pi-attachment.js";
import {
	createSubagentWaitExtension,
	fleetBinding,
	SUBAGENT_WAIT_SOURCE,
} from "../dist/flow-control/subagent-waits.js";
import { taskWorkBinding } from "../dist/flow-control/task-producer.js";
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
			inputs.length === 2
				? { pick: 0, reason: "Both pass the project check." }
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
				if (level === "error" || / · (verified|failed|cancelled|abstained|paused) · /.test(message))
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
		async verified(owner, campaign = false) {
			if (!campaign) assert.match(await finished.promise, / · verified · /);
			const rows = fleet.runs();
			assert.equal(rows.length, 1);
			const [row] = rows;
			assert.equal(row.status, "verified · 7 starts", row.details);
			const run = loadRun(join(paths.stateDir, "fleet-sessions", digest(scope.sessionId)), row.id);
			assert.deepEqual(run.recipe, campaign ? { ...compare, limits: { ...compare.limits, tokens: 200000 } } : compare);
			assert.equal(run.task, assignment.task);
			assert.equal(run.owner.id, owner.id);
			assert.equal(run.owner.revision, owner.revision);
			assert.deepEqual(run.owner.binding, owner.binding);
			assert.equal(run.destination, campaign ? undefined : cwd);
			assert.equal(row.actions.includes("Apply"), !campaign);
			assert.equal(workers, 4);
			assert.equal(network.mock.callCount(), 7);
			const ids = new Set(run.attempts.map((a) => a.id));
			assert.equal(ids.size, 7);
			const { executions } = await waits.authoritySnapshot();
			assert.equal(executions.length, 7);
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
	const l = compare.limits;
	assert.match(preview, /Writes: preview; manual apply/);
	assert.ok(preview.includes(`${l.starts} starts · concurrency ${l.concurrency} · timeout ${l.timeoutMs} ms`));
	assert.ok(preview.includes(`${l.tokens} tokens · ${l.output} output per start`));
	assert.match(preview, /Role coder .*test\/chat/);
	assert.match(preview, /Role reviewer .*test\/chat/);
	assert.match(preview, /Checks project/);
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
	assert.deepEqual(charges, [200000, [7 * 19, 7 * 3]]);
	const id = await f.verified(owner, true);
	await assert.rejects(f.fleet.action(id, "Apply"), /unavailable/);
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
