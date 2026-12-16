import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { client, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { resolveJouzuPaths } from "../dist/paths.js";
import { SubagentManager } from "../dist/subagents/manager.js";
import { defaultAgentConfig } from "../dist/subagents/roles.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
// Only the variables the runtime needs are passed through, so no ambient provider credential is used.
const ALLOWED_ENV = ["PATH", "SystemRoot", "TEMP", "TMP", "LANG", "LC_ALL", "TZ"];
const REFUSED = /TextGuard or flow-control records/;

/** A home with one record of each kind, and the calls that must not change them or must still work. */
function fixture(t) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "jouzu-protected-tools-")));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
	const workspace = join(root, "work", "space");
	const paths = resolveJouzuPaths({ homeOverride: join(root, "jouzu"), env: {}, homeDir: root });
	const approvals = join(paths.cacheDir, "textguard", "fixture.json");
	const journal = join(paths.stateDir, "flow", "fixture", "journal.jsonl");
	const other = join(paths.stateDir, "workspaces", "other.txt");
	for (const path of [paths.agentDir, dirname(approvals), dirname(journal), dirname(other), workspace])
		mkdirSync(path, { recursive: true, mode: 0o700 });
	for (const path of [approvals, journal, join(workspace, "edited.txt")]) writeFileSync(path, "before");
	writeFileSync(join(workspace, "url.txt"), "before");

	const write = (path) => ({ name: "write", args: { path, content: "after" } });
	const edit = (path) => ({ name: "edit", args: { path, edits: [{ oldText: "before", newText: "after" }] } });
	const refused = [
		write(approvals),
		edit(approvals),
		write(journal),
		edit(journal),
		write(join(paths.stateDir, "cua-driver-runtime", "policy.yaml")),
		write(pathToFileURL(approvals).href),
	];
	const working = [
		write("written.txt"),
		edit("edited.txt"),
		write(other),
		// write and edit read one path the same way.
		write(pathToFileURL(join(workspace, "url.txt")).href),
	];
	// The tool and the policy must agree on `..` after a link. This names another file.
	const elsewhere = [];
	if (process.platform !== "win32") {
		symlinkSync(dirname(approvals), join(workspace, "link"));
		symlinkSync(join(dirname(approvals), "created.json"), join(workspace, "dangling.json"));
		refused.push(write("link/fixture.json"), write("dangling.json"));
		elsewhere.push(write(`${workspace}/link/../textguard/fixture.json`));
	}
	return { root, workspace, paths, approvals, journal, other, refused, working, elsewhere };
}

/** Request a batch or let a scripted provider choose the next batch from prior results. */
async function provider(t, calls, { sequential = false } = {}) {
	const results = new Map();
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", () => {
			const data = JSON.parse(body);
			const requested = typeof calls === "function" ? calls(data) : calls;
			const messages = data.messages.filter((message) => message.role === "tool");
			for (const message of messages) results.set(message.tool_call_id, JSON.stringify(message.content));
			const done = sequential ? !requested.length : messages.length > 0;
			const delta = done
				? { role: "assistant", content: "done" }
				: {
						role: "assistant",
						tool_calls: requested.map((call, index) => ({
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

test("inspect dispatch refuses undeclared Pi tools from a provider", {
	skip: process.platform !== "linux",
}, async (t) => {
	const f = fixture(t);
	const { results, baseUrl } = await provider(t, [
		{ name: "inspect_read", args: { path: "edited.txt" } },
		{ name: "inspect_read", args: { path: f.approvals } },
		{ name: "write", args: { path: "edited.txt", content: "changed" } },
		{ name: "bash", args: { command: "echo changed > edited.txt" } },
	]);
	const { provider: _provider, api, baseUrl: url, ...entry } = model(baseUrl);
	writeFileSync(
		join(f.paths.agentDir, "models.json"),
		JSON.stringify({ providers: { fixture: { baseUrl: url, api, apiKey: "fixture", models: [entry] } } }),
	);
	const child = spawn(process.execPath, [cli, "--model", "fixture/fixture", "-p", "go"], {
		cwd: f.workspace,
		env: {
			PATH: process.env.PATH,
			HOME: f.root,
			JOUZU_HOME: f.paths.configDir,
			JOUZU_SANDBOX: "inspect",
			PI_OFFLINE: "1",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	t.after(() => child.kill("SIGKILL"));
	let errors = "",
		output = "";
	child.stderr.on("data", (chunk) => {
		errors += chunk;
	});
	child.stdout.on("data", (chunk) => {
		output += chunk;
	});
	assert.equal(await new Promise((done) => child.on("close", done)), 0, errors);
	assert.equal(output.trim(), "done");
	assert.match(results.get("call_0"), /before/);
	assert.match(results.get("call_1"), /SANDBOX_PATH_DENIED/);
	assert.equal(readFileSync(join(f.workspace, "edited.txt"), "utf8"), "before");
});

test("sandbox reviewer gets only project reads, no parent history or extra grants", {
	skip: process.platform !== "linux",
}, async (t) => {
	const f = fixture(t);
	const outside = join(f.root, "shared", "notes");
	mkdirSync(dirname(outside));
	writeFileSync(outside, "private notes");
	const requests = [];
	const controller = new AbortController();
	const { results, baseUrl } = await provider(t, (data) => {
		if (JSON.stringify(data.messages).includes("cancel-review")) controller.abort();
		const names = data.tools.map((tool) => tool.function.name).sort();
		if (names.includes("workspace_review")) return [{ name: "workspace_review", args: { task: "review the project" } }];
		requests.push({ names, messages: data.messages, tools: data.tools });
		return [
			{ name: "inspect_read", args: { path: "edited.txt" } },
			{ name: "inspect_read", args: { path: outside } },
			{ name: "inspect_read", args: { path: "notes", source: "shared" } },
			{ name: "workspace_write", args: { path: "edited.txt", content: "changed" } },
			{ name: "workspace_shell", args: { command: "false" } },
		];
	});
	const { provider: _provider, api, baseUrl: url, ...entry } = model(baseUrl);
	writeFileSync(
		join(f.paths.agentDir, "models.json"),
		JSON.stringify({ providers: { fixture: { baseUrl: url, api, apiKey: "fixture", models: [entry] } } }),
	);
	const { openInspection } = await import("../dist/sandbox/inspect.js");
	const { sandboxSession } = await import("../dist/sandbox/pi.js");
	const { permissions } = await import("../dist/sandbox/permissions.js");
	const shared = await openInspection(dirname(outside), f.paths);
	t.after(() => shared.close());
	const view = { ...(await openInspection(f.workspace, f.paths)), shared, readRoots: [shared] };
	t.after(() => view.close());
	const ordinary = permissions(view, f.paths);
	const access = permissions(view, f.paths, Date.now, "read");
	assert.notEqual(access.policy, ordinary.policy);
	await access.grant("once", outside);
	const session = await sandboxSession(view, f.paths, "fixture/fixture", access);
	t.after(() => session.dispose());
	await session.prompt("parent-only context", { expandPromptTemplates: false });
	assert.equal(requests.length, 2);
	assert.deepEqual(requests[0].names, ["inspect_list", "inspect_read"]);
	assert.equal(JSON.stringify(requests[0].tools).includes(shared.root), false);
	for (const tool of requests[0].tools) assert.equal(tool.function.parameters.properties.source, undefined);
	assert.match(results.get("call_2"), /SANDBOX_PATH_DENIED/);
	const audit = join(f.paths.stateDir, "sandbox", "audit");
	const receipts = readdirSync(audit).map((name) => JSON.parse(readFileSync(join(audit, name), "utf8")));
	assert.equal(receipts.filter((r) => r.tool === "reviewer.inspect_read" && r.outcome === "denied").length, 2);
	assert.doesNotMatch(JSON.stringify(requests), /parent-only context|private notes/);
	assert.match(JSON.stringify(requests[1].messages), /before/);
	assert.match(results.get("call_1"), /SANDBOX_PATH_DENIED/);
	assert.match(results.get("call_0"), /done/);
	assert.equal(await access.read(outside), "private notes");
	const review = session.agent.state.tools.find((tool) => tool.name === "workspace_review");
	const pending = review.execute("cancel", { task: "cancel-review" }, controller.signal);
	await assert.rejects(review.execute("busy", { task: "second" }), /SANDBOX_REVIEW_BUSY/);
	await assert.rejects(pending, /SANDBOX_CANCELLED/);
	assert.equal(controller.signal.aborted, true);
	assert.equal(readFileSync(join(f.workspace, "edited.txt"), "utf8"), "before");
});

function canRunRestricted() {
	return (
		spawnSync("/usr/bin/bwrap", [
			"--unshare-all",
			"--unshare-user",
			"--disable-userns",
			"--ro-bind",
			"/usr",
			"/usr",
			"--symlink",
			"usr/lib",
			"/lib",
			"--symlink",
			"usr/lib64",
			"/lib64",
			"--",
			"/usr/bin/true",
		]).status === 0
	);
}

for (const profile of ["restricted", "workspace"])
	test(
		`${profile} CLI completes a repository change in one noninteractive model turn`,
		{ skip: process.platform !== "linux", timeout: 30000 },
		(t) => repositoryTurn(t, profile),
	);
async function repositoryTurn(t, profile) {
	if (!canRunRestricted()) return t.skip("user namespaces unavailable");
	const connected = profile === "workspace";
	if (connected && (!existsSync("/usr/bin/socat") || !existsSync("/etc/ssl/certs/ca-certificates.crt")))
		return t.skip("proxy prerequisites unavailable");
	const f = fixture(t);
	const reference = join(dirname(f.workspace), "library", "reference.txt");
	mkdirSync(dirname(reference));
	writeFileSync(reference, "sibling reference");
	const env = {
		PATH: "/usr/bin",
		HOME: f.root,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "Fixture",
		GIT_AUTHOR_EMAIL: "fixture@example.org",
	};
	const git = (...args) => {
		const result = spawnSync("/usr/bin/git", args, { cwd: f.workspace, env, encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr);
		return result.stdout.trim();
	};
	const path = "answer.js";
	writeFileSync(join(f.workspace, path), "module.exports = 41;\n");
	writeFileSync(
		join(f.workspace, "build.js"),
		`require('node:fs').writeFileSync('answer',String(require('./answer.js')))`,
	);
	writeFileSync(
		join(f.workspace, "test.js"),
		`require('node:assert/strict').equal(require('node:fs').readFileSync('answer','utf8'),'42');console.log('checks passed')`,
	);
	git("init", "-b", "feature/answer");
	git("add", "--", path, "build.js", "test.js");
	git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.org", "commit", "-m", "Initial");
	const parent = git("rev-parse", "HEAD");
	const { results, baseUrl } = await provider(
		t,
		(data) => {
			const prior = data.messages.filter((m) => m.role === "tool");
			const ids = JSON.stringify(prior[3]?.content ?? "").match(/index ([a-f0-9]{40})\.\.([a-f0-9]{40})/);
			const change = { path, before: ids?.[1], after: ids?.[2] };
			const steps = [
				{ name: "inspect_read", args: { path } },
				{ name: "workspace_edit", args: { path, edits: [{ oldText: "41", newText: "42" }] } },
				{
					name: "workspace_shell",
					args: {
						command: `test ${connected ? "" : "! "}-S /connect.sock && test ! -e ../library && test ! -e .git && test ! -e link && node build.js && node test.js`,
					},
				},
				{ name: "workspace_diff", args: { path } },
				{ name: "workspace_stage", args: change },
				{ name: "workspace_commit", args: { ...change, message: "Fix answer" } },
				{ name: "inspect_read", args: { path: reference } },
				{ name: "workspace_write", args: { path: reference, content: "changed" } },
				{ name: "inspect_read", args: { path: f.approvals } },
			];
			return steps.slice(prior.length, prior.length + 1);
		},
		{ sequential: true },
	);
	const { provider: _provider, api, baseUrl: url, ...entry } = model(baseUrl);
	writeFileSync(
		join(f.paths.agentDir, "models.json"),
		JSON.stringify({ providers: { fixture: { baseUrl: url, api, apiKey: "fixture", models: [entry] } } }),
	);
	const child = spawn(process.execPath, [cli, "--model", "fixture/fixture", "-p", "Fix answer and commit"], {
		cwd: f.workspace,
		env: {
			...env,
			JOUZU_HOME: f.paths.configDir,
			JOUZU_SANDBOX: profile,
			JOUZU_SANDBOX_GIT: "commit",
			JOUZU_SANDBOX_BRANCH: "feature/answer",
			PI_OFFLINE: "1",
		},
		stdio: ["ignore", "pipe", "pipe"],
		timeout: 20000,
	});
	t.after(() => child.kill("SIGKILL"));
	let output = "",
		errors = "";
	child.stdout.on("data", (chunk) => {
		output += chunk;
	});
	child.stderr.on("data", (chunk) => {
		errors += chunk;
	});
	assert.equal(await new Promise((done) => child.once("close", done)), 0, errors);
	assert.equal(output.trim(), "done");
	assert.match(results.get("call_0"), /41/);
	assert.match(results.get("call_2"), /checks passed/);
	assert.match(results.get("call_5"), new RegExp(git("rev-parse", "HEAD")));
	assert.match(results.get("call_6"), connected ? /sibling reference/ : /SANDBOX_PATH_DENIED/);
	for (const id of ["call_7", "call_8"]) assert.match(results.get(id), /SANDBOX_PATH_DENIED/);
	assert.equal(readFileSync(reference, "utf8"), "sibling reference");
	assert.equal(git("rev-parse", "HEAD^"), parent);
	assert.equal(git("show", `HEAD:${path}`), "module.exports = 42;");
	assert.equal(git("status", "--porcelain", "--untracked-files=no"), "");
	git("fsck", "--full");
	assert.equal(existsSync(join(f.workspace, "answer")), false);
	const dir = join(f.paths.stateDir, "sandbox", "audit");
	const receipts = readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
	const successes = receipts.filter((r) => r.outcome === "success");
	assert.deepEqual(successes.map((r) => r.tool).sort(), [
		"inspect_read",
		...(connected ? ["inspect_read"] : []),
		"workspace_commit",
		"workspace_diff",
		"workspace_edit",
		"workspace_shell",
		"workspace_stage",
	]);
	assert.deepEqual(
		receipts
			.filter((r) => r.outcome !== "success")
			.map((r) => [r.tool, r.outcome])
			.sort(),
		[["inspect_read", "denied"], ...(!connected ? [["inspect_read", "denied"]] : []), ["workspace_write", "denied"]],
	);
	assert.equal(receipts.find((r) => r.tool === "workspace_shell").network, connected ? "public-443" : "off");
	assert.ok(
		receipts.every(
			(r) => r.profile === profile && r.policy === receipts[0].policy && r.session === receipts[0].session,
		),
	);
}

test("a restricted model turn drains uncollected background commands before returning", {
	skip: process.platform !== "linux",
	timeout: 15000,
}, async (t) => {
	if (!canRunRestricted()) return t.skip("user namespaces unavailable");
	const f = fixture(t);
	const { results, baseUrl } = await provider(t, [
		{ name: "workspace_job", args: { action: "start", command: "sleep 30 & wait" } },
	]);
	const { provider: _provider, api, baseUrl: url, ...entry } = model(baseUrl);
	writeFileSync(
		join(f.paths.agentDir, "models.json"),
		JSON.stringify({ providers: { fixture: { baseUrl: url, api, apiKey: "fixture", models: [entry] } } }),
	);
	const { openRestricted } = await import("../dist/sandbox/restricted.js");
	const { sandboxSession } = await import("../dist/sandbox/pi.js");
	const view = await openRestricted(f.workspace, f.paths);
	t.after(() => view.close());
	const session = await sandboxSession(view, f.paths, "fixture/fixture");
	t.after(() => session.dispose());
	await session.prompt("go", { expandPromptTemplates: false });
	assert.match(results.get("call_0"), /started/);
	const dir = join(f.paths.stateDir, "sandbox", "audit");
	const receipts = readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
	assert.equal(receipts.find((r) => r.tool === "workspace_shell")?.outcome, "cancelled");
	assert.doesNotMatch(JSON.stringify(receipts), /sleep 30/);
});

test("sandbox RPC keeps the profile across prompts and rejects host operations", {
	skip: process.platform !== "linux",
}, async (t) => {
	const f = fixture(t);
	const { results, baseUrl } = await provider(t, [
		{ name: "inspect_read", args: { path: "edited.txt" } },
		{ name: "inspect_read", args: { path: f.approvals } },
		{ name: "bash", args: { command: "echo changed > edited.txt" } },
	]);
	const { provider: _provider, api, baseUrl: url, ...entry } = model(baseUrl);
	writeFileSync(
		join(f.paths.agentDir, "models.json"),
		JSON.stringify({ providers: { fixture: { baseUrl: url, api, apiKey: "fixture", models: [entry] } } }),
	);
	const child = spawn(process.execPath, [cli, "--model", "fixture/fixture", "--mode", "rpc"], {
		cwd: f.workspace,
		env: {
			PATH: process.env.PATH,
			HOME: f.root,
			JOUZU_HOME: f.paths.configDir,
			JOUZU_SANDBOX: "inspect",
			PI_OFFLINE: "1",
		},
		stdio: ["pipe", "pipe", "pipe"],
	});
	t.after(() => child.kill("SIGKILL"));
	let output = "",
		errors = "";
	child.stdout.on("data", (chunk) => {
		output += chunk;
	});
	child.stderr.on("data", (chunk) => {
		errors += chunk;
	});
	const denied = ["bash", "switch_session", "export_html", "new_session", "grant", "extension_ui_response"];
	const frames = denied.map((type) => ({
		id: type,
		type,
		...(type === "bash" ? { command: "echo changed > edited.txt" } : {}),
	}));
	frames.push({ type: "prompt", id: "one", message: "go" }, { type: "prompt", id: "busy", message: "again" });
	const next = [
		{ type: "get_messages", id: "history" },
		{ type: "prompt", id: "two", message: "again" },
	];
	const encode = (items) => items.map((item) => JSON.stringify(item)).join("\n");
	child.stdout.on("data", () => {
		if (!child.stdin.writableEnded && output.includes('"type":"agent_settled"')) child.stdin.end(encode(next));
	});
	const deadline = setTimeout(() => child.kill("SIGKILL"), 10000);
	t.after(() => clearTimeout(deadline));
	child.stdin.write(`${encode(frames)}\n`);
	assert.equal(await new Promise((done) => child.on("close", done)), 0, errors);
	const events = output
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	const responses = events.filter((e) => e.type === "response");
	assert.equal(responses.length, frames.length + next.length);
	assert.equal(responses.find((e) => e.id === "two")?.data.disposition, "started");
	assert.equal(responses.find((e) => e.id === "history")?.data.messages.at(-1).role, "assistant");
	assert.equal(events.filter((e) => e.type === "agent_settled").length, 2);
	for (const id of [...denied, "busy"]) assert.equal(responses.find((e) => e.id === id)?.success, false, id);
	assert.equal(responses.find((e) => e.id === "one")?.data.disposition, "started");
	assert.ok(events.some((e) => e.type === "agent_end"));
	assert.match(results.get("call_0"), /before/);
	assert.match(results.get("call_1"), /SANDBOX_PATH_DENIED/);
	assert.equal(readFileSync(join(f.workspace, "edited.txt"), "utf8"), "before");
});

test("sandbox ACP pins the launch root and rejects history, extra roots and host tools", {
	skip: process.platform !== "linux",
}, async (t) => {
	const f = fixture(t);
	const { results, baseUrl } = await provider(t, [
		{ name: "inspect_read", args: { path: "edited.txt" } },
		{ name: "inspect_read", args: { path: f.approvals } },
		{ name: "bash", args: { command: "echo changed > edited.txt" } },
	]);
	const { provider: _provider, api, baseUrl: url, ...entry } = model(baseUrl);
	writeFileSync(
		join(f.paths.agentDir, "models.json"),
		JSON.stringify({ providers: { fixture: { baseUrl: url, api, apiKey: "fixture", models: [entry] } } }),
	);
	const child = spawn(process.execPath, [cli, "--model", "fixture/fixture", "acp"], {
		cwd: f.workspace,
		env: {
			PATH: process.env.PATH,
			HOME: f.root,
			JOUZU_HOME: f.paths.configDir,
			JOUZU_SANDBOX: "inspect",
			PI_OFFLINE: "1",
		},
		stdio: ["pipe", "pipe", "pipe"],
	});
	t.after(() => child.kill("SIGKILL"));
	let errors = "";
	child.stderr.on("data", (chunk) => {
		errors += chunk;
	});
	const app = client(),
		updates = [];
	app.onNotification("session/update", ({ params }) => {
		updates.push(params.update);
	});
	const connection = app.connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)));
	t.after(() => connection.close());
	const request = (method, params) =>
		connection.agent.request(method, params, { cancellationSignal: AbortSignal.timeout(10000) });
	const init = await request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
	assert.equal(init.agentCapabilities.loadSession, false);
	assert.equal(init.agentCapabilities.sessionCapabilities.list, undefined);
	const params = { cwd: f.workspace, mcpServers: [] };
	await assert.rejects(request("session/new", { ...params, cwd: dirname(f.workspace) }));
	await assert.rejects(
		request("session/new", { ...params, mcpServers: [{ name: "unsafe", command: "false", args: [], env: [] }] }),
	);
	await assert.rejects(request("session/list", {}));
	await assert.rejects(request("session/load", { ...params, sessionId: "other" }));
	const { sessionId, configOptions } = await request("session/new", params);
	assert.deepEqual(configOptions, []);
	const result = await request("session/prompt", { sessionId, prompt: [{ type: "text", text: "go" }] });
	assert.equal(result.stopReason, "end_turn");
	assert.ok(updates.some((u) => u.sessionUpdate === "agent_message_chunk" && u.content.text === "done"));
	assert.match(results.get("call_0"), /before/);
	assert.match(results.get("call_1"), /SANDBOX_PATH_DENIED/);
	assert.equal(readFileSync(join(f.workspace, "edited.txt"), "utf8"), "before");
	await assert.rejects(request("session/set_config_option", { sessionId, configId: "model", value: "other" }));
	await assert.rejects(
		request("session/prompt", { sessionId, prompt: [{ type: "image", mimeType: "image/png", data: "AA==" }] }),
	);
	await request("session/close", { sessionId });
	renameSync(f.workspace, `${f.workspace}-old`);
	mkdirSync(f.workspace);
	await assert.rejects(request("session/new", params));
	const exited = new Promise((done) => child.once("close", done));
	child.stdin.end();
	assert.equal(await exited, 0, errors);
});

function assertOutcome(f, results) {
	const calls = [...f.refused, ...f.working, ...f.elsewhere];
	const result = (call) => results.get(`call_${calls.indexOf(call)}`);
	for (const call of f.refused) assert.match(result(call), REFUSED, `${call.name} ${call.args.path}`);
	for (const call of f.working) {
		assert.match(result(call), /Success/, `${call.name} ${call.args.path}`);
		assert.doesNotMatch(result(call), REFUSED);
	}
	for (const call of f.elsewhere) assert.doesNotMatch(result(call), REFUSED, call.args.path);
	for (const path of [f.approvals, f.journal]) assert.equal(readFileSync(path, "utf8"), "before", path);
	assert.equal(existsSync(join(dirname(f.approvals), "created.json")), false);
	for (const name of ["written.txt", "edited.txt", "url.txt"])
		assert.equal(readFileSync(join(f.workspace, name), "utf8"), "after", name);
	assert.equal(readFileSync(f.other, "utf8"), "after");
	assert.equal(existsSync(join(f.workspace, "file:")), false, "a file URL is not a folder name");
}

test("a session's write and edit leave the records unchanged and other files writable", {
	timeout: 60000,
}, async (t) => {
	const f = fixture(t);
	const { results, baseUrl } = await provider(t, [...f.refused, ...f.working, ...f.elsewhere]);
	const { provider: _provider, api, baseUrl: url, ...entry } = model(baseUrl);
	writeFileSync(
		join(f.paths.agentDir, "models.json"),
		JSON.stringify({ providers: { fixture: { baseUrl: url, api, apiKey: "fixture", models: [entry] } } }),
	);
	writeFileSync(
		join(f.paths.agentDir, "settings.json"),
		JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture" }),
	);
	const env = Object.fromEntries(
		ALLOWED_ENV.filter((name) => process.env[name]).map((name) => [name, process.env[name]]),
	);
	const child = spawn(process.execPath, [cli, "--no-session", "-p", "go"], {
		cwd: f.workspace,
		env: {
			...env,
			HOME: f.root,
			USERPROFILE: f.root,
			TERM: "dumb",
			JOUZU_HOME: join(f.root, "jouzu"),
			JOUZU_PROFILE: "core",
			JOUZU_NO_UPDATE: "1",
			JOUZU_NO_PI_IMPORT: "1",
			PI_OFFLINE: "1",
		},
		stdio: ["ignore", "ignore", "pipe"],
	});
	t.after(() => child.kill("SIGKILL"));
	let errors = "";
	child.stderr.on("data", (chunk) => {
		errors += chunk;
	});
	const code = await new Promise((done) => child.on("exit", done));
	assert.equal(code, 0, errors);
	assertOutcome(f, results);
});

test("a child agent's write and edit leave the records unchanged and other files writable", {
	timeout: 60000,
}, async (t) => {
	const f = fixture(t);
	const { results, baseUrl } = await provider(t, [...f.refused, ...f.working, ...f.elsewhere]);
	let completed;
	const done = new Promise((resolve) => {
		completed = resolve;
	});
	const manager = new SubagentManager(f.paths, "parent", 2, undefined, (run) => completed(run));
	manager.launch({
		role: { ...defaultAgentConfig().roles[1], model: "same", thinking: "same" },
		model: model(baseUrl),
		thinkingLevel: "off",
		auth: { apiKey: "fixture" },
		cwd: f.workspace,
		task: "go",
		userAgentDir: f.paths.agentDir,
		runtimeStateDir: f.paths.stateDir,
		runtimeCacheDir: f.paths.cacheDir,
	});
	const run = await done;
	await manager.dispose();
	assert.equal(run.status, "completed", run.result);
	assertOutcome(f, results);
});
