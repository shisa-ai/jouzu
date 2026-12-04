import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { rpcFixture } from "./fixtures/pi-flow-rpc.mjs";

test("RPC end of input drains a final command that has no trailing newline", async (t) => {
	const f = await rpcFixture(
		t,
		({ outcome }) => `
import { writeFileSync } from "node:fs";
export default function (pi) {
	pi.registerCommand("fixture-late", {
		handler: async (args, ctx) => {
			process.send({ type: "command-entered" });
			await new Promise((resolve) => {
				const onMessage = (message) => {
					if (message?.type !== "release-command") return;
					process.off("message", onMessage);
					resolve();
				};
				process.on("message", onMessage);
			});
			writeFileSync(${JSON.stringify(outcome)}, JSON.stringify({ completed: true }));
		}
	});
}
`,
		{
			// The reader's end flush is what delivers a final line without a trailing newline.
			preMain: `process.stdin.once("end", () => process.send({ type: "stdin-end" }));`,
		},
	);
	f.child.stdin.write(JSON.stringify({ id: "late", type: "prompt", message: "/fixture-late" }));
	f.child.stdin.end();
	await f.waitFor(() => f.messages.find((message) => message.type === "stdin-end"), "stdin end", 10000);
	// Whichever comes first: the command entered from the reader's final flush, or an early exit.
	await f.waitFor(
		() => f.exit() ?? f.messages.find((message) => message.type === "command-entered"),
		"command entered",
		10000,
	);
	if (f.child.connected) f.send({ type: "release-command" });
	const exit = await f.waitFor(() => f.exit(), "EOF exit", 15000);
	assert.deepEqual(exit, { code: 0, signal: null }, f.stderr());
	assert.deepEqual(JSON.parse(await readFile(f.outcome, "utf8")), { completed: true });
	const responses = f.frames.filter((frame) => frame.type === "response" && frame.id === "late");
	assert.equal(responses.length, 1, JSON.stringify(f.frames));
	assert.equal(responses[0].success, true);
	assert.equal(responses[0].data.disposition, "handled");
});

test("RPC keeps a prompt deferred during agent_settled in the end-of-input drain", async (t) => {
	const eventStream = import.meta.resolve("@earendil-works/pi-ai/utils/event-stream");
	const source = `
import { createAssistantMessageEventStream } from ${JSON.stringify(eventStream)};
export default function (pi) {
	pi.registerProvider("fixture", {
		baseUrl: "http://127.0.0.1:1",
		apiKey: "fixture-key",
		api: "openai-completions",
		models: [{ id: "fixture", name: "fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1000 }],
		streamSimple(model) {
			const message = { role: "assistant", content: [{ type: "text", text: "Done." }], api: model.api, provider: model.provider, model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				stream.push({ type: "done", reason: "stop", message });
				stream.end(message);
			});
			return stream;
		}
	});
	pi.on("agent_settled", async () => {
		process.send({ type: "agent-settled" });
		await new Promise((resolve) => {
			const onMessage = (message) => {
				if (message?.type !== "release-agent-settled") return;
				process.off("message", onMessage);
				resolve();
			};
			process.on("message", onMessage);
		});
	});
}
`;
	// Both the pass-through ingress and a session without flow control defer the same way.
	for (const flowOff of [false, true]) {
		const f = await rpcFixture(t, source, flowOff ? { flowOff: true } : {});
		f.child.stdin.write(
			`${JSON.stringify({ id: "model", type: "set_model", provider: "fixture", modelId: "fixture" })}\n`,
		);
		const model = await f.waitFor(() => f.frames.find((frame) => frame.id === "model"), "set model", 10000);
		assert.equal(model.success, true, JSON.stringify(model));
		f.child.stdin.write(`${JSON.stringify({ id: "first", type: "prompt", message: "hello" })}\n`);
		await f.waitFor(() => f.frames.find((frame) => frame.id === "first"), "first response", 10000);
		await f.waitFor(() => f.messages.find((message) => message.type === "agent-settled"), "held agent settled", 15000);
		// Native prompt defers a prompt received during agent_settled and returns before preflight,
		// so this command has no response yet when input ends.
		f.child.stdin.write(`${JSON.stringify({ id: "deferred", type: "prompt", message: "deferred" })}\n`);
		f.child.stdin.end();
		const exit = await f.waitFor(() => f.exit(), "bounded EOF exit", 20000);
		const deferred = f.frames.filter((frame) => frame.type === "response" && frame.id === "deferred");
		assert.equal(deferred.length, 1, `${flowOff ? "flow off" : "pass-through"}: ${JSON.stringify(f.frames)}`);
		assert.equal(deferred[0].success, false);
		assert.match(deferred[0].error, /accepted command did not settle within 5000ms/u);
		const first = f.frames.filter((frame) => frame.type === "response" && frame.id === "first");
		assert.equal(first.length, 1, JSON.stringify(f.frames));
		assert.equal(first[0].success, true);
		assert.equal(exit.signal, null, f.stderr());
		assert.equal(exit.code, 1, f.stderr());
	}
});

test("RPC keeps an ordinary shutdown from exiting before the end-of-input drain", async (t) => {
	const f = await rpcFixture(
		t,
		`
export default function (pi) {
	pi.registerCommand("fixture-quit", {
		handler: async (args, ctx) => {
			ctx.shutdown();
		}
	});
	pi.on("session_before_switch", async () => {
		process.send({ type: "before-switch-held" });
		await new Promise((resolve) => {
			const onMessage = (message) => {
				if (message?.type !== "release-before-switch") return;
				process.off("message", onMessage);
				resolve();
			};
			process.on("message", onMessage);
		});
	});
}
`,
	);
	// The accepted switch is held in session_before_switch, so it has no response yet.
	f.child.stdin.write(`${JSON.stringify({ id: "switch", type: "new_session" })}\n`);
	await f.waitFor(() => f.messages.find((message) => message.type === "before-switch-held"), "held switch", 10000);
	// The final line without a trailing newline asks for shutdown from its own continuation.
	f.child.stdin.write(JSON.stringify({ id: "quit", type: "prompt", message: "/fixture-quit" }));
	f.child.stdin.end();
	const exit = await f.waitFor(() => f.exit(), "bounded EOF exit", 20000);
	const switched = f.frames.filter((frame) => frame.type === "response" && frame.id === "switch");
	assert.equal(switched.length, 1, JSON.stringify(f.frames));
	assert.equal(switched[0].success, false);
	assert.match(switched[0].error, /accepted command did not settle within 5000ms/u);
	const quit = f.frames.filter((frame) => frame.type === "response" && frame.id === "quit");
	assert.equal(quit.length, 1, JSON.stringify(f.frames));
	assert.equal(quit[0].success, true);
	assert.equal(exit.signal, null, f.stderr());
	assert.equal(exit.code, 1, f.stderr());
});
