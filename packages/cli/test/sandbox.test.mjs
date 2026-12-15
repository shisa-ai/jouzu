import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveJouzuPaths } from "../dist/paths.js";
import { openInspection } from "../dist/sandbox/inspect.js";
import { sandboxSession } from "../dist/sandbox/pi.js";
import { sandboxRpc } from "../dist/sandbox/rpc.js";

function fixture(t) {
	const base = mkdtempSync(join(tmpdir(), "jz-inspect-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const root = join(base, "project");
	mkdirSync(root);
	const paths = resolveJouzuPaths({ homeOverride: join(base, "state") });
	writeFileSync(join(root, "note"), "ordinary text");
	writeFileSync(join(base, "outside"), "outside");
	return { base, root, paths };
}
const linux = { skip: process.platform !== "linux" };
test("inspect pins the root and denies links, traversal, protected state and oversized reads", linux, async (t) => {
	const { root, base, paths } = fixture(t);
	const view = await openInspection(root, paths);
	t.after(() => view.close());
	await assert.rejects(openInspection("/", paths), /SANDBOX/);
	mkdirSync(join(root, ".git"));
	writeFileSync(join(root, ".git/config"), "private");
	writeFileSync(join(root, ".env"), "private");
	symlinkSync(base, join(root, "dir"));
	symlinkSync("../outside", join(root, "link"));
	linkSync(join(base, "outside"), join(root, "alias"));
	writeFileSync(join(root, "large"), Buffer.alloc(5 * 1024 * 1024));
	for (const name of [
		"../outside",
		join(base, "outside"),
		".git/config",
		".env",
		"dir/outside",
		"link",
		"alias",
		"large",
		".",
	])
		await assert.rejects(view.read(name), /SANDBOX/);
	assert.deepEqual((await view.list(".")).sort(), ["large", "note"]);
	renameSync(root, join(base, "old"));
	symlinkSync(base, root);
	assert.equal(await view.read("note"), "ordinary text");
	await assert.rejects(view.read("outside"));
});
test("inspection excludes separate Git directories, including their descendants as roots", linux, async (t) => {
	const { root, paths } = fixture(t);
	const metadata = join(root, "admin");
	const init = spawnSync("git", ["init", "--bare", metadata]);
	assert.equal(init.status, 0, init.stderr?.toString());
	const view = await openInspection(root, paths);
	t.after(() => view.close());
	await assert.rejects(view.read("admin/config"), /SANDBOX_PATH_DENIED/);
	assert.deepEqual(await view.list("."), ["note"]);
	for (const path of [metadata, join(metadata, "objects")])
		await assert.rejects(openInspection(path, paths), /SANDBOX_PATH_DENIED/);
});
test("Pi SDK exposes only the inspection definitions, even with project resources", linux, async (t) => {
	const { root, paths } = fixture(t);
	mkdirSync(join(root, ".pi/extensions"), { recursive: true });
	writeFileSync(join(root, ".pi/extensions/test.ts"), 'throw Error("untrusted")');
	writeFileSync(join(root, "AGENTS.md"), "untrusted sentinel");
	const view = await openInspection(root, paths);
	t.after(() => view.close());
	const session = await sandboxSession(view, paths);
	t.after(() => session.dispose());
	assert.deepEqual(session.getActiveToolNames().sort(), ["inspect_list", "inspect_read"]);
	assert.doesNotMatch(session.systemPrompt, /untrusted sentinel/);
	const read = session.agent.state.tools.find((tool) => tool.name === "inspect_read");
	assert.equal((await read.execute("test", { path: "note" })).content[0].text, "ordinary text");
	await assert.rejects(read.execute("test", { path: "../outside" }), /SANDBOX/);
});
test("sandbox RPC abort waits for cancellation and rejects malformed or oversized input", async () => {
	const output = new PassThrough();
	let text = "";
	output.on("data", (chunk) => {
		text += chunk;
	});
	const subscribe = () => () => {};
	let end;
	let stopped = false;
	const session = {
		subscribe,
		agent: { subscribe },
		prompt: async (message, options) => {
			assert.equal(message, "one\u2028two");
			assert.equal(options.expandPromptTemplates, false);
			options.preflightResult("started");
			await new Promise((resolve) => {
				end = resolve;
			});
			stopped = true;
		},
		abort: async () => {
			end();
		},
	};
	const input = new PassThrough();
	input.end('bad json\n{"type":"prompt","message":"one\u2028two"}\n{"type":"abort"}\n');
	await sandboxRpc(session, input, output);
	assert.equal(stopped, true);
	assert.deepEqual(
		text
			.trim()
			.split("\n")
			.map((line) => {
				const r = JSON.parse(line);
				return [r.command, r.success];
			}),
		[
			["unknown", false],
			["prompt", true],
			["abort", true],
		],
	);
	const large = new PassThrough();
	large.end(Buffer.alloc(1024 * 1024 + 1, 32));
	await assert.rejects(sandboxRpc(session, large, output), /SANDBOX_RPC_FRAME_LIMIT/);
});

test("sandbox launch never falls through to the ordinary CLI", (t) => {
	const { root, paths, base } = fixture(t);
	const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
	const run = (profile, ...args) =>
		spawnSync(process.execPath, [cli, ...args], {
			cwd: root,
			env: { ...process.env, JOUZU_HOME: paths.configDir, JOUZU_SANDBOX: profile },
			timeout: 10000,
			encoding: "utf8",
		});
	for (const args of [
		["typo", "--version"],
		["inspect", "--mode", "rpc"],
		["inspect", "--model", "fixture/fixture", "--interactive"],
		["inspect", "-p", "hello", "--extension", "foo"],
		["inspect", "acp"],
	]) {
		const result = run(...args);
		assert.equal(result.status, 1, result.stderr);
		assert.match(result.stderr, /SANDBOX/);
		assert.equal(result.stdout, "");
	}
	if (process.platform === "linux") {
		const result = run("inspect", "--sandbox-status");
		assert.equal(result.status, 0, result.stderr);
		assert.equal(JSON.parse(result.stdout).root, root);
		const status = spawnSync(process.execPath, [cli, "--sandbox-status"], {
			cwd: root,
			env: { ...process.env, JOUZU_HOME: paths.configDir, JOUZU_SANDBOX: "inspect", JOUZU_SANDBOX_REVIEWER: "read" },
			encoding: "utf8",
			timeout: 10000,
		});
		assert.equal(status.status, 0, status.stderr);
		assert.equal(JSON.parse(status.stdout).reviewer, "read");
		const refused = run("inspect", "--sandbox-grant-read", "project", join(base, "outside"));
		assert.match(refused.stderr, /SANDBOX_PATH_DENIED/); // The parent contains the Jouzu state directory.
		mkdirSync(join(base, "shared"));
		writeFileSync(join(base, "shared", "notes"), "fixture");
		const grant = run("inspect", "--sandbox-grant-read", "project", join(base, "shared", "notes"));
		assert.equal(grant.status, 0, grant.stderr);
		const entry = JSON.parse(grant.stdout);
		assert.equal(entry.scope, "project");
		assert.deepEqual(JSON.parse(run("inspect", "--sandbox-status").stdout).grants, [entry]);
		assert.equal(run("inspect", "--sandbox-revoke", entry.id).status, 0);
		assert.deepEqual(JSON.parse(run("inspect", "--sandbox-status").stdout).grants, []);
	}
});
