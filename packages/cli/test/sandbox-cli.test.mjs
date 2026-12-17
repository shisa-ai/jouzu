import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveJouzuPaths } from "../dist/paths.js";
import { Sandbox } from "../dist/sandbox/session.js";
import { limitsCommands, shellLimits, shellProblem } from "../dist/sandbox/shell.js";
import { SubagentManager } from "../dist/subagents/manager.js";
import { defaultAgentConfig } from "../dist/subagents/roles.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const limited = limitsCommands && !shellProblem(shellLimits({ read: "allow", write: "ask", rules: [] }, tmpdir()));

/** Request a batch or let a scripted provider choose the next batch from prior results. */
async function provider(t, calls) {
	const results = new Map();
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", () => {
			const data = JSON.parse(body);
			const messages = data.messages.filter((message) => message.role === "tool");
			for (const message of messages) results.set(message.tool_call_id, JSON.stringify(message.content));
			const done = messages.length > 0;
			const delta = done
				? { role: "assistant", content: "done" }
				: {
						role: "assistant",
						tool_calls: calls.map((call, index) => ({
							index,
							id: `call_${messages.length + index}`,
							type: "function",
							function: { name: call.name, arguments: JSON.stringify(call.args) },
						})),
					};
			const chunk = (value, finish = null) =>
				`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.end(`${chunk(delta)}${chunk({}, done ? "stop" : "tool_calls")}data: [DONE]\n\n`);
		});
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	t.after(() => {
		server.close();
		server.closeAllConnections();
	});
	return { results, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
}

function model(baseUrl) {
	return {
		id: "fixture",
		name: "Fixture",
		provider: "fixture",
		api: "openai-completions",
		baseUrl,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200000,
		maxTokens: 1000,
	};
}

/** A home, a project in it, and the calls that try the limits. */
function fixture(t) {
	const home = realpathSync(mkdtempSync(join(homedir(), ".jouzu-sandbox-cli-")));
	t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
	const root = join(home, "project");
	const other = join(home, "other");
	const paths = resolveJouzuPaths({ homeOverride: join(home, "jouzu"), env: {}, homeDir: home });
	for (const path of [root, other, paths.agentDir]) mkdirSync(path, { recursive: true, mode: 0o700 });
	writeFileSync(join(other, "notes"), "readable");
	const bash = (command) => ({ name: "bash", args: { command } });
	const calls = [
		{ name: "write", args: { path: "in.txt", content: "in" } },
		{ name: "write", args: { path: join(other, "out.txt"), content: "out" } },
		{ name: "read", args: { path: join(other, "notes") } },
		bash("echo shell > shell.txt && cat ../other/notes"),
		bash("echo no > ../other/shell.txt"),
	];
	return { home, root, other, paths, calls };
}

function assertLimited({ root, other }, results) {
	assert.equal(readFileSync(join(root, "in.txt"), "utf8"), "in");
	assert.match(results.get("call_1"), /nobody can answer/);
	assert.equal(existsSync(join(other, "out.txt")), false);
	assert.match(results.get("call_2"), /readable/);
	if (!limited) return;
	assert.equal(readFileSync(join(root, "shell.txt"), "utf8"), "shell\n");
	assert.match(results.get("call_3"), /readable/);
	assert.equal(existsSync(join(other, "shell.txt")), false);
	assert.match(results.get("call_4"), /No additional access/);
	assert.doesNotMatch(results.get("call_4"), /request_access/);
}

const run = (t, f, env, args = ["--no-session", "-p", "go"]) => {
	const kept = ["PATH", "SystemRoot", "TEMP", "TMP", "LANG", "LC_ALL"].filter((name) => process.env[name]);
	const child = spawn(process.execPath, [cli, ...args], {
		cwd: f.root,
		env: {
			...Object.fromEntries(kept.map((name) => [name, process.env[name]])),
			HOME: f.home,
			USERPROFILE: f.home,
			TERM: "dumb",
			JOUZU_HOME: join(f.home, "jouzu"),
			JOUZU_PROFILE: "core",
			JOUZU_NO_UPDATE: "1",
			JOUZU_NO_PI_IMPORT: "1",
			PI_OFFLINE: "1",
			...env,
		},
		stdio: ["ignore", "ignore", "pipe"],
	});
	t.after(() => child.kill("SIGKILL"));
	let errors = "";
	child.stderr.on("data", (chunk) => {
		errors += chunk;
	});
	return new Promise((done) => child.on("exit", (code) => done({ code, errors })));
};

function settings(f, baseUrl) {
	const { provider: _provider, api, baseUrl: url, ...entry } = model(baseUrl);
	writeFileSync(
		join(f.paths.agentDir, "models.json"),
		JSON.stringify({ providers: { fixture: { baseUrl: url, api, apiKey: "fixture", models: [entry] } } }),
	);
	writeFileSync(
		join(f.paths.agentDir, "settings.json"),
		JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture" }),
	);
}

test("sandbox CLI: a one-shot session is limited and never waits", { timeout: 60000 }, async (t) => {
	const f = fixture(t);
	const { results, baseUrl } = await provider(t, f.calls);
	settings(f, baseUrl);
	const { code, errors } = await run(t, f, { JOUZU_SANDBOX: "project" });
	assert.equal(code, 0, errors);
	assertLimited(f, results);
});

test("sandbox CLI: background tasks get the same limits", { skip: !limited, timeout: 60000 }, async (t) => {
	const f = fixture(t);
	const command = "echo in > bg.txt; echo out > ../other/bg.txt; echo done > finished.txt";
	const { results, baseUrl } = await provider(t, [
		{ name: "bg_task", args: { action: "spawn", command, notifyOnExit: false } },
		{ name: "bash", args: { command: "for i in $(seq 100); do test -e finished.txt && break; sleep 0.1; done" } },
	]);
	settings(f, baseUrl);
	const { code, errors } = await run(t, f, { JOUZU_SANDBOX: "project" });
	assert.equal(code, 0, errors);
	assert.ok(existsSync(join(f.root, "finished.txt")), results.get("call_0"));
	assert.equal(existsSync(join(f.root, "bg.txt")), true);
	assert.equal(existsSync(join(f.other, "bg.txt")), false);
});

test("sandbox CLI: a child agent keeps the parent's rules", { timeout: 60000 }, async (t) => {
	const f = fixture(t);
	const { results, baseUrl } = await provider(t, f.calls);
	let completed;
	const done = new Promise((resolve) => {
		completed = resolve;
	});
	const manager = new SubagentManager(f.paths, "parent", 2, undefined, (entry) => completed(entry));
	manager.launch({
		role: { ...defaultAgentConfig().roles[1], model: "same", thinking: "same" },
		model: model(baseUrl),
		thinkingLevel: "off",
		auth: { apiKey: "fixture" },
		cwd: f.root,
		task: "go",
		userAgentDir: f.paths.agentDir,
		runtimeStateDir: f.paths.stateDir,
		runtimeCacheDir: f.paths.cacheDir,
		sandbox: Sandbox.open(f.root, f.paths).snapshot(),
	});
	const entry = await done;
	await manager.dispose();
	assert.equal(entry.status, "completed", entry.result);
	assertLimited(f, results);
});

test("sandbox CLI: a setting it cannot apply stops the launch", { timeout: 60000 }, async (t) => {
	const f = fixture(t);
	for (const [env, message] of [
		[{ JOUZU_SANDBOX: "restricted" }, /must be project or off/],
		[{ JOUZU_SANDBOX: "project", JOUZU_SANDBOX_APPROVAL: "sometimes" }, /must be ask, auto or deny/],
	]) {
		const { code, errors } = await run(t, f, env);
		assert.notEqual(code, 0);
		assert.match(errors, message);
	}
});
