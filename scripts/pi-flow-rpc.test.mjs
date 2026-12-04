import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pi, rpcFixture } from "./fixtures/pi-flow-rpc.mjs";

test("RPC reports retained input dispositions and one rejection without starting a model request", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "jouzu-flow-rpc-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const commands = [
		{ id: "held", type: "prompt", message: "retain" },
		{ id: "rejected", type: "prompt", message: "reject" },
		{ id: "steer", type: "steer", message: "retain" },
		{ id: "follow", type: "follow_up", message: "retain" },
		{ id: "history", type: "get_messages" },
	];
	const probe = `
		const { main } = await import(${JSON.stringify(pi)});
		await main(["--mode", "rpc", "--no-session", "--no-tools", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files"], {
			flowIngressFactory: async () => ({
				version: 1,
				submit(input) { if (input.args[0] === "reject") throw new Error("fixture rejection"); }
			})
		});
	`;
	const child = spawn(process.execPath, ["--input-type=module", "--eval", probe], {
		cwd: root,
		env: { ...process.env, PI_CODING_AGENT_DIR: join(root, "agent"), PI_OFFLINE: "1" },
		stdio: ["pipe", "pipe", "pipe"],
	});
	t.after(() => {
		if (child.exitCode === null) child.kill("SIGKILL");
	});
	const frames = [];
	let stderr = "";
	let buffer = "";
	child.stderr.on("data", (data) => {
		stderr += data;
	});
	child.stdout.on("data", (data) => {
		buffer += data;
		while (buffer.includes("\n")) {
			const newline = buffer.indexOf("\n");
			const line = buffer.slice(0, newline);
			buffer = buffer.slice(newline + 1);
			if (!line.trim()) continue;
			try {
				frames.push(JSON.parse(line));
			} catch {
				stderr += `\nUnexpected stdout: ${line}`;
				child.kill("SIGKILL");
			}
		}
		if (commands.every((command) => frames.some((frame) => frame.type === "response" && frame.id === command.id)))
			child.stdin.end();
	});
	const closed = new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`RPC deadline exceeded: ${stderr}`));
		}, 15000);
		child.once("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.once("close", (code, signal) => {
			clearTimeout(timer);
			resolve({ code, signal });
		});
	});
	child.stdin.on("error", () => {});
	child.stdin.write(`${commands.map((command) => JSON.stringify(command)).join("\n")}\n`);
	const status = await closed;
	assert.equal(status.signal, null, stderr);
	assert.equal(status.code, 0, stderr);
	for (const command of commands) {
		const replies = frames.filter((frame) => frame.type === "response" && frame.id === command.id);
		assert.equal(replies.length, 1, `${command.id}: ${JSON.stringify(frames)}`);
		if (command.id === "rejected") {
			assert.equal(replies[0].success, false);
			assert.match(replies[0].error, /fixture rejection/);
		} else if (command.id === "history") {
			assert.deepEqual(replies[0].data.messages, []);
		} else {
			assert.equal(replies[0].success, true);
			assert.equal(replies[0].data.disposition, "handled");
		}
	}
	assert.equal(
		frames.some((frame) => frame.type === "agent_start"),
		false,
	);
});

test("RPC end of input cancels an unanswered dialog and does not wait on later dialogs", async (t) => {
	const f = await rpcFixture(
		t,
		({ outcome }) => `
import { writeFileSync } from 'node:fs';
export default function (pi) {
	pi.registerCommand('fixture-dialog', {
		handler: async (args, ctx) => {
			// No timeout: only end-of-input can release these dialogs.
			const confirmed = await ctx.ui.confirm('fixture', 'proceed?');
			const selected = await ctx.ui.select('fixture', ['a', 'b']);
			const edited = await ctx.ui.editor('fixture', 'prefill');
			writeFileSync(${JSON.stringify(outcome)}, JSON.stringify({ confirmed, selected: selected ?? null, edited: edited ?? null, completed: true }));
		}
	});
}
`,
	);
	f.child.stdin.write(`${JSON.stringify({ id: "dialog", type: "prompt", message: "/fixture-dialog" })}\n`);
	await f.waitFor(
		() => f.frames.find((frame) => frame.type === "extension_ui_request" && frame.method === "confirm"),
		"confirm request",
		10000,
	);
	const answered = f.frames.length;
	const startedAt = Date.now();
	f.child.stdin.end();
	const exit = await f.waitFor(() => f.exit(), "EOF exit", 10000);
	const elapsed = Date.now() - startedAt;
	assert.deepEqual(exit, { code: 0, signal: null }, f.stderr());
	assert.ok(elapsed < 10000, `EOF exit took ${elapsed}ms`);
	assert.deepEqual(JSON.parse(await readFile(f.outcome, "utf8")), {
		confirmed: false,
		selected: null,
		edited: null,
		completed: true,
	});
	const responses = f.frames.filter((frame) => frame.type === "response" && frame.id === "dialog");
	assert.equal(responses.length, 1, JSON.stringify(f.frames));
	assert.equal(responses[0].success, true);
	assert.equal(responses[0].data.disposition, "handled");
	assert.deepEqual(
		f.frames.slice(answered).filter((frame) => ["select", "input", "editor", "confirm"].includes(frame.method)),
		[],
		"a closed input channel must not emit dialogs it can never receive an answer for",
	);
});

test("RPC end of input resolves a pending editor and does not wait on later dialogs", async (t) => {
	const f = await rpcFixture(
		t,
		({ outcome }) => `
import { writeFileSync } from 'node:fs';
export default function (pi) {
	pi.registerCommand('fixture-editor', {
		handler: async (args, ctx) => {
			// No timeout: only end-of-input can release the first editor, and the second must not
			// wait on a channel that is already closed.
			const edited = await ctx.ui.editor('fixture', 'prefill');
			const again = await ctx.ui.editor('fixture', 'later');
			writeFileSync(${JSON.stringify(outcome)}, JSON.stringify({ edited: edited ?? null, again: again ?? null, completed: true }));
		}
	});
}
`,
	);
	f.child.stdin.write(`${JSON.stringify({ id: "editor", type: "prompt", message: "/fixture-editor" })}\n`);
	await f.waitFor(
		() => f.frames.find((frame) => frame.type === "extension_ui_request" && frame.method === "editor"),
		"editor request",
		10000,
	);
	const answered = f.frames.length;
	f.child.stdin.end();
	const exit = await f.waitFor(() => f.exit(), "EOF exit", 10000);
	assert.deepEqual(exit, { code: 0, signal: null }, f.stderr());
	assert.deepEqual(JSON.parse(await readFile(f.outcome, "utf8")), { edited: null, again: null, completed: true });
	const responses = f.frames.filter((frame) => frame.type === "response" && frame.id === "editor");
	assert.equal(responses.length, 1, JSON.stringify(f.frames));
	assert.equal(responses[0].success, true);
	assert.equal(responses[0].data.disposition, "handled");
	assert.deepEqual(
		f.frames.slice(answered).filter((frame) => ["select", "input", "editor", "confirm"].includes(frame.method)),
		[],
		"a closed input channel must not emit dialogs it can never receive an answer for",
	);
});

test("RPC keeps a failing end-of-input status when a late continuation requests shutdown", async (t) => {
	// A reported command's continuation stays held on a real stdout write, so it reaches the
	// shutdown check only after end-of-input has already failed another command.
	const holdResponseWrite = `
		const writeStdout = process.stdout.write.bind(process.stdout);
		let armed = true;
		let heldWrite;
		process.stdout.write = (chunk, encodingOrCallback, callback) => {
			const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
			const text = String(chunk);
			if (armed && text.includes('"id":"held-response"')) {
				armed = false;
				heldWrite = () => writeStdout(text, (error) => {
					done(error);
					process.send({ type: "write-released" });
				});
				process.send({ type: "blocked" });
				return true;
			}
			return writeStdout(chunk, encodingOrCallback, callback);
		};
		process.on("message", (message) => {
			if (message?.type !== "release-write" || heldWrite === undefined) return;
			const write = heldWrite;
			heldWrite = undefined;
			write();
		});
	`;
	const f = await rpcFixture(
		t,
		`
export default function (pi) {
	// The extension records a shutdown request while end-of-input is disposing, so the held
	// continuation finds a request it did not make and must not downgrade the failing status.
	pi.on("session_shutdown", (event, ctx) => {
		ctx.shutdown();
	});
}
`,
		{
			preMain: holdResponseWrite,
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
					process.send({ type: "disposed" });
				}
			})`,
		},
	);
	f.child.stdin.write(`${JSON.stringify({ id: "held-response", type: "get_messages" })}\n`);
	await f.waitFor(() => f.messages.find((message) => message.type === "blocked"), "blocked response write", 10000);
	f.child.stdin.write(`${JSON.stringify({ id: "parked", type: "steer", message: "parked" })}\n`);
	await f.waitFor(() => f.messages.find((message) => message.type === "parked"), "parked admission", 10000);
	f.child.stdin.end();
	// End-of-input fails the unreported steer and enters shutdown with a failing status.
	await f.waitFor(() => f.messages.find((message) => message.type === "disposing"), "held disposal", 15000);
	f.send({ type: "release-write" });
	// Whichever comes first: the continuation resumes, or the process already exited early.
	await f.waitFor(
		() => f.exit() ?? f.messages.find((message) => message.type === "write-released"),
		"held continuation",
		10000,
	);
	if (f.child.connected) f.send({ type: "release-dispose" });
	const exit = await f.waitFor(() => f.exit(), "bounded EOF exit", 15000);
	assert.equal(exit.signal, null, f.stderr());
	assert.equal(exit.code, 1, f.stderr());
	const parked = f.frames.filter((frame) => frame.type === "response" && frame.id === "parked");
	assert.equal(parked.length, 1, JSON.stringify(f.frames));
	assert.equal(parked[0].success, false);
	assert.match(parked[0].error, /accepted command did not settle within 5000ms/u);
	const held = f.frames.filter((frame) => frame.type === "response" && frame.id === "held-response");
	assert.equal(held.length, 1, JSON.stringify(f.frames));
	assert.equal(held[0].success, true);
	// Disposal must release on the matching message, not on the cleanup allowance.
	assert.ok(
		f.messages.some((message) => message.type === "disposed"),
		`disposal releases: ${JSON.stringify(f.messages)}`,
	);
	assert.equal(
		f.frames.filter((frame) => frame.type === "response" && frame.command === "shutdown").length,
		0,
		JSON.stringify(f.frames),
	);
});

test("RPC reports a parse failure for JSON lines that are not command objects", async (t) => {
	const f = await rpcFixture(t);
	// Valid JSON that is not a command object must still get one terminal frame.
	f.child.stdin.write(`null\n5\n"x"\ntrue\n[]\n`);
	f.child.stdin.end();
	const exit = await f.waitFor(() => f.exit(), "EOF exit", 15000);
	assert.deepEqual(exit, { code: 0, signal: null }, f.stderr());
	const responses = f.frames.filter((frame) => frame.type === "response");
	assert.equal(responses.length, 5, JSON.stringify(f.frames));
	for (const frame of responses) {
		assert.equal(frame.command, "parse", JSON.stringify(frame));
		assert.equal(frame.success, false);
		assert.match(frame.error, /Command must be a JSON object/u);
	}
});
