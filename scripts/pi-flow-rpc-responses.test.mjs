import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { rpcFixture } from "./fixtures/pi-flow-rpc.mjs";

test("RPC end of input reports an accepted command that never settles and exits with failure", async (t) => {
	const f = await rpcFixture(
		t,
		`
export default function (pi) {
	pi.registerCommand('fixture-stall', {
		handler: async (args, ctx) => {
			ctx.ui.notify('fixture stall started');
			await new Promise(() => { });
		}
	});
}
`,
	);
	f.child.stdin.write(`${JSON.stringify({ id: "stall", type: "prompt", message: "/fixture-stall" })}\n`);
	await f.waitFor(
		() => f.frames.find((frame) => frame.type === "extension_ui_request" && frame.method === "notify"),
		"stall notify",
		10000,
	);
	const startedAt = Date.now();
	f.child.stdin.end();
	const exit = await f.waitFor(() => f.exit(), "bounded EOF exit", 15000);
	const elapsed = Date.now() - startedAt;
	assert.equal(exit.signal, null, f.stderr());
	assert.equal(exit.code, 1, f.stderr());
	assert.ok(elapsed >= 4000, `the drain bound applies before failure: ${elapsed}ms`);
	const responses = f.frames.filter((frame) => frame.type === "response" && frame.id === "stall");
	assert.equal(responses.length, 1, JSON.stringify(f.frames));
	assert.equal(responses[0].success, false);
	assert.match(responses[0].error, /accepted command did not settle within 5000ms/u);
	assert.equal(
		f.frames.some((frame) => frame.type === "agent_start"),
		false,
	);
});

test("RPC end of input suppresses a command response that settles during shutdown", async (t) => {
	const f = await rpcFixture(t, "export default function () {}", {
		// Admission parks the steer until shutdown disposes the attachment. Disposal then waits for
		// that admission to settle, so the late response cannot depend on a scheduling guess.
		flowIngress: ({ settlement }) => `async () => {
			const { writeFileSync } = await import("node:fs");
			let release;
			let settled;
			const settledLater = new Promise((resolve) => { settled = resolve; });
			const parked = new Promise((resolve) => { release = resolve; });
			return {
				version: 1,
				submit(input, dispatch) {
					if (input.args[0] !== "parked") return dispatch();
					process.send({ type: "parked" });
					return parked.then(() => dispatch()).then(
						(value) => { settled(); return value; },
						(error) => {
							const message = error instanceof Error ? error.message : String(error);
							writeFileSync(${JSON.stringify(settlement)}, JSON.stringify({ message }));
							settled();
							throw error;
						}
					);
				},
				async dispose() {
					release();
					await settledLater;
					// One event-loop turn after the settlement lets its response continuation run
					// before disposal returns, so the late output races nothing.
					await new Promise((resolve) => setImmediate(resolve));
				}
			};
		}`,
	});
	f.child.stdin.write(`${JSON.stringify({ id: "parked", type: "steer", message: "parked" })}\n`);
	await f.waitFor(() => f.messages.find((message) => message.type === "parked"), "parked admission", 10000);
	f.child.stdin.end();
	const exit = await f.waitFor(() => f.exit(), "bounded EOF exit", 15000);
	assert.equal(exit.signal, null, f.stderr());
	assert.equal(exit.code, 1, f.stderr());
	const settled = JSON.parse(await readFile(f.settlement, "utf8"));
	assert.match(settled.message, /Flow attachment is closed/u);
	const responses = f.frames.filter((frame) => frame.type === "response" && frame.id === "parked");
	assert.equal(responses.length, 1, JSON.stringify(f.frames));
	assert.equal(responses[0].success, false);
	assert.match(responses[0].error, /accepted command did not settle within 5000ms/u);
});

test("RPC end of input does not fail a command whose response is waiting on stdout backpressure", async (t) => {
	// Installed before the runtime takes over stdout, so the guard's raw write is the one held. The
	// held callback is the real flush of one response frame: it is released over IPC only after the
	// production five-second allowance has elapsed, and stdin end is observed while it is still held.
	const holdResponseWrite = `
		const writeStdout = process.stdout.write.bind(process.stdout);
		let armed = true;
		let heldWrite;
		process.stdout.write = (chunk, encodingOrCallback, callback) => {
			const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
			const text = String(chunk);
			if (armed && text.includes('"id":"held-response"')) {
				armed = false;
				heldWrite = () => writeStdout(text, (error) => done(error));
				process.send({ type: "blocked" });
				return true;
			}
			return writeStdout(chunk, encodingOrCallback, callback);
		};
		process.stdin.once("end", () => process.send({ type: "stdin-end" }));
		process.on("message", (message) => {
			if (message?.type !== "release" || heldWrite === undefined) return;
			const write = heldWrite;
			heldWrite = undefined;
			write();
		});
	`;
	const f = await rpcFixture(t, "export default function () {}", { preMain: holdResponseWrite });
	f.child.stdin.write(`${JSON.stringify({ id: "held-response", type: "get_messages" })}\n`);
	await f.waitFor(() => f.messages.find((message) => message.type === "blocked"), "blocked response write", 10000);
	f.child.stdin.end();
	await f.waitFor(() => f.messages.find((message) => message.type === "stdin-end"), "stdin end", 10000);
	const endedAt = Date.now();
	// This wait spans the contractual allowance only; the response is already written and held.
	await new Promise((resolve) => setTimeout(resolve, 5500));
	assert.ok(Date.now() - endedAt >= 5000, "the release follows the five-second allowance");
	f.send({ type: "release" });
	const exit = await f.waitFor(() => f.exit(), "bounded EOF exit", 15000);
	assert.deepEqual(exit, { code: 0, signal: null }, f.stderr());
	const responses = f.frames.filter((frame) => frame.type === "response" && frame.id === "held-response");
	assert.equal(responses.length, 1, JSON.stringify(f.frames.map((frame) => [frame.type, frame.id, frame.success])));
	assert.equal(responses[0].success, true);
	assert.deepEqual(responses[0].data.messages, []);
});
