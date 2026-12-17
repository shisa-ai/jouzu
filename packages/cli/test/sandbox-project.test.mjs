import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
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
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveJouzuPaths } from "../dist/paths.js";
import { permissions } from "../dist/sandbox/permissions.js";
import { sandboxSession } from "../dist/sandbox/pi.js";
import { changePreview } from "../dist/sandbox/preview.js";
import { openProject } from "../dist/sandbox/project.js";

const supported = ["linux", "win32", "darwin"].includes(process.platform);
const project = (kind, path) => ({ kind, path, scope: "project" });
const receiptsIn = (paths) => {
	const dir = join(paths.stateDir, "sandbox", "audit");
	return readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
};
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
	assert.equal(access.mode(), "auto-read");
	await access.setMode("ask");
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
	answer = project("file", file);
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
	assert.equal(await read(file), "second", "a saved file answer covers later versions");
	await assert.rejects(read(fresh), /SANDBOX_APPROVAL_DECLINED/);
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

test("project: cancelled and stale answers save nothing", { skip: !supported }, async (t) => {
	const { file, paths, access, call, read } = await fixture(t);
	const controller = new AbortController();
	access.setApproval(async () => {
		controller.abort();
		return { kind: "file", path: file, scope: "global" };
	});
	await assert.rejects(call("inspect_read", { path: file }, controller.signal), /SANDBOX_CANCELLED/);
	assert.deepEqual(access.access(), []);
	access.setApproval(async () => {
		writeFileSync(file, "updated secret");
		return project("file", file);
	});
	await assert.rejects(read(file), /SANDBOX_PATH_DENIED/);
	assert.deepEqual(access.access(), []);
	const receipts = receiptsIn(paths);
	assert.ok(receipts.some((r) => r.tool === "approve_read" && r.outcome === "cancelled"));
	assert.doesNotMatch(JSON.stringify(receipts), /updated secret|app-other/);
});

test("project: a change that went stale during the question leaves no access behind", {
	skip: !supported,
}, async (t) => {
	const { other, file, access, write, call } = await fixture(t);
	for (const answer of [project("file", file), project("folder", other), { mode: "auto" }]) {
		writeFileSync(file, "first");
		access.setApproval(async () => {
			writeFileSync(file, "someone else");
			return answer;
		});
		await assert.rejects(write(file, "mine"), /SANDBOX_PATH_DENIED/);
		assert.equal(readFileSync(file, "utf8"), "someone else");
		assert.deepEqual(access.access(), []);
		assert.equal(access.mode(), "ask");
	}
	access.setApproval(async () => {
		renameSync(other, `${other}-old`);
		mkdirSync(other);
		return project("folder", other);
	});
	await assert.rejects(call("inspect_list", { path: other }), /SANDBOX_PATH_DENIED/);
	assert.deepEqual(access.access(), []);
});

test("project: access that cannot be recorded does not take effect", { skip: !supported }, async (t) => {
	const { other, file, paths, view } = await fixture(t);
	const audit = join(paths.stateDir, "sandbox", "audit");
	// Each receipt reads the clock when it starts and again when it ends. Break the folder in between.
	let fail = -1;
	const access = permissions(
		view,
		paths,
		() => {
			if (fail-- === 0) {
				rmSync(audit, { recursive: true, force: true });
				writeFileSync(audit, "");
			}
			return Date.now();
		},
		"off",
	);
	const shown = [];
	access.onMode((mode) => shown.push(mode));
	const broken = async (run) => {
		fail = 1;
		await assert.rejects(run(), /SANDBOX_RECEIPT_FAILED/);
		fail = -1;
		rmSync(audit, { force: true });
	};
	await broken(() => access.setMode("auto"));
	assert.deepEqual([access.mode(), shown], ["ask", []]);
	await broken(() => access.setMode("auto-read"));
	assert.equal(access.mode(), "ask");
	assert.equal(permissions(view, paths, Date.now, "off").mode(), "ask", "the saved mode is put back");
	await broken(() => access.setMode("deny"));
	assert.deepEqual([access.mode(), shown], ["deny", ["deny"]], "a stricter mode stays");
	assert.equal(permissions(view, paths, Date.now, "off").mode(), "deny");

	await access.setMode("ask");
	let answered = false;
	access.setApproval(async () => {
		answered = true;
		return project("folder", other);
	});
	// The question has its own receipt: start, end, then the grant's start and end.
	fail = 3;
	await assert.rejects(access.change(file, "second"), /SANDBOX_RECEIPT_FAILED/);
	fail = -1;
	rmSync(audit, { force: true });
	assert.ok(answered);
	assert.deepEqual(access.access(), []);
	assert.equal(readFileSync(file, "utf8"), "first");
});

test("project: access for this launch is never saved", { skip: !supported }, async (t) => {
	const { other, file, access, view, paths, read, write } = await fixture(t);
	let asked = 0;
	access.setApproval(async () => {
		asked++;
		return { kind: "folder", path: other, scope: "session" };
	});
	await write(file, "second");
	await write(join(other, "new"), "new");
	assert.equal(await read(file), "second");
	assert.equal(asked, 1);
	const [grant] = access.access();
	assert.equal(grant.scope, "session");
	const next = permissions(view, paths, Date.now, "off");
	assert.deepEqual(next.access(), []);
	await assert.rejects(next.read(file), /SANDBOX_APPROVAL_REQUIRED/);
	assert.ok(receiptsIn(paths).some((r) => r.tool === "workspace_write" && r.source === "session"));
	access.revoke(grant.id);
	assert.deepEqual(access.access(), []);
	access.setApproval(undefined);
	await assert.rejects(write(file, "no"), /SANDBOX_APPROVAL_REQUIRED/);
});

test("project: saved access shows when its folder changed and what else allows the same", {
	skip: !supported,
}, async (t) => {
	const { other, file, access, read } = await fixture(t);
	access.setApproval(async () => project("file", file));
	await read(file);
	const [single] = await access.inspectAccess();
	assert.equal(single.active, true);
	mkdirSync(join(other, "sub"));
	writeFileSync(join(other, "sub", "inner"), "inner");
	access.setApproval(async () => project("folder", other));
	await read(join(other, "sub", "inner"));
	access.revoke(single.id);
	const [folder] = access.access();
	assert.equal((await access.remaining(single)).id, folder.id);
	access.revoke(folder.id);
	assert.equal(await access.remaining(single), undefined);
	await access.setMode("auto-read");
	assert.deepEqual(await access.remaining(single), { scope: "mode" });
	await access.setMode("ask");
	await read(file);
	renameSync(other, `${other}-old`);
	assert.equal((await access.inspectAccess())[0].active, false);
});

test("project: saved answers cover later sessions until they are revoked", { skip: !supported }, async (t) => {
	const { other, file, paths, access, view, read, write } = await fixture(t);
	const asked = [];
	access.setApproval(async (request) => {
		asked.push(request);
		return project("folder", other);
	});
	await write(file, "second");
	assert.deepEqual(asked[0].folders, [other], "a folder that holds Jouzu's own state is never offered");
	mkdirSync(join(other, "sub"));
	await write(join(other, "sub", "new"), "x".repeat(70000));
	assert.equal(await read(file), "second");
	assert.equal(asked.length, 1, "one folder answer covers reads, new files and large changes below it");
	await assert.rejects(write(join(other, ".env"), "no"), /SANDBOX_PROTECTED_PATH/);

	const next = permissions(view, paths, Date.now, "off");
	await next.setMode("ask");
	assert.equal(await next.read(file), "second");
	const [grant] = next.access();
	assert.deepEqual([grant.kind, grant.access, grant.path, grant.scope], ["folder", "write", other, "project"]);
	next.revoke(grant.id);
	assert.deepEqual(access.access(), []);
	await assert.rejects(next.read(file), /SANDBOX_APPROVAL_REQUIRED/);

	const receipts = receiptsIn(paths);
	const saved = receipts.find((r) => r.tool === "grant_write");
	assert.equal(saved.grantId, grant.id);
	assert.ok(receipts.some((r) => r.tool === "workspace_write" && r.scope !== "mode" && r.grantId === grant.id));
	assert.ok(receipts.some((r) => r.tool === "revoke_access"));
	assert.doesNotMatch(JSON.stringify(receipts), /app-other/);
});

test("project: a replaced folder or a sibling name does not inherit a saved answer", {
	skip: !supported,
}, async (t) => {
	const { other, file, access, read } = await fixture(t);
	access.setApproval(async () => project("folder", other));
	assert.equal(await read(file), "first");
	access.setApproval(undefined);
	const sibling = `${other}-two`;
	mkdirSync(sibling);
	writeFileSync(join(sibling, "notes"), "sibling");
	await assert.rejects(read(join(sibling, "notes")), /SANDBOX_APPROVAL_REQUIRED/);
	renameSync(other, `${other}-old`);
	mkdirSync(other);
	writeFileSync(file, "replacement");
	await assert.rejects(read(file), /SANDBOX_APPROVAL_REQUIRED/);
});

test("project: answers cannot cover more than was asked", { skip: !supported }, async (t) => {
	const { root, other, file, access, read, write } = await fixture(t);
	for (const answer of [
		{ kind: "folder", path: other, scope: "global" },
		{ mode: "auto-read" },
		project("file", `${file}-other`),
		project("folder", root),
	]) {
		access.setApproval(async () => answer);
		await assert.rejects(write(file, "no"), /SANDBOX_PATH_DENIED/);
	}
	assert.equal(readFileSync(file, "utf8"), "first");
	assert.deepEqual(access.access(), []);
	assert.equal(access.mode(), "ask");
	mkdirSync(join(other, "deep"));
	writeFileSync(join(other, "deep", "inner"), "inner");
	access.setApproval(async (request) => {
		assert.deepEqual(request.folders, [join(other, "deep"), other]);
		return "once";
	});
	assert.equal(await read(join(other, "deep", "inner")), "inner");
	access.setApproval(async () => ({ kind: "folder", path: other, scope: "global" }));
	assert.equal(await read(file), "first");
	assert.equal(access.access()[0].project, "*");
});

test("project: modes decide which requests need an answer", { skip: !supported }, async (t) => {
	const { root, other, file, paths, access, read, write, edit, call } = await fixture(t);
	const asked = [];
	let answer = "once";
	access.setApproval(async (request) => {
		asked.push(request.action);
		return answer;
	});
	const seen = [];
	const unsubscribe = access.onMode((mode) => seen.push(mode));
	await access.setMode("auto-read");
	assert.equal(await read(file), "first");
	assert.deepEqual(JSON.parse(await call("inspect_list", { path: other })), ["notes"]);
	assert.deepEqual(asked, []);
	await write(file, "asked");
	assert.deepEqual(asked, ["write"]);

	answer = { mode: "auto" };
	await edit(file, "asked", "switched");
	assert.equal(access.mode(), "auto");
	await write(file, "x".repeat(70000));
	assert.deepEqual(asked, ["write", "edit"]);
	for (const path of [join(other, ".env"), join(root, ".git", "config")])
		await assert.rejects(write(path, "no"), /SANDBOX_PROTECTED_PATH/);
	await assert.rejects(call("inspect_list", { path: homedir() }), /SANDBOX_INELIGIBLE_DIRECTORY/);

	access.setApproval(async () => project("file", file));
	await access.setMode("ask");
	await read(file);
	await access.setMode("deny");
	await assert.rejects(read(file), /SANDBOX_EXTERNAL_DISABLED/);
	await assert.rejects(write(file, "no"), /SANDBOX_EXTERNAL_DISABLED/);
	await assert.rejects(call("inspect_list", { path: other }), /SANDBOX_EXTERNAL_DISABLED/);
	await write("note", "the project itself stays writable");
	unsubscribe();
	assert.deepEqual(seen, ["auto-read", "auto", "ask", "deny"]);
	const receipts = receiptsIn(paths);
	assert.ok(receipts.some((r) => r.tool === "workspace_write" && r.source === "mode" && r.approvalMode === "auto"));
	assert.ok(receipts.some((r) => r.reason === "SANDBOX_EXTERNAL_DISABLED" && r.outcome === "denied"));
	assert.equal(receipts.filter((r) => r.tool === "approval_mode").length, 5);
});

test("project: a project keeps its mode, except auto", { skip: !supported }, async (t) => {
	const { other, paths, access, view } = await fixture(t);
	const reopen = () => permissions(view, paths, Date.now, "off");
	assert.equal(reopen().mode(), "ask");
	await access.setMode("auto");
	assert.equal(reopen().mode(), "ask", "auto ends with the session that chose it");
	access.setApproval(async () => ({ mode: "auto-read" }));
	await access.setMode("ask");
	assert.equal(await access.read(join(other, "notes")), "first");
	assert.equal(reopen().mode(), "auto-read", "a switch made in a question is saved too");

	const neighbour = await openProject(other, paths);
	t.after(() => neighbour.close());
	await access.setMode("deny");
	assert.equal(permissions(neighbour, paths, Date.now, "off").mode(), "auto-read");

	const before = process.env.JOUZU_SANDBOX_APPROVAL;
	process.env.JOUZU_SANDBOX_APPROVAL = "auto-read";
	try {
		const launch = reopen();
		assert.equal(launch.mode(), "auto-read");
		delete process.env.JOUZU_SANDBOX_APPROVAL;
		assert.equal(reopen().mode(), "deny", "the environment does not change the saved mode");
		await launch.setMode("auto-read");
		assert.equal(reopen().mode(), "auto-read", "choosing the current mode saves it");
	} finally {
		if (before === undefined) delete process.env.JOUZU_SANDBOX_APPROVAL;
		else process.env.JOUZU_SANDBOX_APPROVAL = before;
	}

	const modes = join(paths.stateDir, "sandbox", "modes");
	const [name] = readdirSync(modes);
	for (const damaged of ["", "null", '{"mode":"auto"}']) {
		writeFileSync(join(modes, name), damaged);
		assert.equal(reopen().mode(), "ask");
	}
});

test("project: a failed edit explains itself only after the file may be read", { skip: !supported }, async (t) => {
	const { file, access, edit } = await fixture(t);
	const asked = [];
	let answer;
	access.setApproval(async (request) => {
		asked.push(request.action);
		return answer;
	});
	await assert.rejects(edit(file, "absent", "new"), /SANDBOX_APPROVAL_DECLINED/);
	answer = "once";
	await assert.rejects(edit(file, "absent", "new"), (error) => !/SANDBOX_/.test(error.message));
	assert.deepEqual(asked, ["read", "read"]);
});

test("project: disabled options fail closed and do not affect ordinary launches", { skip: !supported }, async (t) => {
	const { root, paths } = await fixture(t);
	const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
	for (const approval of ["", "always"]) {
		const result = spawnSync(process.execPath, [cli, "--sandbox-status"], {
			cwd: root,
			env: {
				...process.env,
				JOUZU_HOME: paths.configDir,
				JOUZU_SANDBOX: "project",
				JOUZU_SANDBOX_APPROVAL: approval,
			},
			encoding: "utf8",
			timeout: 10000,
		});
		assert.equal(result.status, 1);
		assert.match(result.stderr, /SANDBOX_INVALID_APPROVAL/);
	}
	const status = spawnSync(process.execPath, [cli, "--sandbox-status"], {
		cwd: root,
		env: { ...process.env, JOUZU_HOME: paths.configDir, JOUZU_SANDBOX: "project", JOUZU_SANDBOX_APPROVAL: "ask" },
		encoding: "utf8",
		timeout: 10000,
	});
	assert.equal(status.status, 0, status.stderr);
	assert.equal(JSON.parse(status.stdout).approvalMode, "ask");
	assert.equal(JSON.parse(status.stdout).approvalModeSource, "environment");
	assert.deepEqual(JSON.parse(status.stdout).savedAccess, []);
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

test("project: one answer settles the queued requests it covers", { skip: !supported }, async (t) => {
	const { access, read, call, file, other } = await fixture(t);
	const second = join(other, "second");
	writeFileSync(second, "second");
	const entered = Promise.withResolvers(),
		release = Promise.withResolvers();
	const third = join(other, "..", "app-third");
	mkdirSync(third);
	const outside = join(realpathSync(third), "notes");
	writeFileSync(outside, "third");
	const asked = [];
	access.setApproval(async (req) => {
		asked.push(req.path);
		entered.resolve();
		await release.promise;
		return project("folder", dirname(req.path));
	});
	const first = read(file);
	await entered.promise;
	const stop = new AbortController();
	const waiting = call("inspect_read", { path: second }, stop.signal);
	const rest = Promise.all([read(second), read(outside), read(file)]);
	stop.abort();
	await assert.rejects(waiting, /SANDBOX_CANCELLED/);
	assert.deepEqual(asked, [file]);
	release.resolve();
	assert.equal(await first, "first");
	assert.deepEqual(await rest, ["second", "third", "first"]);
	assert.deepEqual(asked, [file, outside]);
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
	assert.deepEqual(access.access(), []);
	const large = "same\n".repeat(5000);
	writeFileSync(file, `${large}old\n`);
	await assert.rejects(edit(file, "old", "x".repeat(65537)), /SANDBOX_PREVIEW_TOO_LARGE/);
	assert.deepEqual(asked, ["write"], "an oversized edit is refused without opening the file");
	asked.length = 0;
	await edit(file, "old", "new");
	assert.deepEqual(asked, ["edit"]);
	assert.deepEqual(changePreview(`${large}old\n`, `${large}new\n`).slice(-2), ["- old", "+ new"]);
	await assert.rejects(write(file, "x".repeat(65537)), /SANDBOX_PREVIEW_TOO_LARGE/);
	assert.equal(asked.length, 1);
	access.setApproval(async () => project("file", file));
	await edit(file, "new", "newer");
	const receipts = receiptsIn(paths);
	const grant = receipts.find((r) => r.tool === "grant_write");
	assert.ok(grant.grantId && grant.operationId);
	const grouped = receipts.filter((r) => r.operationId === grant.operationId);
	assert.deepEqual(grouped.map((r) => r.tool).sort(), ["approve_edit", "grant_write", "workspace_edit"]);
	for (const r of grouped) {
		assert.equal(r.interactive, true);
		if (!r.tool.startsWith("approve_")) assert.equal(r.grantId, grant.grantId);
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

test("project: print, RPC and editor sessions start in the saved mode", { skip: !supported }, async (t) => {
	const { root, file, paths, access } = await fixture(t);
	// Answers the first message with one read of the outside file, then repeats what the tool returned.
	const server = createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		const last = JSON.parse(body).messages.at(-1);
		const send = (delta, finish_reason = null) =>
			response.write(
				`data: ${JSON.stringify({ id: "x", model: "m", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
			);
		response.writeHead(200, { "content-type": "text/event-stream" });
		if (last.role === "tool") {
			const text = typeof last.content === "string" ? last.content : last.content.map((part) => part.text).join("");
			send({ role: "assistant", content: `tool said: ${text}` });
			send({}, "stop");
		} else {
			const call = { name: "inspect_read", arguments: JSON.stringify({ path: file }) };
			send({ role: "assistant", tool_calls: [{ index: 0, id: "c1", type: "function", function: call }] });
			send({}, "tool_calls");
		}
		response.end("data: [DONE]\n\n");
	}).listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => server.close());
	mkdirSync(paths.agentDir, { recursive: true });
	writeFileSync(
		join(paths.agentDir, "models.json"),
		JSON.stringify({
			providers: {
				fake: {
					baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
					api: "openai-completions",
					apiKey: "none",
					models: [{ id: "m", name: "m", contextWindow: 100000, maxTokens: 4096 }],
				},
			},
		}),
	);
	const env = { ...process.env, JOUZU_HOME: paths.configDir, JOUZU_SANDBOX: "project" };
	delete env.JOUZU_SANDBOX_APPROVAL;
	/** Run one session kind and return everything it printed, once the model has answered. */
	async function session(args, messages) {
		const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
		const child = spawn(process.execPath, [cli, "--model", "fake/m", ...args], { cwd: root, env });
		const timer = setTimeout(() => child.kill(), 30000);
		let errors = "";
		child.stderr.on("data", (chunk) => {
			errors += chunk;
		});
		const closed = once(child, "close");
		const seen = [];
		const send = () => {
			const next = messages.shift();
			if (next) child.stdin.write(`${JSON.stringify(next(seen))}\n`);
			else child.stdin.end();
		};
		send();
		for await (const line of createInterface({ input: child.stdout })) {
			seen.push(line);
			const value = args[0] === "-p" ? undefined : JSON.parse(line);
			if (value?.type === "agent_settled" || (value?.id !== undefined && value.result)) send();
		}
		await closed;
		clearTimeout(timer);
		assert.match(seen.join("\n"), /tool said: /, `${args.join(" ")}: ${errors}`);
		return seen.join("\n");
	}
	const kinds = {
		print: () => session(["-p", "go"], []),
		rpc: () => session(["--mode", "rpc"], [() => ({ type: "prompt", message: "go" })]),
		editor: () => {
			const request = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
			const prompt = [{ type: "text", text: "go" }];
			return session(
				["acp"],
				[
					() => request(1, "initialize", { protocolVersion: 1, clientCapabilities: {} }),
					() => request(2, "session/new", { cwd: root, mcpServers: [] }),
					(seen) => {
						const { sessionId } = seen.map((line) => JSON.parse(line)).find((line) => line.id === 2).result;
						return request(3, "session/prompt", { sessionId, prompt });
					},
				],
			);
		},
	};
	for (const [mode, expected] of [
		["deny", /SANDBOX_EXTERNAL_DISABLED/],
		["ask", /SANDBOX_APPROVAL_REQUIRED/],
		["auto-read", /tool said: first/],
	]) {
		await access.setMode(mode);
		for (const [kind, run] of Object.entries(kinds)) assert.match(await run(), expected, `${kind} in ${mode}`);
	}
	const mixed = spawnSync(
		process.execPath,
		[
			...[fileURLToPath(new URL("../dist/cli.js", import.meta.url)), "--sandbox-read", "once", file],
			...["--model", "fake/m", "--interactive"],
		],
		{ cwd: root, env, encoding: "utf8", timeout: 15000 },
	);
	assert.equal(mixed.status, 1);
	assert.match(mixed.stderr, /SANDBOX_USAGE: jz \|/);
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
