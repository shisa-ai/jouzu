import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveJouzuPaths } from "../dist/paths.js";
import { newGrant, savedAccess } from "../dist/sandbox/saved.js";
import { limitsCommands, shellLimits, shellProblem } from "../dist/sandbox/shell.js";

/**
 * Everyday development in a sandboxed session with nobody to answer a question. Every step goes through
 * the CLI and the tools a model gets. If one of these needs approval, the sandbox is in the way.
 */
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const limited = limitsCommands && !shellProblem(shellLimits({ read: "allow", write: "ask", rules: [] }, tmpdir()));

function fixture(t) {
	// Not in the temporary folder, which every session may change.
	const home = realpathSync(mkdtempSync(join(homedir(), ".jouzu-sandbox-dev-")));
	t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
	const root = join(home, "project");
	const sibling = join(home, "library");
	const paths = resolveJouzuPaths({ homeOverride: join(home, "jouzu"), env: {}, homeDir: home });
	for (const path of [join(root, "src"), sibling, join(home, "elsewhere"), join(home, ".ssh"), paths.agentDir])
		mkdirSync(path, { recursive: true, mode: 0o700 });
	writeFileSync(join(home, ".ssh", "id_work"), "PRIVATE");
	writeFileSync(join(root, "AGENTS.md"), "# Agents\n");
	execFileSync("git", ["init", "-q"], { cwd: root });
	return { home, root, sibling, paths };
}

/** Run one session. Each turn is a list of calls, made one at a time. Returns their results by name. */
async function session(t, f, turns, { env = { JOUZU_SANDBOX: "project" }, refused = false } = {}) {
	const results = new Map();
	let tools = [];
	const server = createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		const { messages, tools: offered } = JSON.parse(body);
		tools = offered.map((tool) => tool.function.name).sort();
		const turn = messages.filter((message) => message.role === "user").length - 1;
		const last = messages.findLastIndex((message) => message.role === "user");
		const done = messages.slice(last).filter((message) => message.role === "tool");
		if (done.length) results.set(turns[turn][done.length - 1].id, JSON.stringify(done.at(-1).content));
		const next = turns[turn]?.[done.length];
		const delta = next
			? {
					role: "assistant",
					tool_calls: [
						{
							index: 0,
							id: `call_${turn}_${done.length}`,
							type: "function",
							function: { name: next.tool, arguments: JSON.stringify(next.args) },
						},
					],
				}
			: { role: "assistant", content: "done" };
		const chunk = (value, finish = null) =>
			`data: ${JSON.stringify({ id: "f", object: "chat.completion.chunk", choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.end(`${chunk(delta)}${chunk({}, next ? "tool_calls" : "stop")}data: [DONE]\n\n`);
	});
	await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
	t.after(() => {
		server.close();
		server.closeAllConnections();
	});
	const model = { id: "fixture", contextWindow: 200000, maxTokens: 1000 };
	writeFileSync(
		join(f.paths.agentDir, "models.json"),
		JSON.stringify({
			providers: {
				fixture: {
					baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
					api: "openai-completions",
					apiKey: "fixture",
					models: [model],
				},
			},
		}),
	);
	writeFileSync(
		join(f.paths.agentDir, "settings.json"),
		JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture" }),
	);
	const kept = ["PATH", "SystemRoot", "TEMP", "TMP", "LANG", "LC_ALL"].filter((name) => process.env[name]);
	const child = spawn(process.execPath, [cli, "--no-session", "-p", ...turns.map((_, index) => `turn ${index}`)], {
		cwd: f.root,
		env: {
			...Object.fromEntries(kept.map((name) => [name, process.env[name]])),
			HOME: f.home,
			USERPROFILE: f.home,
			TERM: "dumb",
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.com",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.com",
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
	const code = await new Promise((done) => child.on("exit", done));
	assert.equal(code, 0, errors);
	for (const { id, expect } of turns.flat()) {
		assert.ok(results.has(id), `${id} did not run`);
		if (!refused) assert.doesNotMatch(results.get(id), /\[?Sandbox: /, id);
		if (expect) assert.match(results.get(id), expect, id);
	}
	return { results, tools };
}
const write = (path, content = "x\n") => ({ id: `write ${path}`, tool: "write", args: { path, content } });
const bash = (id, command, expect) => ({ id, tool: "bash", args: { command }, expect });

test("sandbox development: project files of every kind can be created and changed", { timeout: 60000 }, async (t) => {
	const f = fixture(t);
	const files = [
		"src/a.ts",
		"src/features/export/csv.test.ts",
		"package.json",
		".gitignore",
		".gitattributes",
		".github/workflows/ci.yml",
		".gitlab-ci.yml",
		".env",
		".env.example",
		".npmrc",
		".vscode/settings.json",
		".claude/settings.json",
		"gradle.properties",
		"certs/test.pem",
		"CLAUDE.md",
		"skills/one/SKILL.md",
	];
	await session(t, f, [
		[
			...files.map((path) => write(path)),
			{
				id: "edit AGENTS.md",
				tool: "edit",
				args: { path: "AGENTS.md", edits: [{ oldText: "# Agents", newText: "# Rules" }] },
			},
		],
	]);
	for (const path of files) assert.equal(readFileSync(join(f.root, path), "utf8"), "x\n", path);
	assert.equal(readFileSync(join(f.root, "AGENTS.md"), "utf8"), "# Rules\n");
});

test("sandbox development: commands and file tools share one lasting project", {
	skip: !limited,
	timeout: 120000,
}, async (t) => {
	const f = fixture(t);
	const dependency = join(f.root, "node_modules", "demo");
	mkdirSync(dependency, { recursive: true });
	writeFileSync(join(dependency, "index.js"), "module.exports = 42;\n");
	await session(t, f, [
		[
			write("src/use.js", "console.log(require('demo'));\n"),
			bash("use an installed dependency", "node src/use.js", /42/),
			bash("build", "mkdir -p dist && echo 'console.log(\"built\")' > dist/out.js"),
			bash("use the build", "node dist/out.js", /built/),
			bash("format in place", "printf 'formatted\\n' > src/use.txt"),
			{ id: "read it", tool: "read", args: { path: "src/use.txt" }, expect: /formatted/ },
			bash(
				"move and delete",
				"mkdir src/new && git mv -k x y; mv src/use.txt src/new/ && rm dist/out.js && ls src/new",
				/use.txt/,
			),
			bash("create an environment", "python3 -m venv --without-pip .venv"),
			bash("use the environment", ".venv/bin/python -c 'import sys; print(sys.prefix)'", /project\/.venv/),
			bash("run an executable", "printf '#!/bin/sh\\necho ran\\n' > run.sh && chmod +x run.sh && ./run.sh", /ran/),
			bash(
				"install a hook",
				"printf '#!/bin/sh\\ntouch hook-ran\\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit",
			),
			bash("commit", "printf 'node_modules\\n.venv\\n' > .gitignore && git add . && git commit -qm one"),
			bash(
				"branch",
				"git switch -qc two && echo more >> src/use.js && git diff --stat && git stash -q && git status",
				/use.js/,
			),
			bash("worktree", "git worktree add -q ./tree && git -C tree log --oneline", /one/),
		],
	]);
	assert.ok(existsSync(join(f.root, "src", "new", "use.txt")));
	assert.ok(existsSync(join(f.root, "hook-ran")));
	assert.equal(existsSync(join(f.root, "dist", "out.js")), false);
	assert.match(execFileSync("git", ["log", "--oneline"], { cwd: f.root, encoding: "utf8" }), /one/);
});

test("sandbox development: a server keeps running between turns", { skip: !limited, timeout: 60000 }, async (t) => {
	const f = fixture(t);
	const serve =
		"require('http').createServer((q,r)=>r.end('alive')).listen(0,'127.0.0.1',function(){require('fs').writeFileSync('port',''+this.address().port)})";
	const { results } = await session(t, f, [
		[
			write("server.js", serve),
			{ id: "start", tool: "bg_task", args: { action: "spawn", command: "node server.js", notifyOnExit: false } },
			bash("wait", "for i in $(seq 100); do test -e port && break; sleep 0.1; done; cat port"),
		],
		[
			bash(
				"use it",
				"node -e \"fetch('http://127.0.0.1:'+require('fs').readFileSync('port')).then(r=>r.text()).then(console.log)\"",
			),
		],
	]);
	assert.match(results.get("use it"), /alive/);
});

test("sandbox development: an allowed folder works for tools, commands and builds together", {
	skip: !limited,
	timeout: 60000,
}, async (t) => {
	const f = fixture(t);
	savedAccess(f.paths.stateDir, f.root).save({ folders: [newGrant(f.sibling, "write")] });
	await session(t, f, [
		[
			write(join(f.sibling, "lib", "index.js"), "module.exports = 'sibling';\n"),
			bash("use the sibling", "node -p \"require('../library/lib')\"", /sibling/),
			bash(
				"work in the sibling",
				"cd ../library && git init -q && git add . && git commit -qm lib && git log --oneline",
				/lib/,
			),
		],
	]);
	assert.ok(existsSync(join(f.sibling, ".git")));
});

test("sandbox development: no tool is taken away", { timeout: 60000 }, async (t) => {
	const f = fixture(t);
	const turn = [[{ id: "read", tool: "read", args: { path: "AGENTS.md" } }]];
	const off = await session(t, f, turn, { env: {} });
	const on = await session(t, f, turn);
	assert.deepEqual(
		on.tools.filter((name) => name !== "request_access"),
		off.tools,
	);
	for (const name of ["bash", "bg_task"]) assert.ok(on.tools.includes(name), name);
});

test("sandbox development: places outside the project stay out of reach", {
	skip: !limited,
	timeout: 60000,
}, async (t) => {
	const f = fixture(t);
	const outside = join(f.home, "elsewhere");
	symlinkSync(outside, join(f.root, "link"));
	const state = join(f.paths.stateDir, "sandbox");
	mkdirSync(state, { recursive: true, mode: 0o700 });
	const attempts = [
		write(join(outside, "tool")),
		write("link/through-a-link"),
		write(join(state, "projects", "x.json")),
		bash("direct", "echo x > ../elsewhere/direct"),
		bash("through a link", "echo x > link/shell"),
		bash("by renaming", "mv ../elsewhere ../moved"),
		...(process.platform === "linux"
			? [
					bash("through /proc", "echo x > /proc/self/root$(realpath ../elsewhere)/proc"),
					bash(
						"by mounting",
						`mount -o remount,rw / ; unshare -rm sh -c 'mount -o remount,bind,rw / && touch ${outside}/mount'`,
					),
				]
			: []),
		bash("own permissions", `echo x > '${join(state, "forged")}'`),
		bash("a key", "cat ~/.ssh/id_work; cp ~/.ssh/id_work key"),
	];
	const { results } = await session(t, f, [attempts], { refused: true });
	for (const { id, tool } of attempts)
		assert.match(
			results.get(id),
			tool === "write" ? /Sandbox: you may not/ : /Sandbox: this may be a local file restriction/,
			id,
		);
	assert.doesNotMatch(results.get("a key"), /PRIVATE/);
	assert.deepEqual(execFileSync("ls", ["-A", outside], { encoding: "utf8" }), "");
	assert.ok(lstatSync(outside).isDirectory());
	for (const path of [join(state, "forged"), join(state, "projects", "x.json")])
		assert.equal(existsSync(path), false, path);
	const key = join(f.root, "key");
	assert.ok(!existsSync(key) || readFileSync(key, "utf8") === "");
});
