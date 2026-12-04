import assert from "node:assert/strict";
import { test } from "node:test";
import { rpcFixture } from "./fixtures/pi-flow-rpc.mjs";

test("RPC shutdown failures are reported once without an unhandled rejection", async (t) => {
	const f = await rpcFixture(t, "export default function () {}", {
		flowIngress: `async () => ({
			version: 1,
			submit(input, dispatch) { return dispatch(); },
			async dispose() { throw new Error("fixture dispose failure"); }
		})`,
	});
	f.child.stdin.write(`${JSON.stringify({ id: "history", type: "get_messages" })}\n`);
	await f.waitFor(
		() => f.frames.find((frame) => frame.type === "response" && frame.id === "history"),
		"history response",
		10000,
	);
	f.child.stdin.end();
	const exit = await f.waitFor(() => f.exit(), "EOF exit", 10000);
	assert.equal(exit.signal, null, f.stderr());
	assert.equal(exit.code, 1, f.stderr());
	const diagnostics = f.frames.filter((frame) => frame.type === "response" && frame.command === "shutdown");
	assert.equal(diagnostics.length, 1, JSON.stringify(f.frames));
	assert.equal(diagnostics[0].success, false);
	assert.match(diagnostics[0].error, /fixture dispose failure/u);
	const history = f.frames.filter((frame) => frame.type === "response" && frame.id === "history");
	assert.equal(history.length, 1, JSON.stringify(f.frames));
	assert.equal(history[0].success, true);
});

test("RPC reports one shutdown diagnostic when extension shutdown fails after a command response", async (t) => {
	const f = await rpcFixture(
		t,
		`
export default function (pi) {
	pi.registerCommand("fixture-quit", {
		handler: async (args, ctx) => {
			ctx.shutdown();
		}
	});
}
`,
		{
			flowIngress: `async () => ({
				version: 1,
				submit(input, dispatch) { return dispatch(); },
				async dispose() { throw new Error("fixture shutdown failure"); }
			})`,
		},
	);
	f.child.stdin.write(`${JSON.stringify({ id: "quit", type: "prompt", message: "/fixture-quit" })}\n`);
	await f.waitFor(
		() => f.frames.find((frame) => frame.type === "response" && frame.id === "quit"),
		"command response",
		10000,
	);
	f.child.stdin.end();
	const exit = await f.waitFor(() => f.exit(), "bounded shutdown exit", 15000);
	assert.equal(exit.signal, null, f.stderr());
	assert.equal(exit.code, 1, f.stderr());
	const responses = f.frames.filter((frame) => frame.type === "response" && frame.id === "quit");
	assert.equal(responses.length, 1, JSON.stringify(f.frames));
	assert.equal(responses[0].success, true);
	const diagnostics = f.frames.filter((frame) => frame.type === "response" && frame.command === "shutdown");
	assert.equal(diagnostics.length, 1, JSON.stringify(f.frames));
	assert.match(diagnostics[0].error, /fixture shutdown failure/u);
});

test("RPC flushes one shutdown diagnostic when disposal rejects while it is held", async (t) => {
	// The cleanup allowance expires and its diagnostic write is held while flushing, then the
	// pending disposal rejects. A second failure report must join the first flush, not exit early.
	const holdDiagnosticWrite = `
		const writeStdout = process.stdout.write.bind(process.stdout);
		let armed = true;
		let heldWrite;
		process.stdout.write = (chunk, encodingOrCallback, callback) => {
			const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
			const text = String(chunk);
			if (armed && text.includes('"command":"shutdown"')) {
				armed = false;
				heldWrite = () => writeStdout(text, (error) => done(error));
				process.send({ type: "diagnostic-blocked" });
				return true;
			}
			return writeStdout(chunk, encodingOrCallback, callback);
		};
		process.on("message", (message) => {
			if (message?.type !== "release-diagnostic" || heldWrite === undefined) return;
			const write = heldWrite;
			heldWrite = undefined;
			write();
		});
	`;
	const f = await rpcFixture(t, "export default function () {}", {
		preMain: holdDiagnosticWrite,
		flowIngress: `async () => ({
			version: 1,
			submit(input, dispatch) {
				if (input.args[0] !== "parked") return dispatch();
				process.send({ type: "parked" });
				return new Promise(() => { });
			},
			async dispose() {
				process.send({ type: "disposing" });
				await new Promise((resolve) => {
					const onMessage = (message) => {
						if (message?.type !== "release-dispose") return;
						process.off("message", onMessage);
						resolve();
					};
					process.on("message", onMessage);
				});
				process.send({ type: "disposal-rejected" });
				throw new Error("late disposal failure");
			}
		})`,
	});
	f.child.stdin.write(`${JSON.stringify({ id: "parked", type: "steer", message: "parked" })}\n`);
	await f.waitFor(() => f.messages.find((message) => message.type === "parked"), "parked admission", 10000);
	f.child.stdin.end();
	await f.waitFor(() => f.messages.find((message) => message.type === "disposing"), "held disposal", 15000);
	await f.waitFor(() => f.messages.find((message) => message.type === "diagnostic-blocked"), "held diagnostic", 15000);
	f.send({ type: "release-dispose" });
	// Whichever comes first: the late disposal rejection, or the early exit it used to cause.
	await f.waitFor(
		() => f.exit() ?? f.messages.find((message) => message.type === "disposal-rejected"),
		"late disposal rejection",
		10000,
	);
	if (f.child.connected) f.send({ type: "release-diagnostic" });
	const exit = await f.waitFor(() => f.exit(), "bounded cleanup exit", 15000);
	assert.equal(exit.signal, null, f.stderr());
	assert.equal(exit.code, 1, f.stderr());
	const parked = f.frames.filter((frame) => frame.type === "response" && frame.id === "parked");
	assert.equal(parked.length, 1, JSON.stringify(f.frames));
	assert.match(parked[0].error, /accepted command did not settle within 5000ms/u);
	const diagnostics = f.frames.filter((frame) => frame.type === "response" && frame.command === "shutdown");
	assert.equal(diagnostics.length, 1, JSON.stringify(f.frames));
	assert.match(diagnostics[0].error, /end-of-input cleanup did not complete within 5000ms/u);
});

test("RPC reports one shutdown diagnostic when a signal shutdown fails", {
	skip: process.platform === "win32" && "POSIX signal delivery",
}, async (t) => {
	const f = await rpcFixture(t, "export default function () {}", {
		flowIngress: `async () => ({
				version: 1,
				submit(input, dispatch) { return dispatch(); },
				async dispose() { throw new Error("fixture signal shutdown failure"); }
			})`,
	});
	f.child.stdin.write(`${JSON.stringify({ id: "history", type: "get_messages" })}\n`);
	await f.waitFor(
		() => f.frames.find((frame) => frame.type === "response" && frame.id === "history"),
		"history response",
		10000,
	);
	f.child.kill("SIGTERM");
	const exit = await f.waitFor(() => f.exit(), "bounded signal exit", 15000);
	assert.equal(exit.signal, null, f.stderr());
	assert.equal(exit.code, 1, f.stderr());
	const diagnostics = f.frames.filter((frame) => frame.type === "response" && frame.command === "shutdown");
	assert.equal(diagnostics.length, 1, JSON.stringify(f.frames));
	assert.match(diagnostics[0].error, /fixture signal shutdown failure/u);
});

test("RPC reports an accepted command before a disposal failure ends an end-of-input shutdown", async (t) => {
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
		{
			flowIngress: `async () => ({
				version: 1,
				submit(input, dispatch) { return dispatch(); },
				dispose() { throw new Error("fixture dispose failure"); }
			})`,
		},
	);
	// The accepted switch is held in session_before_switch, so it has no response yet.
	f.child.stdin.write(`${JSON.stringify({ id: "switch", type: "new_session" })}\n`);
	await f.waitFor(() => f.messages.find((message) => message.type === "before-switch-held"), "held switch", 10000);
	// The final line without a trailing newline asks for shutdown, whose disposal then fails.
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
	const diagnostics = f.frames.filter((frame) => frame.type === "response" && frame.command === "shutdown");
	assert.equal(diagnostics.length, 1, JSON.stringify(f.frames));
	assert.match(diagnostics[0].error, /fixture dispose failure/u);
	// The failure report waits for the drain, so the diagnostic follows the command failure it flushes.
	assert.ok(f.frames.indexOf(switched[0]) < f.frames.indexOf(diagnostics[0]), JSON.stringify(f.frames));
	assert.equal(exit.signal, null, f.stderr());
	assert.equal(exit.code, 1, f.stderr());
});
