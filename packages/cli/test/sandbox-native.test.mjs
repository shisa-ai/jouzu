import assert from "node:assert/strict";
import {
	linkSync,
	mkdirSync,
	mkdtempSync,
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
