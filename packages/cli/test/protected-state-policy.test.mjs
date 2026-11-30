import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { resolveToCwd } from "@earendil-works/pi-coding-agent";
import { createProtectedStateExtension } from "../dist/protected-state-policy.js";

const noFileLinks = process.platform === "win32" ? "symlink fixture requires privileges" : false;

async function fixture(t) {
	const root = await realpath(await mkdtemp(join(tmpdir(), "jouzu-protected-")));
	t.after(() => rm(root, { recursive: true, force: true }));
	const state = join(root, "home", "state");
	const cache = join(root, "home", "cache");
	const workspace = join(root, "work", "space");
	for (const path of [join(cache, "textguard"), join(state, "flow"), workspace]) await mkdir(path, { recursive: true });
	let handler;
	createProtectedStateExtension({ stateDir: state, cacheDir: cache, resolvePath: resolveToCwd }).factory({
		on(name, fn) {
			if (name === "tool_call") handler = fn;
		},
	});
	const call = (path, { tool = "write", cwd = workspace } = {}) =>
		handler({ type: "tool_call", toolCallId: "t", toolName: tool, input: { path, content: "{}" } }, { cwd });
	const refused = (path, options) => {
		const result = call(path, options);
		assert.equal(result?.block, true, path);
		assert.match(result.reason, /TextGuard or flow-control records/);
	};
	const allowed = (path, options) => assert.equal(call(path, options), undefined, path);
	return { state, cache, workspace, approvals: join(cache, "textguard", "approvals.json"), refused, allowed };
}

test("file tools cannot change TextGuard or flow-control records, by any spelling of the path", async (t) => {
	const f = await fixture(t);
	for (const path of [
		f.approvals,
		join(f.cache, "textguard"),
		join(f.cache, "textguard", "scans.json"),
		join(f.state, "flow"),
		join(f.state, "flow", "branch", "sessions", "flow", "journal.jsonl"),
		join(f.state, "subagents", "parent", "run", "flow", "branch", "schema.json"),
		join(f.state, "subagents", "parent", "run", "textguard-scans.json"),
		`@${f.approvals}`,
		"../../home/cache/textguard/approvals.json",
		pathToFileURL(f.approvals).href,
	]) {
		f.refused(path);
		f.refused(path, { tool: "edit" });
	}
	f.refused("approvals.json", { cwd: join(f.cache, "textguard") });
});

test("records stay protected before their folders exist", async (t) => {
	const f = await fixture(t);
	await rm(join(f.cache, ".."), { recursive: true });
	f.refused(f.approvals);
	f.refused(join(f.state, "flow", "journal.jsonl"));
	f.allowed(join(f.state, "model-picker.json"));
});

test("links into the records are followed", { skip: noFileLinks }, async (t) => {
	const f = await fixture(t);
	const link = (target, name) => symlink(target, join(f.workspace, name));
	await writeFile(f.approvals, "{}");
	await link(join(f.cache, "textguard"), "folder");
	await link(f.approvals, "file.json");
	await link(f.cache, "cache");
	// Links whose target does not exist yet: writing through them creates the target.
	await link(join(f.cache, "textguard", "new.json"), "dangling.json");
	await link("dangling.json", "chain.json");
	await link(join(f.cache, "textguard", "not-yet"), "dangling-folder");
	// The link names a sibling of the folder that `folder` leads to, not of `folder` itself.
	await link("folder/../textguard/new.json", "above.json");
	for (const path of [
		"folder/approvals.json",
		"folder/new-folder/file.json",
		"file.json",
		"cache/textguard/scans.json",
		"dangling.json",
		"chain.json",
		"dangling-folder/file.json",
		"above.json",
	])
		f.refused(path);
});

test("every other write stays allowed, in and out of the state and cache folders", async (t) => {
	const f = await fixture(t);
	for (const path of [
		"notes.md",
		"new-folder/deep/notes.md",
		join(f.cache, "textguard-notes.md"),
		join(f.cache, "session-list", "x.json"),
		join(f.state, "model-picker.json"),
		join(f.state, "flow-notes.md"),
		join(f.state, "workspaces", "flow", "notes.md"),
		join(f.state, "subagents", "parent", "run", ".multiloop", "notes.md"),
		join(f.state, "..", "textguard", "notes.md"),
		"file://remote-host/not-a-local-path",
		"",
	])
		f.allowed(path);
	f.allowed("notes.md", { cwd: join(f.state, "workspaces", "chat") });
	f.allowed(f.approvals, { tool: "read" });
	f.allowed(undefined);
});

test("links that lead nowhere protected stay writable", { skip: noFileLinks }, async (t) => {
	const f = await fixture(t);
	await mkdir(join(f.workspace, "releases", "next"), { recursive: true });
	await writeFile(join(f.workspace, "plain.txt"), "");
	for (const [target, name] of [
		["releases/next.txt", "current.txt"],
		["releases/next", "folder"],
		["folder/../later.txt", "above.txt"],
		["missing/later.txt", "broken.txt"],
		["loop.txt", "loop.txt"],
	])
		await symlink(target, join(f.workspace, name));
	// The last three cannot be written; the tool reports its own error.
	for (const path of ["current.txt", "folder/x.txt", "above.txt", "broken.txt", "loop.txt", "plain.txt/x"])
		f.allowed(path);
});

test("on macOS and Windows, letter case does not name a different record", {
	skip: process.platform === "linux" ? "paths are case-sensitive" : false,
}, async (t) => {
	const f = await fixture(t);
	f.refused(join(f.cache, "TextGuard", "Approvals.json"));
	f.refused(join(f.state, "FLOW", "journal.jsonl"));
});

test("on Windows, a shell-style drive path into the records is refused", {
	skip: process.platform !== "win32",
}, async (t) => {
	const f = await fixture(t);
	const [drive, rest] = [f.approvals[0].toLowerCase(), f.approvals.slice(3).replaceAll("\\", "/")];
	for (const path of [`/${drive}/${rest}`, `/mnt/${drive}/${rest}`, `/cygdrive/${drive}/${rest}`]) f.refused(path);
});
