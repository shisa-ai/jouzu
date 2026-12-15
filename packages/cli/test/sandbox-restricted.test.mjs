import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { resolveJouzuPaths } from "../dist/paths.js";
import { sandboxSession } from "../dist/sandbox/pi.js";
import { openRestricted } from "../dist/sandbox/restricted.js";

const linux = process.platform === "linux";
async function setup(t) {
	const base = mkdtempSync("/tmp/jz-restricted-");
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const root = join(base, "project");
	mkdirSync(root);
	const paths = resolveJouzuPaths({ homeOverride: join(base, "state") });
	writeFileSync(join(base, "outside"), "sentinel");
	mkdirSync(join(root, ".git"));
	writeFileSync(join(root, ".env"), "private");
	symlinkSync(base, join(root, "link"));
	linkSync(join(base, "outside"), join(root, "alias"));
	const view = await openRestricted(root, paths);
	t.after(() => view.close());
	return { view, paths, root, base };
}
const probe = spawnSync("/usr/bin/bwrap", [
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
]);
test("restricted workspace refuses an unavailable backend", { skip: !linux }, async (t) => {
	const calls = [];
	const blocked = t.mock.method(childProcess, "spawn", (executable) => {
		calls.push(executable);
		throw new Error("unavailable");
	});
	syncBuiltinESMExports();
	try {
		await assert.rejects(setup(t), /SANDBOX_BACKEND_UNAVAILABLE/);
		assert.deepEqual(calls, ["/usr/bin/bwrap"]);
	} finally {
		blocked.mock.restore();
		syncBuiltinESMExports();
	}
});
test("optional public proxy rejects loopback through the real sandbox bridge", {
	skip:
		!linux || probe.status !== 0 || !existsSync("/usr/bin/socat") || !existsSync("/etc/ssl/certs/ca-certificates.crt"),
}, async (t) => {
	const initial = process.env.JOUZU_SANDBOX_NETWORK;
	try {
		process.env.JOUZU_SANDBOX_NETWORK = "public-443";
		const { view } = await setup(t);
		const result = await view.shell(
			`exec 5<>/dev/tcp/127.0.0.1/8181; printf 'CONNECT 127.0.0.1:443 HTTP/1.1\\r\\nHost: fixture\\r\\n\\r\\n' >&5; head -1 <&5`,
		);
		assert.match(result, /403 Forbidden/);
	} finally {
		if (initial === undefined) delete process.env.JOUZU_SANDBOX_NETWORK;
		else process.env.JOUZU_SANDBOX_NETWORK = initial;
	}
});
test("closing a restricted session cancels running shells and drains staging before returning", {
	skip: !linux || probe.status !== 0,
	timeout: 10000,
}, async (t) => {
	const { view } = await setup(t);
	const spawn = childProcess.spawn;
	let ready;
	const started = new Promise((resolve) => {
		ready = resolve;
	});
	const directories = [];
	const stub = t.mock.method(childProcess, "spawn", (exe, args, options) => {
		const child = spawn(exe, args, options);
		directories.push(join(args[args.indexOf("/src") - 1], ".."));
		child.stdout.once("data", () => ready());
		return child;
	});
	syncBuiltinESMExports();
	try {
		const running = assert.rejects(view.shell("sleep 30 & echo ready; wait"), /SANDBOX_CANCELLED/);
		await started;
		const copying = assert.rejects(view.shell("sleep 30"), /SANDBOX_CANCELLED/);
		await Promise.all([view.close(), view.close()]);
		assert.equal(directories.length, 1);
		assert.equal(existsSync(directories[0]), false);
		await Promise.all([running, copying]);
		await assert.rejects(view.shell("true"), /SANDBOX_CLOSED/);
		await assert.rejects(view.write("after", "no"), /SANDBOX/);
	} finally {
		stub.mock.restore();
		syncBuiltinESMExports();
	}
});

test("Git review uses literal files and ignores repository configuration", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { root, paths, view } = await setup(t);
	assert.equal(view.gitDiff, undefined);
	const git = (...args) => {
		const result = spawnSync("/usr/bin/git", args, {
			cwd: root,
			env: { PATH: "/usr/bin", HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
		});
		assert.equal(result.status, 0, String(result.stderr));
	};
	git("init");
	const name = ":(glob)*";
	writeFileSync(join(root, name), "before\n");
	writeFileSync(join(root, "other"), "private\n");
	mkdirSync(join(root, "folder"));
	writeFileSync(join(root, "folder", ".env"), "private");
	git("--literal-pathspecs", "add", "--", name, "other", "folder/.env");
	rmSync(join(root, "folder"), { recursive: true });
	writeFileSync(join(root, "folder"), "replacement");
	git("config", "diff.external", "false");
	git("config", "core.fsmonitor", "false");
	const prior = process.env.JOUZU_SANDBOX_GIT;
	let review;
	try {
		process.env.JOUZU_SANDBOX_GIT = "diff";
		review = await openRestricted(root, paths);
	} finally {
		if (prior === undefined) delete process.env.JOUZU_SANDBOX_GIT;
		else process.env.JOUZU_SANDBOX_GIT = prior;
	}
	t.after(() => review.close());
	const session = await sandboxSession(review, paths);
	t.after(() => session.dispose());
	const tool = session.agent.state.tools.find((tool) => tool.name === "workspace_diff");
	const diff = async (path) => (await tool.execute("id", { path })).content[0].text;
	const index = readFileSync(join(root, ".git/index"));
	await review.write(name, "after\n");
	await review.write("other", "other change\n");
	const output = await diff(name);
	assert.match(output, /-before\n\+after/);
	assert.doesNotMatch(output, /private|other change/);
	assert.deepEqual(readFileSync(join(root, ".git/index")), index);
	for (const path of ["folder", ".env", ".git/config", "../outside", "link/outside", "alias", "."])
		await assert.rejects(diff(path), /SANDBOX/);
	assert.equal(await review.shell("test ! -e .git && test ! -e /repo"), "");
});
test("restricted tools isolate commands, descendants, secrets, and host edits", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { view, paths, root, base } = await setup(t);
	const admin = join(root, "admin");
	mkdirSync(admin);
	writeFileSync(join(admin, "HEAD"), "ref: refs/heads/main");
	writeFileSync(join(admin, "commondir"), "../common");
	await assert.rejects(view.write("admin/HEAD", "replaced"), /SANDBOX_PATH_DENIED/);
	assert.equal(await view.shell("test ! -e admin && echo filtered"), "filtered\n");
	mkdirSync(join(root, "dist"));
	writeFileSync(join(root, "dist", "fixture"), "test");
	const included = process.env.JOUZU_SANDBOX_INCLUDE;
	try {
		process.env.JOUZU_SANDBOX_INCLUDE = "dist";
		const custom = await openRestricted(root, paths);
		t.after(() => custom.close());
		assert.equal(await custom.shell("cat dist/fixture"), "test");
	} finally {
		if (included === undefined) delete process.env.JOUZU_SANDBOX_INCLUDE;
		else process.env.JOUZU_SANDBOX_INCLUDE = included;
	}
	if (view.omittedDirectories.includes("dist")) assert.equal(await view.shell("test ! -e dist"), "");
	const session = await sandboxSession(view, paths);
	t.after(() => session.dispose());
	assert.deepEqual(session.getActiveToolNames().sort(), [
		"inspect_list",
		"inspect_read",
		"workspace_shell",
		"workspace_write",
	]);
	const tool = (name) => session.agent.state.tools.find((tool) => tool.name === name);
	const write = (path, content) => tool("workspace_write").execute("id", { path, content });
	for (const name of [
		".git/config",
		".env",
		"link/outside",
		"alias",
		"../outside",
		"/etc/example",
		".pi/settings.json",
		".bashrc",
		"AGENTS.md",
	])
		await assert.rejects(write(name, "no"), /SANDBOX/);
	assert.equal(readFileSync(join(base, "outside"), "utf8"), "sentinel");
	await write("note", "first");
	await write("note", "second");
	const shell = tool("workspace_shell");
	const result = await shell.execute("id", {
		command: `set -eu; test "$(cat note)" = second; test ! -e ${base}/outside; test ! -e .env; test ! -e .git; test ! -e link; test ! -e alias; test ! -e /run; test ! -e /home; test -z "\${JOUZU_HOME:-}"; test -z "\${SSH_AUTH_SOCK:-}"; echo scratch > note; bash -c 'cat note'; test "$(ls /sys/class/net 2>/dev/null || :)" = ""; test "$(wc -l < /proc/net/route)" -le 1`,
	});
	assert.match(result.content[0].text, /scratch/);
	assert.equal(readFileSync(join(root, "note"), "utf8"), "second");
	await write("check.sh", 'test "$(cat note)" = second && echo passed');
	assert.equal(await view.shell("bash check.sh"), "passed\n");
	const cancelled = AbortSignal.abort();
	await assert.rejects(view.shell("true", cancelled), /SANDBOX_CANCELLED/);
	const abort = new AbortController();
	const job = view.shell("sleep 30 & wait", abort.signal);
	setTimeout(() => abort.abort(), 200);
	await assert.rejects(job, /SANDBOX_CANCELLED/);
	await assert.rejects(view.shell("yes"), /SANDBOX_OUTPUT_LIMIT/);
});
