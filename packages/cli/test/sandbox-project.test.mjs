import assert from "node:assert/strict";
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
import { resolveJouzuPaths } from "../dist/paths.js";
import { permissions } from "../dist/sandbox/permissions.js";
import { sandboxSession } from "../dist/sandbox/pi.js";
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
	await assert.rejects(read(file), /SANDBOX_PATH_DENIED/);
	await assert.rejects(write(file, "silent"), /SANDBOX_PATH_DENIED/);
	const requests = [];
	let answer = "once";
	access.setApproval(async (request) => {
		requests.push(request);
		return answer;
	});
	assert.equal(await read(file), "first");
	answer = undefined;
	await assert.rejects(read(file), /SANDBOX_PATH_DENIED/);
	answer = "session";
	assert.equal(await read(file), "first");
	answer = undefined;
	assert.equal(await read(file), "first");
	await assert.rejects(write(file, "silent"), /SANDBOX_PATH_DENIED/);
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
	await assert.rejects(read(file), /SANDBOX_PATH_DENIED/);
	await assert.rejects(call("inspect_list", { path: other }), /SANDBOX_PATH_DENIED/);
	const count = requests.length;
	for (const path of ["../app-other/notes", join(other, ".env"), join(root, ".git", "config"), join(root, "AGENTS.md")])
		await assert.rejects(write(path, "no"), /SANDBOX_PATH_DENIED/);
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
	await assert.rejects(call("inspect_read", { path: file }, controller.signal), /SANDBOX_PATH_DENIED/);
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
	await assert.rejects(next.read(file), /SANDBOX_PATH_DENIED/);
	next.revoke(next.rules()[0].id);
	assert.deepEqual(access.rules(), []);
	const dir = join(paths.stateDir, "sandbox", "audit");
	const receipts = readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
	assert.ok(receipts.some((r) => r.tool === "approve_read" && r.outcome === "denied"));
	assert.doesNotMatch(JSON.stringify(receipts), /updated secret|another version|app-other/);
});

test("project: approval cannot authorize changed targets, links or parallel requests", {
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
	access.setApproval(async () => {
		await assert.rejects(read(fresh), /SANDBOX_PATH_DENIED/);
		return "once";
	});
	assert.equal(await read(file), "raced");
	access.setApproval(async () => {
		renameSync(other, `${other}-old`);
		mkdirSync(other);
		writeFileSync(file, "replacement");
		return "once";
	});
	await assert.rejects(read(file), /SANDBOX_PATH_DENIED/);
});
