import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const pi = new URL("../../node_modules/@earendil-works/pi-coding-agent/dist/index.js", import.meta.url).href;

/**
 * Run the built RPC runtime with one fixture extension and a flow ingress, so a prompt reaches the
 * command handler the way the product host dispatches it. `options.flowIngress` replaces the
 * pass-through factory with fixture source for admission, disposal, and parking behavior, and
 * `options.preMain` installs fixture hooks before the runtime starts. The child gets an IPC channel
 * so a fixture can report an event and the test can release it without timing guesses.
 */
export async function rpcFixture(t, source = "export default function () {}", options = {}) {
	const root = await mkdtemp(join(tmpdir(), "jouzu-flow-rpc-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const outcome = join(root, "outcome.json");
	const settlement = join(root, "settlement.json");
	const extension = join(root, "fixture.mjs");
	await writeFile(extension, typeof source === "function" ? source({ root, outcome }) : source);
	const flowIngress =
		typeof options.flowIngress === "function"
			? options.flowIngress({ root, outcome, settlement })
			: (options.flowIngress ??
				`async () => ({
				version: 1,
				submit(input, dispatch) { return dispatch(); }
			})`);
	const probe = `
		const { main } = await import(${JSON.stringify(pi)});
		${options.preMain ?? ""}
		await main(["--mode", "rpc", "--no-session", "--no-tools", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--extension", ${JSON.stringify(extension)}], {
			flowIngressFactory: ${options.flowOff ? "undefined" : flowIngress}
		});
	`;
	const child = spawn(process.execPath, ["--input-type=module", "--eval", probe], {
		cwd: root,
		env: { ...process.env, PI_CODING_AGENT_DIR: join(root, "agent"), PI_OFFLINE: "1" },
		stdio: ["pipe", "pipe", "pipe", "ipc"],
	});
	const events = new EventEmitter();
	const frames = [];
	const messages = [];
	let stderr = "";
	let buffer = "";
	let exit;
	child.stdout.setEncoding("utf8").on("data", (data) => {
		buffer += data;
		while (buffer.includes("\n")) {
			const newline = buffer.indexOf("\n");
			const line = buffer.slice(0, newline);
			buffer = buffer.slice(newline + 1);
			if (!line.trim()) continue;
			try {
				frames.push(JSON.parse(line));
			} catch {
				stderr += `\nUnexpected stdout: ${line.slice(0, 200)}`;
			}
		}
		events.emit("change");
	});
	child.stderr.setEncoding("utf8").on("data", (data) => {
		stderr += data;
		events.emit("change");
	});
	child.on("message", (message) => {
		messages.push(message);
		events.emit("change");
	});
	child.stdin.on("error", () => {});
	child.on("error", (error) => {
		stderr += `\nSpawn error: ${error.message}`;
		events.emit("change");
	});
	child.on("close", (code, signal) => {
		exit = { code, signal };
		events.emit("change");
	});
	t.after(() => {
		if (child.exitCode === null) child.kill("SIGKILL");
	});
	function waitFor(check, label, timeout = 15000) {
		return new Promise((resolve, reject) => {
			const finish = (error, value) => {
				clearTimeout(timer);
				events.off("change", inspect);
				if (error) reject(error);
				else resolve(value);
			};
			const inspect = () => {
				const value = check();
				if (value) finish(undefined, value);
				else if (exit) finish(new Error(`${label}: exited ${JSON.stringify(exit)}; ${stderr}`));
			};
			const timer = setTimeout(
				() => finish(new Error(`${label} deadline; ${stderr}; frames=${JSON.stringify(frames.slice(-3))}`)),
				timeout,
			);
			events.on("change", inspect);
			inspect();
		});
	}
	return {
		child,
		frames,
		messages,
		outcome,
		settlement,
		send: (message) => child.send(message),
		stderr: () => stderr,
		exit: () => exit,
		waitFor,
	};
}
