import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	linkSync,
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
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveJouzuPaths } from "../dist/paths.js";
import { permissions } from "../dist/sandbox/permissions.js";
import { sandboxSession } from "../dist/sandbox/pi.js";
import { changePreview } from "../dist/sandbox/preview.js";
import { openProject } from "../dist/sandbox/project.js";

const supported = ["linux", "win32", "darwin"].includes(process.platform);
async function fixture(t) {
	const base = realpathSync(mkdtempSync(join(process.platform === "win32" ? homedir() : tmpdir(), "jouzu-project-")));
	const root = join(base, "app"),
		other = join(base, "app-other");
	mkdirSync(root);
	mkdirSync(other);
	const paths = resolveJouzuPaths({ homeOverride: join(base, "state") });
	const file = join(other, "notes");
	writeFileSync(file, "first");
	const view = await openProject(root, paths);
	const access = permissions(view, paths, Date.now, "off");
	const session = await sandboxSession(view, paths, undefined, access);
	t.after(async () => {
		await session.dispose();
		await view.close();
		rmSync(base, { recursive: true, force: true });
	});
	const call = async (name, input, signal) =>
		(await session.agent.state.tools.find((tool) => tool.name === name).execute("id", input, signal)).content[0].text;
	return {
		root,
		other,
		paths,
		file,
		access,
		view,
		session,
		call,
		read: (path) => call("inspect_read", { path }),
		write: (path, content) => call("workspace_write", { path, content }),
		edit: (path, oldText, newText) => call("workspace_edit", { path, edits: [{ oldText, newText }] }),
	};
}

test("project: SDK tools mediate external reads, listings, edits, replacements and creates", {
	skip: !supported,
}, async (t) => {
	const { root, other, file, access, read, write, edit, call } = await fixture(t);
	await write("note", "local");
	await edit("note", "local", "changed");
	assert.equal(await read("note"), "changed");
	await assert.rejects(read(file), /SANDBOX_APPROVAL_REQUIRED/);
	await assert.rejects(write(file, "silent"), /SANDBOX_APPROVAL_REQUIRED/);
	const requests = [];
	let answer = "once";
	access.setApproval(async (request) => {
		requests.push(request);
		return answer;
	});
	assert.equal(await read(file), "first");
	answer = undefined;
	await assert.rejects(read(file), /SANDBOX_APPROVAL_DECLINED/);
	answer = "session";
	assert.equal(await read(file), "first");
	answer = undefined;
	assert.equal(await read(file), "first");
	await assert.rejects(write(file, "silent"), /SANDBOX_APPROVAL_DECLINED/);
	assert.equal(readFileSync(file, "utf8"), "first");
	answer = "once";
	await edit(file, "first", "second");
	assert.equal(requests.at(-1).after, "second");
	assert.equal(requests.at(-1).before, "first");
	assert.equal(readFileSync(file, "utf8"), "second");
	assert.deepEqual(JSON.parse(await call("inspect_list", { path: other })), ["notes"]);
	const fresh = join(other, "new");
	await write(fresh, "new");
	assert.equal(readFileSync(fresh, "utf8"), "new");
	answer = undefined;
	await assert.rejects(read(file), /SANDBOX_APPROVAL_DECLINED/);
	await assert.rejects(call("inspect_list", { path: other }), /SANDBOX_APPROVAL_DECLINED/);
	const count = requests.length;
	await assert.rejects(write("../app-other/notes", "no"), /SANDBOX_INVALID_PATH/);
	for (const path of [
		join(other, ".env"),
		join(root, ".git", "config"),
		join(root, "AGENTS.md"),
		join(other, ".gemini", "oauth_creds.json"),
		join(other, ".gradle", "gradle.properties"),
		join(other, ".terraform.d", "credentials.tfrc.json"),
	])
		await assert.rejects(write(path, "no"), /SANDBOX_PROTECTED_PATH/);
	await assert.rejects(call("inspect_list", { path: homedir() }), /SANDBOX_INELIGIBLE_DIRECTORY/);
	assert.equal(requests.length, count);
	assert.equal(existsSync(join(root, "AGENTS.md")), false);
});

test("project: cancellation, stale reads, private receipts and revocation", { skip: !supported }, async (t) => {
	const { file, paths, access, call, read, view } = await fixture(t);
	const controller = new AbortController();
	access.setApproval(async () => {
		controller.abort();
		return "global";
	});
	await assert.rejects(call("inspect_read", { path: file }, controller.signal), /SANDBOX_CANCELLED/);
	assert.deepEqual(access.rules(), []);
	access.setApproval(async () => {
		writeFileSync(file, "updated secret");
		return "project";
	});
	await assert.rejects(read(file), /SANDBOX_PATH_DENIED/);
	access.setApproval(async () => "project");
	assert.equal(await read(file), "updated secret");
	const next = permissions(view, paths, Date.now, "off");
	assert.equal(await next.read(file), "updated secret");
	writeFileSync(file, "another version");
	await assert.rejects(next.read(file), /SANDBOX_APPROVAL_REQUIRED/);
	next.revoke(next.rules()[0].id);
	assert.deepEqual(access.rules(), []);
	const dir = join(paths.stateDir, "sandbox", "audit");
	const receipts = readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
	assert.ok(receipts.some((r) => r.tool === "approve_read" && r.outcome === "cancelled"));
	assert.doesNotMatch(JSON.stringify(receipts), /updated secret|another version|app-other/);
});

test("project: disabled options fail closed and do not affect ordinary launches", { skip: !supported }, async (t) => {
	const { root, paths } = await fixture(t);
	const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
	for (const setting of ["NETWORK", "SHARED", "MCP", "GIT", "READ_ROOTS"]) {
		const result = spawnSync(process.execPath, [cli, "--sandbox-status"], {
			cwd: root,
			env: {
				...process.env,
				JOUZU_HOME: paths.configDir,
				JOUZU_SANDBOX: "project",
				[`JOUZU_SANDBOX_${setting}`]: "invalid",
			},
			encoding: "utf8",
			timeout: 10000,
		});
		assert.equal(result.status, 1);
		assert.match(result.stderr, /SANDBOX_UNSUPPORTED_SETTING/);
	}
	const ordinary = spawnSync(process.execPath, [cli, "--version"], {
		cwd: root,
		env: { ...process.env, JOUZU_HOME: paths.configDir, JOUZU_SANDBOX: "off", JOUZU_SANDBOX_NETWORK: "invalid" },
		encoding: "utf8",
		timeout: 10000,
	});
	assert.equal(ordinary.status, 0, ordinary.stderr);
});

test("project: queued requests reuse fresh grants and skip cancelled waiters", { skip: !supported }, async (t) => {
	const { access, read, call, file, other } = await fixture(t);
	const second = join(other, "second");
	writeFileSync(second, "second");
	const entered = Promise.withResolvers(),
		release = Promise.withResolvers();
	const asked = [];
	access.setApproval(async (req) => {
		asked.push(req.path);
		entered.resolve();
		await release.promise;
		return "session";
	});
	const first = read(file);
	await entered.promise;
	const stop = new AbortController();
	const waiting = call("inspect_read", { path: second }, stop.signal);
	const rest = Promise.all([read(second), read(file)]);
	stop.abort();
	await assert.rejects(waiting, /SANDBOX_CANCELLED/);
	assert.deepEqual(asked, [file]);
	release.resolve();
	assert.equal(await first, "first");
	assert.deepEqual(await rest, ["second", "first"]);
	assert.deepEqual(asked, [file, second]);
});

test("project: replacements stay local, edits link decisions to grants, and previews omit unchanged text", {
	skip: !supported,
}, async (t) => {
	const { session, paths, access, file, edit, write } = await fixture(t);
	assert.match(
		session.agent.state.tools.find((tool) => tool.name === "workspace_edit").description,
		/canonical absolute path/,
	);
	const asked = [];
	access.setApproval(async (req) => {
		asked.push(req.action);
		return "once";
	});
	await write(file, "second");
	assert.deepEqual(asked, ["write"]);
	assert.deepEqual(access.rules(), []);
	const large = "same\n".repeat(5000);
	writeFileSync(file, `${large}old\n`);
	await assert.rejects(edit(file, "old", "x".repeat(65537)), /SANDBOX_PREVIEW_TOO_LARGE/);
	assert.deepEqual(asked, ["write"]);
	await edit(file, "old", "new");
	assert.deepEqual(asked, ["write", "read", "edit"]);
	assert.deepEqual(changePreview(`${large}old\n`, `${large}new\n`).slice(-2), ["- old", "+ new"]);
	await assert.rejects(write(file, "x".repeat(65537)), /SANDBOX_PREVIEW_TOO_LARGE/);
	assert.equal(asked.length, 3);
	const dir = join(paths.stateDir, "sandbox", "audit");
	const receipts = readdirSync(dir).map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")));
	const grant = receipts.find((r) => r.tool === "grant_read");
	assert.ok(grant.grantId && grant.operationId);
	const grouped = receipts.filter((r) => r.operationId === grant.operationId);
	assert.deepEqual(grouped.map((r) => r.tool).sort(), ["approve_edit", "approve_read", "grant_read", "workspace_edit"]);
	for (const r of grouped) {
		assert.equal(r.interactive, true);
		if (r.tool !== "approve_read") assert.equal(r.grantId, grant.grantId);
		if (r.tool.startsWith("approve_")) assert.equal(r.source, "interactive");
	}
	assert.doesNotMatch(JSON.stringify(receipts), /app-other|same|second/);
});

test("project: editor initialization advertises sandbox restrictions", { skip: !supported }, async (t) => {
	const { root, paths } = await fixture(t);
	const result = spawnSync(
		process.execPath,
		[fileURLToPath(new URL("../dist/cli.js", import.meta.url)), "--model", "fixture/fixture", "acp"],
		{
			cwd: root,
			env: { ...process.env, JOUZU_HOME: paths.configDir, JOUZU_SANDBOX: "project" },
			input: `${JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: { protocolVersion: 1, clientCapabilities: {} },
			})}\n`,
			encoding: "utf8",
			timeout: 15000,
		},
	);
	assert.equal(result.status, 0, result.stderr);
	const reply = JSON.parse(result.stdout);
	assert.equal(reply.result.agentCapabilities.loadSession, false);
	assert.equal(reply.result.agentCapabilities.promptCapabilities.image, false);
});

test("project: approval cannot authorize changed targets or links", {
	skip: !supported,
}, async (t) => {
	const { root, other, file, access, read, write } = await fixture(t);
	linkSync(file, join(root, "alias"));
	await assert.rejects(write("alias", "no"), /SANDBOX_PATH_DENIED/);
	rmSync(join(root, "alias"));
	symlinkSync(other, join(root, "link"), process.platform === "win32" ? "junction" : "dir");
	await assert.rejects(write("link/notes", "no"), /SANDBOX_PATH_DENIED/);
	access.setApproval(async (request) => {
		if (request.action === "write") writeFileSync(file, "raced");
		return "once";
	});
	await assert.rejects(write(file, "wrong"), /SANDBOX_PATH_DENIED/);
	assert.equal(readFileSync(file, "utf8"), "raced");
	access.setApproval(async (request) => {
		if (request.action === "write") {
			renameSync(file, `${file}-original`);
			writeFileSync(file, "raced");
		}
		return "once";
	});
	await assert.rejects(write(file, "wrong"), /SANDBOX_PATH_DENIED/);
	assert.equal(readFileSync(file, "utf8"), "raced");
	const fresh = join(other, "new");
	access.setApproval(async () => {
		writeFileSync(fresh, "appeared");
		return "once";
	});
	await assert.rejects(write(fresh, "wrong"), /SANDBOX_PATH_DENIED/);
	assert.equal(readFileSync(fresh, "utf8"), "appeared");
	access.setApproval(async () => "once");
	assert.equal(await read(file), "raced");
	access.setApproval(async () => {
		renameSync(other, `${other}-old`);
		mkdirSync(other);
		writeFileSync(file, "replacement");
		return "once";
	});
	await assert.rejects(read(file), /SANDBOX_PATH_DENIED/);
});
