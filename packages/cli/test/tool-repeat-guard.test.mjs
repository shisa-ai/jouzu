import assert from "node:assert/strict";
import { test } from "node:test";
import { isRepeatPause, repeatPause } from "../dist/flow-control/flow-pause.js";
import { flowPauseCode } from "../dist/flow-control/flow-status-extension.js";
import { createToolRepeatGuardExtension } from "../dist/tool-repeat-guard.js";
import {
	assembledSession,
	capturedNotices,
	installedProducerExtensions,
	syntheticProducer,
} from "./fixtures/flow-assembly.mjs";

/** Drive the guard with the events Pi emits for one assistant turn per call. */
function guard({ hold } = {}) {
	const handlers = new Map();
	const notices = [];
	const held = [];
	createToolRepeatGuardExtension({
		hold: (tools) => {
			held.push(tools);
			return hold ?? true;
		},
	}).factory({ on: (name, handler) => handlers.set(name, handler) });
	const ctx = { hasUI: true, ui: { notify: (text) => notices.push(text) } };
	let id = 0;
	const emit = (name, event = {}) => handlers.get(name)({ type: name, ...event }, ctx);
	return {
		emit,
		notices,
		held,
		/** Run one batch; each call is [name, args, resultText, isError]. */
		turn(...calls) {
			const content = calls.map(([name, args]) => ({
				type: "toolCall",
				id: `call-${++id}`,
				name,
				arguments: args,
			}));
			emit("message_end", { message: { role: "assistant", content } });
			return calls.map(([name, args, text = "same", isError = false, structuredContent], index) => {
				const toolCallId = content[index].id;
				const decision = emit("tool_call", { toolName: name, toolCallId, input: args });
				const result = [{ type: "text", text: decision?.block ? decision.reason : text }];
				const changed = decision?.block
					? undefined
					: emit("tool_result", {
							toolName: name,
							toolCallId,
							input: args,
							content: result,
							isError,
							structuredContent,
						});
				emit("message_end", {
					message: {
						role: "toolResult",
						toolCallId,
						toolName: name,
						content: changed?.content ?? result,
						isError: decision?.block === true || isError,
					},
				});
				return {
					blocked: decision?.block === true,
					stopped: decision?.terminate === true,
					reason: decision?.reason,
					note: changed?.content?.at(-1)?.text,
					changed,
				};
			});
		},
		repeat(count, make) {
			return Array.from({ length: count }, (_, index) => this.turn(...make(index))[0]);
		},
	};
}

test("a repeated recall is noted, blocked, then ends the turn although its result text changes", () => {
	const g = guard();
	// The recorded loop: identical arguments, and a result that differs only in the entry count.
	const results = g.repeat(9, (index) => [
		[
			"vcc_recall",
			{ query: "\\[user\\]", range: [0, 0], expand: [], mode: "hybrid", page: 1, scope: "lineage" },
			`No messages #0..#0 in session history (last entry is #${934 + index * 2}).`,
		],
	]);
	assert.deepEqual(
		results.map((r) => (r.stopped ? "stop" : r.blocked ? "block" : r.note ? "note" : "run")),
		["run", "run", "note", "note", "block", "block", "block", "stop", "stop"],
	);
	assert.match(results[2].note, /^\[Jouzu\] .*vcc_recall.* 3 times/);
	assert.match(results[4].reason, /already made 4 times/);
	assert.deepEqual(g.held[0], "vcc_recall");
});

test("new information starts the count again", () => {
	const g = guard();
	for (let round = 0; round < 6; round++)
		for (const result of g.repeat(3, () => [["read", { path: "a" }, `version ${round}`]]))
			assert.equal(result.blocked, false);
	for (const result of g.repeat(20, (index) => [["read", { path: "a" }, `line ${index}`]]))
		assert.equal(result.blocked, false, "a file that keeps changing is not a loop");
	for (const result of g.repeat(20, (index) => [["read", { path: "a", offset: index }]]))
		assert.equal(result.blocked, false, "different arguments are different calls");
	assert.deepEqual(g.held, []);
});

test("other work between repeats, a reply, and argument order are read correctly", () => {
	const g = guard();
	for (let i = 0; i < 12; i++) {
		assert.equal(g.turn(["read", { path: "a" }])[0].blocked, false);
		assert.equal(g.turn(["edit", { path: "a", edits: [{ oldText: `${i}` }] }, "done"])[0].blocked, false);
	}
	g.repeat(4, () => [["grep", { pattern: "x", path: "." }]]);
	g.emit("message_end", { message: { role: "assistant", content: [{ type: "text", text: "Done" }] } });
	assert.equal(g.turn(["grep", { pattern: "x", path: "." }])[0].blocked, false, "a finished reply ends the run");
	const reordered = guard();
	const results = reordered.repeat(5, (index) => [
		["grep", index % 2 ? { pattern: "x", path: "." } : { path: ".", pattern: "x" }],
	]);
	assert.equal(results[4].blocked, true, "argument order is the model's own");
});

test("a batch is judged as a whole", () => {
	const g = guard();
	const batch = (index) => [
		["read", { path: "a" }],
		["read", { path: "b" }, `changed ${index}`],
	];
	for (const result of g.repeat(12, batch)) assert.equal(result.blocked, false, "one call still returns news");
	const same = guard();
	const outcomes = Array.from({ length: 8 }, () => same.turn(["read", { path: "a" }], ["read", { path: "b" }]));
	assert.deepEqual(
		outcomes[7].map((r) => r.stopped),
		[true, true],
		"every call must terminate for the turn to end",
	);
	assert.deepEqual(same.held, ["read"], "one stop is one hold");
	const mixed = guard();
	for (const result of mixed.repeat(12, () => [
		["read", { path: "a" }],
		["bash", { command: "make" }],
	]))
		assert.equal(result.blocked, false, "a batch that may poll is never blocked");
});

test("shell polling is advised occasionally and never blocked", () => {
	const g = guard();
	const results = g.repeat(12, () => [["bash", { command: "tail -1 build.log" }, "still building"]]);
	assert.ok(results.every((result) => !result.blocked));
	assert.deepEqual(
		results.flatMap((result, index) => (result.note ? [index + 1] : [])),
		[5, 10],
	);
	const progress = guard();
	assert.ok(
		progress
			.repeat(12, (index) => [["bash", { command: "df" }, `free ${index}`]])
			.every((result) => !result.note && !result.blocked),
	);
});

test("tools outside the guard keep their exact results", () => {
	for (const tool of ["agent_wait", "bg_task", "TaskList", "subagent", "multiloop_log", "mcp_status", "web_search"]) {
		const g = guard();
		for (const result of g.repeat(12, () => [[tool, {}]])) {
			assert.equal(result.blocked, false, tool);
			assert.equal(result.changed, undefined, tool);
		}
	}
});

test("a structured result stays with its content, and nested calls are not counted", () => {
	const g = guard();
	const results = g.repeat(3, () => [["read", { path: "a" }, "same", false, { lines: 1 }]]);
	assert.deepEqual(results[2].changed.structuredContent, { lines: 1 });
	const nested = guard();
	nested.emit("message_end", {
		message: { role: "assistant", content: [{ type: "toolCall", id: "outer", name: "codemode", arguments: {} }] },
	});
	for (let i = 0; i < 12; i++)
		assert.equal(
			nested.emit("tool_call", {
				toolName: "read",
				toolCallId: `outer/${i}`,
				parentToolCallId: "outer",
				input: { path: "a" },
			}),
			undefined,
		);
});

test("a person's message, compaction, and a session change start over; automated input does not", () => {
	for (const [event, payload, resets] of [
		["input", { source: "interactive" }, true],
		["input", { source: "rpc" }, true],
		["input", { source: "extension" }, false],
		["session_compact", {}, true],
		["session_tree", {}, true],
		["session_start", {}, true],
	]) {
		const g = guard();
		g.repeat(7, () => [["read", { path: "a" }]]);
		g.emit(event, payload);
		assert.equal(g.turn(["read", { path: "a" }])[0].blocked, !resets, `${event} ${payload.source ?? ""}`);
	}
});

test("without flow control the stop is reported to the user", () => {
	const g = guard({ hold: false });
	g.repeat(8, () => [["read", { path: "a" }]]);
	assert.equal(g.notices.length, 1);
	assert.match(g.notices[0], /repeating the same read call/);
});

test("a repeat pause has its own stable code", () => {
	const reason = repeatPause("vcc_recall");
	assert.ok(isRepeatPause(reason));
	assert.equal(flowPauseCode(reason), "repeat");
	assert.equal(isRepeatPause("a turn was interrupted"), false);
});

test("a stuck session ends its turn and holds automated work until the user returns", async (t) => {
	let flow;
	let looping = false;
	const f = await assembledSession(t, {
		producerExtensions: [
			createToolRepeatGuardExtension({ hold: (tools) => flow.holdRepeatedCalls(tools) }),
			{
				name: "recall-fixture",
				factory(pi) {
					let entries = 0;
					pi.registerTool({
						name: "vcc_recall",
						label: "Recall",
						description: "Recall fixture",
						parameters: { type: "object", properties: { query: { type: "string" } } },
						execute: async () => {
							entries += 2;
							return {
								content: [{ type: "text", text: `No messages (last entry is #${entries}).` }],
								details: undefined,
							};
						},
					});
				},
			},
			...(await installedProducerExtensions()),
		],
		script: () =>
			looping ? { toolCalls: [{ name: "vcc_recall", arguments: { query: "[user]" } }] } : { text: "Ready" },
	});
	flow = f.flow;
	const notices = capturedNotices(f.session);
	await f.session.prompt("Get ready");
	assert.equal(f.ingress.automatedPause(), undefined);
	looping = true;
	await f.session.prompt("Do the work");
	await f.session.waitForIdle();
	assert.equal(f.bodies.length, 9, "the eighth identical call ends the turn");
	assert.ok(isRepeatPause(f.ingress.automatedPause() ?? ""), f.ingress.automatedPause());
	const reported = notices.filter((notice) => notice.text.includes("Flow control paused"));
	assert.equal(reported.length, 1, JSON.stringify(notices));
	assert.match(reported[0].text, /vcc_recall/);

	const producer = syntheticProducer();
	const registration = f.ingress.registerProducer(producer.producer);
	t.after(() => registration.dispose());
	producer.offer([{ id: "goal-continuation", revision: "1" }]);
	await registration.changed();
	await f.session.waitForIdle();
	assert.equal(f.bodies.length, 9, "a goal cannot restart the loop behind the stop");

	looping = false;
	await f.session.prompt("Try again");
	await f.session.waitForIdle();
	assert.equal(f.ingress.automatedPause(), undefined, "the user's next message resumes automated work");
	assert.deepEqual(f.errors, []);
});
