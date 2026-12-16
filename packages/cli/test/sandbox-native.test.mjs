import assert from "node:assert/strict";
import {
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
import { openInspection } from "../dist/sandbox/inspect.js";
import { permissions } from "../dist/sandbox/permissions.js";

test("native restricted shell copies only requested text and never writes back", {
	skip: !["darwin", "win32"].includes(process.platform),
}, async (t) => {
	const { openNativeCommand } = await import("../dist/sandbox/native-command.js");
	const { sandboxSession } = await import("../dist/sandbox/pi.js");
	const win = process.platform === "win32";
	const base = realpathSync(mkdtempSync(join(win ? homedir() : tmpdir(), "jouzu-command-")));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const root = join(base, "project");
	mkdirSync(root);
	const paths = resolveJouzuPaths({ homeOverride: join(base, "state") });
	for (const name of ["input", "other", ".env"]) writeFileSync(join(root, name), "original");
	const network = process.env.JOUZU_SANDBOX_NETWORK;
	try {
		process.env.JOUZU_SANDBOX_NETWORK = "public-443";
		await assert.rejects(openNativeCommand(root, paths), /SANDBOX_UNSUPPORTED_SETTING/);
	} finally {
		if (network === undefined) delete process.env.JOUZU_SANDBOX_NETWORK;
		else process.env.JOUZU_SANDBOX_NETWORK = network;
	}
	const view = await openNativeCommand(root, paths);
	t.after(() => view.close());
	const access = permissions(view, paths, Date.now, "off");
	const session = await sandboxSession(view, paths, undefined, access);
	t.after(() => session.dispose());
	assert.deepEqual([...session.getCallableToolNames()].sort(), ["inspect_list", "inspect_read", "workspace_shell"]);
	const shell = session.agent.state.tools.find((tool) => tool.name === "workspace_shell");
	const command = win
		? `if exist other exit /b 5\r\ntype input\r\necho changed > input`
		: `test ! -e other || exit 5; cat input; echo changed > input`;
	const result = await shell.execute("copy", { command, files: ["input"] });
	assert.equal(result.content[0].text, "original");
	assert.equal(readFileSync(join(root, "input"), "utf8"), "original");
	const audit = join(paths.stateDir, "sandbox", "audit");
	const receipt = JSON.parse(readFileSync(join(audit, readdirSync(audit)[0]), "utf8"));
	assert.equal(receipt.backend, access.backend);
	assert.equal(receipt.network, "off");
	assert.equal(receipt.profile, "restricted");
	assert.equal(receipt.outcome, "success");
	for (const file of [".env", "../other", join(root, "input"), "input:stream"]) {
		await assert.rejects(shell.execute("deny", { command: "echo unsafe", files: [file] }), /SANDBOX_PATH_DENIED/);
	}
	await assert.rejects(shell.execute("exit", { command: win ? "exit /b 7" : "exit 7" }), /SANDBOX_EXIT_7/);
	await assert.rejects(shell.execute("cancel", { command: "echo unsafe" }, AbortSignal.abort()), /SANDBOX_CANCELLED/);
	const wait = win ? `cmd /d /c "for /l %%i in (1,1,200000000) do @rem wait"` : "sleep 30 & wait";
	const started = Date.now();
	await assert.rejects(shell.execute("running", { command: wait }, AbortSignal.timeout(500)), /SANDBOX_CANCELLED/);
	assert.ok(Date.now() - started < 10000, "abort must not wait for the command deadline");
	await view.close();
	await assert.rejects(view.nativeCommand("echo unsafe", []), /SANDBOX_CANCELLED/);
});

test("project-only inspection refuses protected names, directory links and replacement roots", async (t) => {
	const base = realpathSync(mkdtempSync(join(process.platform === "win32" ? homedir() : tmpdir(), "jouzu-native-")));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const paths = resolveJouzuPaths({ homeOverride: join(base, "state") });
	const root = join(base, "project");
	mkdirSync(root);
	mkdirSync(join(root, "src"));
	writeFileSync(join(root, "src", "note"), "hello");
	writeFileSync(join(root, ".ENV"), "private");
	writeFileSync(join(base, "outside"), "private");
	linkSync(join(base, "outside"), join(root, "alias"));
	symlinkSync(base, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
	const view = await openInspection(root, paths);
	t.after(() => view.close());
	const access = permissions(view, paths, Date.now, "off");
	assert.deepEqual(access.tools, ["inspect_list", "inspect_read"]);
	assert.deepEqual(await view.list("."), ["src/"]);
	assert.equal(await access.record("inspect_read", { path: "src/note" }, () => access.read("src/note")), "hello");
	assert.equal(await access.read(join(root, "src", "note")), "hello");
	assert.deepEqual(await view.list("src"), ["note"]);
	for (const name of ["linked/outside", "../outside", ".ENV", "alias", "src/note:stream"])
		await assert.rejects(access.read(name), /SANDBOX_PATH_DENIED/);
	await assert.rejects(openInspection(base, paths), /SANDBOX_PATH_DENIED/);
	if (process.platform !== "linux") {
		assert.equal(access.backend, `${process.platform}-handle`);
		assert.deepEqual(access.rules(), []);
		await assert.rejects(access.read("SRC/note"), /SANDBOX_PATH_DENIED/);
		await assert.rejects(access.read("src/../src/note"), /SANDBOX_PATH_DENIED/);
		await assert.rejects(access.grant("once", join(base, "outside")), /SANDBOX_PATH_DENIED/);
		renameSync(root, `${root}-old`);
		mkdirSync(root);
		writeFileSync(join(root, "note"), "replacement");
		await assert.rejects(access.read("note"), /SANDBOX_PATH_DENIED/);
	}
});
