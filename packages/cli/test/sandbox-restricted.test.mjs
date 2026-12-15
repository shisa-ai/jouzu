import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
test("restricted workspace refuses an unavailable backend", { skip: probe.status === 0 }, async (t) => {
	if (process.platform === "linux") await assert.rejects(setup(t), /SANDBOX_BACKEND_UNAVAILABLE/);
});
test("restricted tools isolate commands, descendants, secrets, and host edits", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { view, paths, root, base } = await setup(t);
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
