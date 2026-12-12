import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
	applyMultiloopWaitSkill as applyPinnedMultiloop,
	applyInstalledMultiloopWaitSkill as checkInstalledMultiloop,
} from "../../../scripts/apply-multiloop-wait-skill.mjs";
import {
	extensionPatchFixture,
	multiloopPredecessors,
	sha256,
} from "../../../scripts/fixtures/extension-flow-patch.mjs";

const root = resolve(import.meta.dirname, "../../..");
const candidate = process.env.JOUZU_MULTILOOP_SOURCE
	? await extensionPatchFixture({ after }, "multiloop", process.env.JOUZU_MULTILOOP_SOURCE)
	: undefined;
if (candidate) await candidate.apply(candidate.packageRoot);
const packageRoot = candidate?.packageRoot ?? join(root, "packages/cli/node_modules/pi-multiloop");
const applyMultiloopWaitSkill = candidate?.apply ?? applyPinnedMultiloop;
const applyInstalledMultiloopWaitSkill = candidate
	? (checkOnly) => candidate.apply(packageRoot, checkOnly)
	: checkInstalledMultiloop;
async function fixture(t) {
	await applyInstalledMultiloopWaitSkill(true);
	const outputDir = await mkdtemp(join(root, "packages/cli/node_modules/.jouzu-loop-test-"));
	const cwd = await mkdtemp(join(tmpdir(), "jouzu-loop-flow-"));
	const priorTasks = process.env.PI_TASKS;
	process.env.PI_TASKS = join(cwd, "tasks.json");
	t.after(async () => {
		if (priorTasks === undefined) delete process.env.PI_TASKS;
		else process.env.PI_TASKS = priorTasks;
		await rm(outputDir, { recursive: true, force: true });
		await rm(cwd, { recursive: true, force: true });
	});
	const installed = join(packageRoot, "extensions/pi-multiloop");
	const output = join(outputDir, "loop.mjs");
	await build({
		stdin: {
			contents: `export { default } from ${JSON.stringify(join(installed, "index.ts"))}; export * from ${JSON.stringify(join(installed, "jouzu-flow.ts"))};`,
			resolveDir: root,
			loader: "ts",
		},
		bundle: true,
		platform: "node",
		format: "esm",
		packages: "external",
		// Pi maps legacy extension imports to its modern TypeBox package.
		alias: { "@sinclair/typebox": "typebox" },
		outfile: output,
		logLevel: "silent",
	});
	const module = await import(pathToFileURL(output).href);
	const tools = new Map(),
		handlers = new Map(),
		commands = new Map(),
		sends = [],
		notifications = [],
		statuses = new Map(),
		labelEvents = [],
		messages = [];
	const bus = new EventEmitter();
	const pi = {
		events: {
			on(name, handler) {
				bus.on(name, handler);
				return () => bus.off(name, handler);
			},
			emit(name, data) {
				if (name === "jouzu:workflow-start") labelEvents.push(data);
				bus.emit(name, data);
			},
		},
		on(name, handler) {
			const list = handlers.get(name) ?? [];
			list.push(handler);
			handlers.set(name, list);
		},
		registerTool(tool) {
			tools.set(tool.name, tool);
		},
		registerCommand(name, command) {
			commands.set(name, command);
		},
		registerMessageRenderer() {},
		sendMessage(message) {
			messages.push(message);
		},
		sendUserMessage(text) {
			sends.push(text);
		},
	};
	module.default(pi);
	const ctx = {
		cwd,
		hasUI: false,
		hasPendingMessages: () => false,
		sessionManager: { getSessionId: () => "session", getEntries: () => [], getBranch: () => [] },
		ui: {
			setStatus(key, value) {
				if (value === undefined) statuses.delete(key);
				else statuses.set(key, value);
			},
			setWidget() {},
			notify(text) {
				notifications.push(text);
			},
		},
	};
	const emit = async (name, event = {}) => {
		for (const fn of handlers.get(name) ?? []) await fn(event, ctx);
	};
	const execute = (name, args) => tools.get(name).execute("tool", args, undefined, undefined, ctx);
	return {
		labelEvents,
		messages,
		events: pi.events,
		statuses,
		handlers,
		...module,
		ctx,
		emit,
		execute,
		sends,
		notifications,
		command: (name, args) => commands.get(name).handler(args, ctx),
	};
}

test("workflow labels announce confirmed starts without a flow host, not iterations", async (t) => {
	const f = await fixture(t);
	await f.emit("session_start");
	assert.equal(f.labelEvents.length, 0);
	await f.execute("multiloop_start", { lane: "labels", runTag: "test", mode: "research", goal: "Study labels" });
	assert.equal(f.labelEvents.length, 1);
	assert.equal(f.labelEvents[0].objective, "Study labels");
	assert.equal(f.labelEvents[0].session, "session");
	await f.execute("multiloop_iterate", { lane: "labels", runTag: "test", hypothesis: "Test" });
	assert.equal(f.labelEvents.length, 1);
	await f.command("goal", "Implement labels");
	assert.equal(f.labelEvents.at(-1).objective, "Implement labels");
});

test("multiloop activity stays session-scoped and completion still requires finished tasks", async (t) => {
	const f = await fixture(t);
	let invalidations = 0;
	f.events.on("multiloop:activity:changed", () => invalidations++);
	const activity = (sessionId = "session") => {
		let snapshot;
		f.events.emit("multiloop:activity", {
			version: 1,
			sessionId,
			respond: (value) => {
				snapshot = value;
			},
		});
		assert.equal(snapshot?.availability, "available");
		return snapshot;
	};
	await f.command("goal", "Finish activity checks");
	assert.equal(activity().runs[0].status, "running");
	assert.deepEqual(activity("another-session").runs, []);
	await f.command("goal", "pause");
	assert.equal(activity().runs[0].status, "paused");
	await f.command("goal", "resume");
	assert.equal(activity().runs[0].status, "running");
	const task = { id: "1", subject: "Verify completion", status: "pending" };
	await writeFile(join(f.ctx.cwd, "tasks.json"), JSON.stringify({ tasks: [task] }));
	const blocked = await f.execute("update_goal", { status: "complete" });
	assert.match(blocked.content[0].text, /Not marking the goal complete/);
	assert.equal(activity().runs[0].status, "running");
	task.status = "completed";
	await writeFile(join(f.ctx.cwd, "tasks.json"), JSON.stringify({ tasks: [task] }));
	const result = await f.execute("update_goal", { status: "complete" });
	assert.match(result.content[0].text, /marked complete/);
	assert.equal(activity().runs[0].status, "completed");
	assert.deepEqual(activity("another-session").runs, []);
	assert.equal(f.notifications.filter((text) => text.startsWith("Goal complete")).length, 1);
	assert.deepEqual(f.messages, [], "completion summaries do not become model messages");
	assert.equal(f.labelEvents.length, 2, "start and resume announce labels, not completion or activity reads");
	assert.ok(invalidations >= 4);
});

test("installed multiloop reconnects its host on tree navigation", async (t) => {
	const f = await fixture(t);
	assert.equal(f.handlers.has("session_tree"), true);
	await f.emit("session_tree");
});
test("installed multiloop submits lazy per-lane continuations and preserves live waits on status turns", async (t) => {
	const f = await fixture(t),
		intents = new Map(),
		changes = [];
	let waiting = true,
		submits = 0;
	const detach = f.attachMultiloopFlow("session", {
		version: 1,
		submit(intent) {
			submits++;
			intents.set(intent.lane.lane, intent);
		},
		waiting: (lane) => waiting && lane.lane === "waiting",
		changed: (lanes) => changes.push(lanes),
	});
	t.after(detach);
	assert.throws(() => f.attachMultiloopFlow("session", {}));
	await f.execute("multiloop_start", { lane: "waiting", runTag: "run", mode: "research", goal: "Wait for process" });
	await f.emit("agent_start");
	await f.emit("tool_call");
	await f.emit("agent_end");
	assert.equal(submits, 1);
	assert.deepEqual(f.sends, []);
	const first = intents.get("waiting");
	assert.match(first.build(), /Wait for process/);
	first.admitted();
	for (let i = 0; i < 3; i++) {
		await f.emit("input", { source: "interactive", text: "status?" });
		await f.emit("agent_start");
		await f.emit("agent_end");
	}
	assert.equal(changes.at(-1)[0].lane, "waiting");
	assert.equal(
		f.notifications.some((text) => text.includes("no tool calls")),
		false,
	);
	assert.deepEqual(f.sends, []);
	waiting = false;
	intents.get("waiting").admitted();
	await f.emit("agent_start");
	await f.emit("agent_end");
	assert.deepEqual(changes.at(-1), []);
	assert.match(f.notifications.at(-1), /no tool calls/);
	assert.throws(() => first.build(), /no longer active/);
	assert.throws(() => first.admitted(), /no longer active/);
});

test("installed multiloop re-drives a running goal after a task or native continuation turn", async (t) => {
	const f = await fixture(t),
		intents = [];
	const detach = f.attachMultiloopFlow("session", {
		version: 1,
		submit: (intent) => intents.push(intent),
		waiting: () => false,
		changed() {},
	});
	t.after(detach);
	await f.command("goal", "Complete all experiments");
	intents.at(-1).admitted();
	await f.emit("agent_start");
	await f.emit("tool_call");
	await f.emit("agent_end");
	const before = intents.length;
	// A task or native compaction continuation wins the next turn. It does not call
	// the multiloop admission callback or any multiloop tool.
	await f.emit("agent_start");
	await f.emit("tool_call");
	await f.emit("agent_end");
	assert.equal(intents.length, before + 1);
	assert.match(intents.at(-1).build(), /Complete all experiments/);
	assert.deepEqual(f.sends, []);
	await f.emit("input", { source: "interactive", text: "Do not continue" });
	await f.emit("agent_start");
	await f.emit("agent_end");
	assert.equal(intents.length, before + 1, "user suppression must not submit a new continuation");
	await f.command("goal", "pause");
	await f.emit("agent_start");
	await f.emit("tool_call");
	await f.emit("agent_end");
	assert.equal(intents.length, before + 1, "a paused goal must not restart");
});

test("installed multiloop keeps explicit pause authoritative while waiting", async (t) => {
	const f = await fixture(t),
		changes = [];
	const detach = f.attachMultiloopFlow("session", {
		version: 1,
		submit() {},
		waiting: () => true,
		changed: (lanes) => changes.push(lanes),
	});
	t.after(detach);
	await f.execute("multiloop_start", { lane: "waiting", runTag: "run", mode: "research", goal: "Wait" });
	await f.execute("multiloop_pause", { target: "waiting/run" });
	assert.deepEqual(changes.at(-1), []);
	assert.equal(f.multiloopFlow("another-session"), undefined);
});

test("installed multiloop suspends only waiting lanes and submits compaction intent without sending", async (t) => {
	const f = await fixture(t),
		intents = [],
		changes = [];
	const detach = f.attachMultiloopFlow("session", {
		version: 1,
		submit: (intent) => intents.push(intent),
		waiting: (lane) => lane.lane === "blocked",
		changed: (lanes) => changes.push(lanes),
	});
	t.after(detach);
	for (const lane of ["blocked", "stalled"])
		await f.execute("multiloop_start", { lane, runTag: "run", mode: "research", goal: lane });
	await f.emit("agent_start");
	await f.emit("tool_call");
	await f.emit("agent_end");
	assert.equal(intents.length, 2);
	intents[0].admitted();
	await f.emit("agent_start");
	await f.emit("agent_end");
	assert.deepEqual(changes.at(-1), [{ lane: "blocked", runTag: "run" }]);
	await f.emit("input", { source: "interactive", text: "status?" });
	await f.emit("agent_start");
	await f.emit("session_before_compact", { reason: "threshold", willRetry: false });
	await f.emit("session_compact", { reason: "threshold", willRetry: false, compactionEntry: { id: "compacted" } });
	await f.emit("agent_end");
	assert.equal(intents.at(-1).reason, "compaction-resume");
	assert.match(intents.at(-1).build(), /compacted/);
	assert.deepEqual(f.sends, []);
});

test("installed commands await campaign transitions and route explicit resumes through admission", async (t) => {
	const f = await fixture(t),
		transitions = [],
		intents = [];
	const detach = f.attachMultiloopFlow("session", {
		version: 1,
		submit: (intent) => intents.push(intent),
		waiting: () => true,
		changed() {},
		async transition(lane, status) {
			transitions.push({ ...lane, status });
		},
	});
	t.after(detach);
	await f.execute("multiloop_start", { lane: "command", runTag: "run", mode: "research", goal: "Await result" });
	await f.command("multiloop", "pause command/run");
	await f.command("multiloop", "resume command/run");
	assert.equal(intents.at(-1).reason, "explicit-resume");
	assert.match(intents.at(-1).build(), /Await result/);
	await f.command("multiloop", "archive command/run");
	assert.deepEqual(
		transitions.map((x) => x.status),
		["active", "paused", "active", "stopped"],
	);
	await f.command("goal", "Test campaign commands");
	assert.equal(intents.at(-1).reason, "goal-start");
	assert.doesNotMatch(intents.at(-1).build(), /multiloop_log/);
	assert.match(intents.at(-1).build(), /Report progress in your replies/);
	await f.command("goal", "pause");
	await f.command("goal", "resume");
	assert.equal(intents.at(-1).reason, "goal-resume");
	await f.command("goal", "clear");
	assert.equal(transitions.at(-1).status, "paused");
	const lane = transitions.at(-1);
	await f.command("multiloop", `rm ${lane.lane}/${lane.runTag}`);
	assert.equal(transitions.at(-1).status, "stopped");
	assert.deepEqual(f.sends, []);
});

test("an exhausted goal refuses tool and command resumes before activating the lane", async (t) => {
	const f = await fixture(t);
	const transitions = [];
	const intents = [];
	t.after(
		f.attachMultiloopFlow("session", {
			version: 1,
			submit: (intent) => intents.push(intent),
			waiting: () => false,
			changed() {},
			async transition(lane, status) {
				transitions.push({ ...lane, status });
			},
		}),
	);
	await f.command("goal", "--tokens 1 Check limits");
	intents.at(-1).admitted();
	await f.emit("agent_start");
	await f.emit("agent_end", { messages: [{ role: "assistant", usage: { input: 2, output: 1 } }] });
	const paused = transitions.at(-1);
	assert.equal(paused.status, "paused");
	const target = `${paused.lane}/${paused.runTag}`;
	const result = await f.execute("multiloop_resume", { target });
	assert.match(result.content[0].text, /Goal token budget reached/);
	await f.command("multiloop", `resume ${target}`);
	assert.match(f.notifications.at(-1), /Goal token budget reached/);
	assert.equal(transitions.at(-1), paused);
	assert.equal(intents.length, 1);
});

for (const persistent of [false, true])
	test(`saved budget recovery after restart, persistent=${persistent}`, async (t) => {
		const f = await fixture(t);
		let policy;
		f.events.on("jouzu:persistent-goal-options", (options) =>
			Object.assign(options, { args: "--tokens 3 Test restart", persistence: { durationMs: 5000 } }),
		);
		f.events.on("jouzu:persistent-goal", (value) => {
			if (value.active) policy = value;
		});
		await f.command("goal", persistent ? "--persistent Test restart" : "--tokens 3 Test restart");
		await f.emit("agent_start");
		const message = { role: "assistant", usage: { input: 2, output: 1 } };
		await f.emit("message_end", { message });
		// A deadline can expire while the assistant's tool is still running.
		if (persistent) await policy.pause();
		await f.emit("turn_end", { message });
		await f.emit("agent_end", { messages: persistent ? [] : [message] });
		const reopened = await fixture(t);
		reopened.ctx.cwd = f.ctx.cwd;
		await reopened.emit("session_start");
		await reopened.command("goal", "resume");
		assert.match(reopened.notifications.at(-1), /Goal token budget reached/);
		await reopened.command("goal", "tokens");
		assert.doesNotMatch(reopened.notifications.at(-1), /No goal/);
		await reopened.command("goal", persistent ? "tokens 4" : "tokens off");
		await reopened.command("goal", "resume");
		assert.equal(reopened.statuses.get("multiloop"), "multiloop: 1 running");
	});

test("goal and measured loop lifecycle immediately update footer status", async (t) => {
	const f = await fixture(t);
	await f.command("goal", "Finish the status test");
	assert.equal(f.statuses.get("multiloop"), "multiloop: 1 running");
	await f.command("goal", "pause");
	assert.equal(f.statuses.get("multiloop"), "multiloop: 1 paused");
	await f.command("goal", "resume");
	assert.equal(f.statuses.get("multiloop"), "multiloop: 1 running");
	await f.command("goal", "stop");
	assert.equal(f.statuses.get("multiloop"), "multiloop: 1 stopped");
	await f.execute("multiloop_start", { lane: "measured", runTag: "run", mode: "research", goal: "Check the status" });
	assert.equal(f.statuses.get("multiloop"), "multiloop: 1 running, 1 stopped");
	await f.command("multiloop", "pause measured/run");
	assert.equal(f.statuses.get("multiloop"), "multiloop: 1 paused, 1 stopped");
	await f.command("multiloop", "resume measured/run");
	assert.equal(f.statuses.get("multiloop"), "multiloop: 1 running, 1 stopped");
	await f.command("multiloop", "stop measured/run");
	assert.equal(f.statuses.get("multiloop"), "multiloop: 2 stopped");
	await f.command("multiloop", "archive measured/run");
	assert.equal(f.statuses.get("multiloop"), "multiloop: 1 stopped");
	await f.command("goal", "resume");
	const result = await f.execute("update_goal", { status: "complete" });
	assert.match(result.content[0].text, /marked complete/);
	assert.equal(f.statuses.get("multiloop"), "multiloop: 1 completed");
	await f.emit("session_start");
	assert.equal(f.statuses.get("multiloop"), undefined);
});

test("installed multiloop drives natively while the host reports flow control off", async (t) => {
	const f = await fixture(t),
		intents = [],
		changes = [],
		transitions = [];
	let live = false;
	const detach = f.attachMultiloopFlow("session", {
		version: 1,
		live: () => live,
		submit: (intent) => intents.push(intent),
		waiting: () => false,
		changed: (lanes) => changes.push(lanes),
		transition: async (lane, status) => transitions.push({ ...lane, status }),
	});
	t.after(detach);
	// Lifecycle and status still route while off, so flow control keeps the lane state it needs back.
	await f.command("goal", "Offline campaign");
	assert.deepEqual(intents, []);
	assert.equal(f.sends.length, 1);
	assert.match(f.sends.at(-1), /Offline campaign/);
	assert.equal(transitions.at(-1).status, "active");
	assert.equal(changes.at(-1)[0].lane, "offline-campaign");
	await f.command("goal", "pause");
	assert.equal(transitions.at(-1).status, "paused");
	live = true;
	await f.command("goal", "resume");
	assert.equal(intents.at(-1).reason, "goal-resume");
	assert.equal(f.sends.length, 1, "a live host drives the continuation instead of sending it natively");
});

test("installed multiloop drives its lanes again when a flow gate clears", async (t) => {
	const f = await fixture(t),
		intents = [];
	let waiting = true;
	let gates;
	const detach = f.attachMultiloopFlow("session", {
		version: 1,
		submit: (intent) => intents.push(intent),
		waiting: () => waiting,
		retained: () => false,
		onGateChange(listener) {
			gates = listener;
			return () => {
				gates = undefined;
			};
		},
		changed() {},
	});
	t.after(detach);
	await f.emit("session_start");
	assert.equal(typeof gates, "function");
	await f.execute("multiloop_start", { lane: "gated", runTag: "run", mode: "research", goal: "Wait on a gate" });
	await f.emit("agent_start");
	await f.emit("agent_end");
	assert.equal(intents.length, 1);
	intents[0].admitted();
	// A lane whose continuation was never submitted has no release to wait for, so a cleared gate
	// has to drive it again through the extension's own auto-continue path.
	waiting = false;
	gates({ lane: "gated", runTag: "run" });
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(intents.length, 2);
	assert.equal(intents[1].reason, "auto-continue:flow-gate-clear");
	assert.match(intents[1].build(), /Wait on a gate/);
	await f.emit("session_shutdown");
});

test("automatic goal continuation preserves a pending explicit request", async (t) => {
	const f = await fixture(t);
	const intents = [];
	let retained = false;
	const detach = f.attachMultiloopFlow("session", {
		version: 1,
		submit(intent) {
			retained = true;
			intents.push(intent);
		},
		waiting: () => false,
		retained: () => retained,
		changed() {},
	});
	t.after(detach);
	await f.command("goal", "Finish the requested objective");
	assert.equal(intents.length, 1);
	assert.equal(intents[0].reason, "goal-start");
	await f.emit("agent_end");
	assert.equal(intents.length, 1, "an unrelated turn must not replace the pending command");
	retained = false;
	intents[0].admitted();
	await f.emit("agent_start");
	await f.emit("tool_call");
	await f.emit("agent_end");
	assert.equal(intents.length, 2, "automatic continuation resumes after the request is consumed");
	assert.match(intents[1].reason, /^auto-continue:/);
	assert.match(intents[1].build(), /Finish the requested objective/);
});

test("installed multiloop gate-change upgrade replaces only the pinned preceding source", async (t) => {
	const installed = join(packageRoot, "extensions/pi-multiloop/index.ts");
	const source = await readFile(installed, "utf8");
	const previous = multiloopPredecessors(source).previousAfter;
	const lock = JSON.parse(await readFile(join(root, "upstream/multiloop-wait-skill/patch.lock.json"), "utf8"));
	assert.equal(sha256(previous), lock.extension.previousAfter);
	const target = await mkdtemp(join(root, "packages/cli/node_modules/.jouzu-loop-upgrade-"));
	t.after(() => rm(target, { recursive: true, force: true }));
	await mkdir(join(target, "extensions/pi-multiloop"), { recursive: true });
	await writeFile(join(target, "package.json"), JSON.stringify({ name: "pi-multiloop", version: lock.version }));
	for (const path of [
		"skills/multiloop/SKILL.md",
		"extensions/pi-multiloop/index.ts",
		"extensions/pi-multiloop/lanes.ts",
		"extensions/pi-multiloop/jouzu-flow.ts",
	]) {
		await mkdir(join(target, path, ".."), { recursive: true });
		await writeFile(join(target, path), await readFile(join(packageRoot, path)));
	}
	await writeFile(join(target, "extensions/pi-multiloop/index.ts"), previous);
	await applyMultiloopWaitSkill(target);
	assert.equal(await readFile(join(target, "extensions/pi-multiloop/index.ts"), "utf8"), source);
	assert.equal(await applyMultiloopWaitSkill(target, true), 0);
	const preceding = multiloopPredecessors(source).retainedPreviousAfter;
	assert.equal(sha256(preceding), lock.extension.retainedPreviousAfter);
	await writeFile(join(target, "extensions/pi-multiloop/index.ts"), preceding);
	await assert.rejects(applyMultiloopWaitSkill(target, true), /hash differs/);
	assert.equal(await applyMultiloopWaitSkill(target), 1);
	assert.equal(await readFile(join(target, "extensions/pi-multiloop/index.ts"), "utf8"), source);
	assert.equal(await applyMultiloopWaitSkill(target, true), 0);
});
