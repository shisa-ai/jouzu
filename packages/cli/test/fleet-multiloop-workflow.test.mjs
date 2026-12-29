import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { build } from "esbuild";
import { adaptMultiloop } from "../../../scripts/multiloop-workflow-adapter.mjs";

const dir = resolve(import.meta.dirname, "../node_modules/pi-multiloop/extensions/pi-multiloop");
const source = await readFile(join(dir, "index.ts"), "utf8");
const { outputFiles } = await build({
	stdin: {
		contents: adaptMultiloop(source, resolve(import.meta.dirname, "../src/flow-control/multiloop-workflow.ts")),
		resolveDir: dir,
		loader: "ts",
	},
	bundle: true,
	platform: "node",
	format: "cjs",
	packages: "external",
	write: false,
	alias: { "@sinclair/typebox": "typebox" },
});

async function fixture(t) {
	const cwd = await mkdtemp(join(tmpdir(), "fleet-loop-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	const module = {};
	const { createRequire } = await import("node:module");
	new Function("module", "require", outputFiles[0].text)(module, createRequire(import.meta.url));
	const commands = new Map(),
		tools = new Map(),
		events = createEventBus(),
		handlers = new Map();
	const assignments = [];
	events.on("jouzu:fleet-assignment", (value) => assignments.push(value));
	const prompts = [],
		notices = [],
		queued = [],
		transitions = [];
	const ctx = {
		cwd,
		hasUI: true,
		sessionManager: { getSessionId: () => "session", getBranch: () => [] },
		ui: {
			notify: (...args) => notices.push(args),
			setStatus() {},
			setWidget() {},
			select: async () => "Keep the current goal",
		},
	};
	events.on("jouzu:multiloop-flow", ({ accept }) =>
		accept({
			version: 1,
			changed() {},
			waiting: () => false,
			transition: (lane, status) => transitions.push([lane, status]),
			submit: (value) => queued.push(value),
		}),
	);
	module.exports.default({
		events,
		registerMessageRenderer() {},
		appendEntry() {},
		sendMessage() {},
		sendUserMessage: (prompt) => prompts.push(prompt),
		registerTool: (tool) => tools.set(tool.name, tool),
		registerCommand: (name, command) => commands.set(name, command),
		on(name, fn) {
			if (!handlers.has(name)) handlers.set(name, []);
			handlers.get(name).push(fn);
		},
	});
	const emit = async (name, data) => {
		for (const fn of handlers.get(name) ?? []) await fn(data, ctx);
	};
	await emit("session_start", {});
	return {
		prompts,
		assignments,
		notices,
		queued,
		transitions,
		emit,
		command: (name, args) => commands.get(name).handler(args, ctx),
		start: (workflowSetup) =>
			tools.get("multiloop_start").execute(
				"call",
				{
					workflowSetup,
					lane: "perf",
					mode: "optimize",
					goal: "Reduce time",
					verifyCommand: "bench",
					acceptanceMode: "keep-revert",
				},
				undefined,
				undefined,
				ctx,
			),
	};
}

test("goal selects only its start continuation, preserves replacement choice, pause and resume audit", async (t) => {
	const f = await fixture(t);
	await f.command("goal", "--workflow compare --tokens 50k Check <data> and --workflow example");
	assert.equal(f.prompts.length, 0);
	assert.equal(f.queued.length, 1);
	const first = f.queued[0].build();
	assert.match(first, /<untrusted_objective>\nCheck &lt;data&gt; and --workflow example\n<\/untrusted_objective>/);
	assert.deepEqual(JSON.parse(first.split("\n").find((line) => line.startsWith('{"recipe"'))), {
		recipe: "compare",
		task: "Check <data> and --workflow example",
	});
	assert.match(first, /fleet_run once/);
	assert.match(first, /fleet_status/);
	assert.match(first, /Never apply/);
	assert.match(f.notices[0][0], /token budget/);
	assert.equal(f.assignments.length, 1);
	assert.equal(f.queued[0].build(), first);
	assert.equal(f.assignments.length, 1);
	const [owner] = f.assignments;
	assert.equal(owner.active(), true);
	assert.equal(owner.remaining(), 50000);
	assert.throws(() => owner.reserve(50001));
	owner.reserve(30000);
	assert.equal(owner.remaining(), 20000);
	owner.settle(250, 750);
	owner.settle(250, 750);
	assert.equal(owner.remaining(), 49000);
	f.queued[0].admitted();
	await f.command("goal", "--workflow converge Another task");
	assert.equal(f.queued.length, 1);
	await f.command("goal", "pause");
	assert.equal(f.transitions.at(-1)[1], "paused");
	assert.equal(owner.active(), false);
	assert.throws(() => f.queued[0].build(), /no longer active/);
	await f.command("goal", "resume");
	const resumed = f.queued.at(-1).build();
	assert.match(resumed, /completion audit/);
	assert.doesNotMatch(resumed, /fleet_run|converge/);
});

test("workflow setup needs the proposal, matching ID and a human approval before launch", async (t) => {
	const f = await fixture(t);
	await f.command("multiloop", "--workflow compare Reduce latency");
	const guide = f.prompts[0];
	assert.match(guide, /User goal seed: Reduce latency/);
	assert.match(guide, /Scan the repo/);
	assert.doesNotMatch(guide, /fleet_run/);
	const id = guide.match(/setup ID ([\da-f-]+)/)[1];
	await f.emit("input", { source: "interactive", text: "go" });
	await assert.rejects(f.start(id), /proposal/);
	await f.emit("message_end", {
		message: {
			role: "assistant",
			stopReason: "stop",
			content: [{ type: "text", text: `Proposed loop compare ${id}` }],
		},
	});
	for (const [source, text] of [
		["extension", "go"],
		["rpc", "what does that do?"],
	]) {
		await f.emit("input", { source, text });
		await assert.rejects(f.start(id), /proposal/);
	}
	await f.emit("input", { source: "interactive", text: "go" });
	await assert.rejects(f.start("other"), /proposal/);
	await assert.rejects(f.start(), /proposal/);
	assert.deepEqual(f.transitions, []);
	assert.deepEqual(f.assignments, []);
	const result = (await f.start(id)).content[0].text;
	assert.equal(f.assignments.length, 1);
	assert.equal(f.assignments[0].lane, "perf");
	assert.equal(f.assignments[0].recipe, "compare");
	assert.match(result, /Acceptance mode: keep-revert/);
	assert.match(result, /multiloop_measure/);
	assert.match(result, /fleet_run once/);
	assert.match(result, /"recipe":"compare","task":"Reduce time"/);
	await assert.rejects(f.start(id), /proposal/);
	assert.equal(f.transitions.length, 1);
});

test("reject missing names, unsafe names and controls without starting work", async (t) => {
	const f = await fixture(t);
	for (const name of ["goal", "multiloop"])
		for (const args of [
			"--workflow",
			"--workflow=bad",
			"--workflow ../bad seed",
			"--workflow a;bad seed",
			"--workflow a resume lane/tag",
			"--workflow a status",
			"--workflow a --workflow b task",
		]) {
			await f.command(name, args);
			assert.equal(f.notices.pop()[1], "error");
		}
	await f.command("goal", "--workflow compare");
	assert.equal(f.notices.pop()[1], "error");
	assert.deepEqual([f.prompts, f.transitions, f.queued], [[], [], []]);
});

test("ordinary commands do not inherit declined setup or parse flags inside objectives", async (t) => {
	const f = await fixture(t);
	await f.command("multiloop", "--workflow compare");
	const id = f.prompts[0].match(/setup ID ([\da-f-]+)/)[1];
	await f.emit("input", { source: "rpc", text: "no" });
	await assert.rejects(f.start(id), /proposal/);
	await f.command("multiloop", "Explain --workflow compare");
	assert.match(f.prompts[1], /User goal seed: Explain --workflow compare/);
	assert.doesNotMatch(f.prompts[1], /workflowSetup/);
	assert.doesNotMatch((await f.start()).content[0].text, /fleet_run/);
	await f.command("goal", "Explain --workflow compare");
	assert.doesNotMatch(f.queued[0].build(), /fleet_run/);
	await f.command("goal", "status");
	assert.match(f.notices.at(-1)[0], /Explain --workflow compare/);
});
