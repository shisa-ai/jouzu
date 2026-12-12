import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createPersistentExtension, parseLimits } from "../dist/persistent.js";
import { assembledSession, capturedNotices, installedProducerExtensions } from "./fixtures/flow-assembly.mjs";

test("persistent limits reject accidental unlimited or ambiguous requests", () => {
	assert.deepEqual(parseLimits("--tokens=2.5M --time 4h Fix it"), {
		tokens: 2500000,
		durationMs: 14400000,
		rest: "Fix it",
	});
	assert.equal(parseLimits("--time 1.001s").durationMs, 1001);
	for (const input of [
		"--tokens 1.0000000000000001",
		"--tokens 0",
		"--time -2m",
		"--time 3",
		"--time 720h",
		"--time 3s --time 1s",
		"--tokens x",
		"--token 3",
		"--tokens 2.1",
	])
		assert.equal(parseLimits(input), undefined, input);
});

test("persistent session charges usage across restoration and respects custom prompts", async () => {
	const branch = [];
	const callbacks = {};
	let aborted = 0;
	const ctx = {
		sessionManager: { getBranch: () => branch, getSessionId: () => "a" },
		ui: { setStatus() {}, notify() {} },
		abort() {
			aborted++;
		},
	};
	const init = () => {
		createPersistentExtension().factory({
			events: { on() {} },
			on: (key, fn) => {
				callbacks[key] = fn;
			},
			appendEntry: (customType, data) => branch.push({ type: "custom", customType, data }),
			registerCommand: (_, command) => {
				callbacks.command = command.handler;
			},
		});
		callbacks.session_start({}, ctx);
	};
	const prompt = (more = {}) => {
		const systemPromptOptions = { appendSystemPrompt: "Original", ...more };
		callbacks.before_agent_start({ systemPromptOptions }, ctx);
		return systemPromptOptions.appendSystemPrompt;
	};
	init();
	assert.equal(prompt(), "Original");
	await callbacks.command("on --tokens 12", ctx);
	assert.equal(prompt({ customPrompt: "Private" }), "Original");
	assert.equal(prompt({ forceSystemPrompt: "Private" }), "Original");
	assert.match(prompt(), /Remaining tokens: 12/);
	const turn = () =>
		callbacks.turn_end({ message: { role: "assistant", stopReason: "toolUse", usage: { input: 5, output: 1 } } }, ctx);
	turn();
	callbacks.session_shutdown();
	init();
	assert.match(prompt(), /Remaining tokens: 6/);
	callbacks.agent_start({}, ctx);
	turn();
	assert.equal(aborted, 1);
	assert.equal(prompt(), "Original");
	callbacks.session_shutdown();
});

test("a goal stops the tool loop at its own token cap without spending the session budget", async () => {
	const callbacks = {};
	let aborted = 0;
	const ctx = {
		sessionManager: { getBranch: () => [], getSessionId: () => "a" },
		ui: { setStatus() {}, notify() {} },
		abort() {
			aborted++;
		},
	};
	createPersistentExtension().factory({
		events: {
			on(name, fn) {
				callbacks[name] = fn;
			},
		},
		on(name, fn) {
			callbacks[name] = fn;
		},
		appendEntry() {},
		registerCommand: (_, command) => {
			callbacks.command = command.handler;
		},
	});
	callbacks.session_start({}, ctx);
	await callbacks.command("on --tokens 20", ctx);
	callbacks["jouzu:persistent-goal"]({ sessionId: "a", active: true, remaining: () => 8 });
	callbacks.before_agent_start({ systemPromptOptions: {} }, ctx);
	const turn = () =>
		callbacks.turn_end({ message: { role: "assistant", stopReason: "toolUse", usage: { input: 3, output: 1 } } }, ctx);
	turn();
	assert.equal(aborted, 0);
	turn();
	assert.equal(aborted, 1);
	callbacks["jouzu:persistent-goal"]({ sessionId: "a", active: false });
	const systemPromptOptions = {};
	callbacks.before_agent_start({ systemPromptOptions }, ctx);
	assert.match(systemPromptOptions.appendSystemPrompt, /Remaining tokens: 20/);
	callbacks.session_shutdown();
});

test("session persistence reaches provider requests once, then turns off", async (t) => {
	const f = await assembledSession(t, {
		producerExtensions: [...(await installedProducerExtensions({ freshMultiloop: true })), createPersistentExtension()],
	});
	const notices = capturedNotices(f.session);
	const output = t.mock.method(console, "log", () => {});
	await f.session.prompt("/persistent on --tokens 500k --time 1h");
	assert.match(output.mock.calls.at(-1).arguments[0], /500000/);
	await f.session.prompt("/persistent on --time wrong");
	assert.match(notices.at(-1).text, /Use \/persistent/);
	await f.session.prompt("Do the work");
	await f.session.prompt("Review it");
	await f.session.prompt("/persistent off");
	await f.session.prompt("Next task");
	assert.deepEqual(
		f.bodies.map((b) => JSON.stringify(b).split("<persistent_mode>").length - 1),
		[1, 1, 0],
	);
	assert.deepEqual(f.errors, []);
});

test("persistent goal keeps its own policy across pause and resume, then clears it on completion", async (t) => {
	const f = await assembledSession(t, {
		producerExtensions: [...(await installedProducerExtensions({ freshMultiloop: true })), createPersistentExtension()],
		script: [{ toolCalls: [{ name: "update_goal", arguments: { status: "complete" } }] }, { text: "Done" }],
	});
	const notices = capturedNotices(f.session);
	const release = holdDispatch(t, f);
	await f.session.prompt("/goal --persistent --time bad Fix");
	assert.match(notices.at(-1).text, /Use \/goal/);
	await f.session.prompt("/goal --persistent --time 1h --tokens 30k Verify fixture");
	const id = notices.at(-1).text.match(/Goal started: (\S+)/)[1];
	const state = async () => JSON.parse(await readFile(join(f.root, ".multiloop/active", id, "state.json"), "utf8"));
	assert.equal((await state()).goal, "Verify fixture");
	assert.equal((await state()).tokenBudget, 30000);
	const initial = (await state()).persistence;
	assert.equal(initial.durationMs, 3600000);
	const output = t.mock.method(console, "log", () => {});
	await f.session.prompt("/goal pause");
	await f.session.prompt("/persistent status");
	assert.doesNotMatch(output.mock.calls.at(-1).arguments[0], /Persistent goal/);
	release();
	await f.session.prompt("/goal resume");
	await f.ingress.wakeProducers();
	await f.session.waitForIdle();
	assert.equal(f.bodies[0].messages[0].role, "system");
	assert.match(JSON.stringify(f.bodies[0].messages[0]), /<persistent_mode>/);
	assert.match(JSON.stringify(f.bodies[0].messages[0]), /Remaining tokens: 30000/);
	assert.equal((await state()).status, "completed");
	assert.ok((await state()).persistence.since > initial.since);
	await f.session.prompt("Independent question");
	assert.doesNotMatch(JSON.stringify(f.bodies.at(-1).messages[0]), /<persistent_mode>/);
	assert.deepEqual(f.errors, []);
});

test("a token-limited goal preserves usage and pauses before the second request", async (t) => {
	const f = await assembledSession(t, {
		producerExtensions: [...(await installedProducerExtensions({ freshMultiloop: true })), createPersistentExtension()],
		script: [
			{ toolCalls: [{ name: "get_goal" }], usage: { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 } },
			{ toolCalls: [{ name: "update_goal", arguments: { status: "complete" } }] },
		],
	});
	const notices = capturedNotices(f.session);
	await f.session.prompt("/goal --persistent --tokens 10 Verify budget");
	await f.ingress.wakeProducers();
	await f.session.waitForIdle();
	const id = notices.find((n) => n.text.startsWith("Goal started:")).text.match(/Goal started: (\S+)/)[1];
	const state = JSON.parse(await readFile(join(f.root, ".multiloop/active", id, "state.json"), "utf8"));
	assert.equal(state.status, "paused");
	assert.equal(state.accounting.inputTokens, 20);
	assert.equal(state.accounting.outputTokens, 2);
	assert.equal(f.bodies.length, 1);
	assert.deepEqual(f.errors, []);
});

for (const mode of ["", "--persistent "]) {
	test(`fresh ${mode}goal gets a system prompt and cannot resume on an exhausted cap`, async (t) => {
		const f = await assembledSession(t, {
			producerExtensions: [
				...(await installedProducerExtensions({ freshMultiloop: true })),
				createPersistentExtension(),
			],
			script: [
				{ text: "OK", usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 } },
				{ toolCalls: [{ name: "update_goal", arguments: { status: "complete" } }] },
				{ text: "Done" },
			],
		});
		const notices = capturedNotices(f.session);
		const run = async (args) => {
			await f.session.prompt(`/goal ${args}`);
			await f.ingress.wakeProducers();
			await f.session.waitForIdle();
		};
		await run(`${mode}--tokens 1 Verify budget`);
		assert.equal(f.bodies[0].messages[0].role, "system");
		assert.equal(JSON.stringify(f.bodies[0].messages[0]).includes("<persistent_mode>"), Boolean(mode));
		for (let attempt = 0; attempt < 2; attempt++) {
			await run("resume");
			assert.match(notices.at(-1).text, /Goal token budget reached/);
			assert.equal(f.bodies.length, 1);
		}
		await run(mode ? "tokens off" : "tokens 30000");
		await run("resume");
		assert.ok(f.bodies.length > 1);
		assert.deepEqual(f.errors, []);
	});
}

function holdDispatch(t, f) {
	const host = f.ingress.branch().host;
	const gate = host.gate.bind(host);
	const mock = t.mock.method(host, "gate", () => ({ ...gate(), automatedPaused: true }));
	return () => mock.mock.restore();
}

test("time cap pauses a held goal without a provider call", async (t) => {
	const f = await assembledSession(t, {
		producerExtensions: [...(await installedProducerExtensions({ freshMultiloop: true })), createPersistentExtension()],
	});
	const notices = capturedNotices(f.session);
	holdDispatch(t, f);
	await f.session.prompt("/goal --persistent --time 0.05s Verify fixture");
	await delay(250);
	await f.session.prompt("/goal");
	assert.match(notices.at(-1).text, /paused/);
	assert.equal(f.bodies.length, 0);
	assert.deepEqual(f.errors, []);
});
