import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveJouzuPaths } from "../dist/paths.js";
import { openInspection } from "../dist/sandbox/inspect.js";
import { permissions } from "../dist/sandbox/permissions.js";
import { sandboxSession } from "../dist/sandbox/pi.js";

async function setup(t) {
	const base = mkdtempSync(join(tmpdir(), "jz-grants-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const paths = resolveJouzuPaths({ homeOverride: join(base, "state") });
	const root = join(base, "project"),
		file = join(base, "shared", "manual.txt");
	mkdirSync(root);
	mkdirSync(join(base, "shared"));
	writeFileSync(file, "private sentinel");
	const view = await openInspection(root, paths);
	t.after(() => view.close());
	return { view, paths, root, file };
}
const linux = { skip: process.platform !== "linux" };
test("one read binds content and expires; concurrent replay fails", linux, async (t) => {
	const { view, paths, file } = await setup(t);
	let now = 100;
	const p = permissions(view, paths, () => now);
	await p.grant("once", file);
	const attempts = await Promise.allSettled([p.read(file), p.read(file)]);
	assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
	await p.grant("once", file);
	now += 600001;
	await assert.rejects(p.read(file), /SANDBOX/);
	await p.grant("session", file);
	assert.equal(await p.read(file), "private sentinel");
	assert.equal(await p.read(file), "private sentinel");
	await assert.rejects(permissions(view, paths).read(file), /SANDBOX/);
	writeFileSync(file, "changed");
	await assert.rejects(p.read(file), /SANDBOX/);
});
test("project approvals follow workspace identity; revocation affects open sessions", linux, async (t) => {
	const { view, paths, file, root } = await setup(t);
	const p = permissions(view, paths);
	const grant = await p.grant("project", file);
	const second = permissions(view, paths);
	assert.equal(await second.read(file), "private sentinel");
	renameSync(root, `${root}-old`);
	mkdirSync(root);
	const other = await openInspection(root, paths);
	t.after(() => other.close());
	await assert.rejects(permissions(other, paths).read(file), /SANDBOX/);
	p.revoke(grant.id);
	await assert.rejects(second.read(file), /SANDBOX/);
	const global = await p.grant("global", file);
	assert.equal(await permissions(other, paths).read(file), "private sentinel");
	p.revoke(global.id);
	await assert.rejects(permissions(other, paths).read(file), /SANDBOX/);
	symlinkSync(file, `${file}-link`);
	await assert.rejects(p.grant("project", `${file}-link`), /SANDBOX/);
});
test("saved grants require matching execution settings but remain revocable", linux, async (t) => {
	const { view, paths, file } = await setup(t);
	const offline = { ...view, shell: true, network: "off", omittedDirectories: ["dist"] };
	const p = permissions(offline, paths);
	for (const scope of ["project", "global"]) {
		const grant = await p.grant(scope, file);
		assert.equal(await permissions(offline, paths).read(file), "private sentinel");
		for (const change of [{ network: "public-443" }, { omittedDirectories: [] }]) {
			const changed = permissions({ ...offline, ...change }, paths);
			assert.equal(changed.rules()[0].active, false);
			await assert.rejects(changed.read(file), /SANDBOX_PATH_DENIED/);
		}
		assert.equal(p.rules()[0].active, true);
		permissions({ ...offline, network: "public-443" }, paths).revoke(grant.id);
		await assert.rejects(p.read(file), /SANDBOX_PATH_DENIED/);
	}
});
test("tool receipts omit paths and contents and record denied calls", linux, async (t) => {
	const { view, paths, root, file } = await setup(t);
	writeFileSync(join(root, "source"), "private sentinel");
	const session = await sandboxSession(view, paths);
	t.after(() => session.dispose());
	const tool = session.agent.state.tools.find((tool) => tool.name === "inspect_read");
	await tool.execute("one", { path: "source" });
	await assert.rejects(tool.execute("two", { path: file }));
	const dir = join(paths.stateDir, "sandbox", "audit");
	const records = readdirSync(dir).map((name) => readFileSync(join(dir, name), "utf8"));
	assert.equal(records.length, 2);
	assert.doesNotMatch(records.join(""), /private sentinel|manual.txt|jz-grants/);
	assert.deepEqual(records.map((r) => JSON.parse(r).outcome).sort(), ["denied", "success"]);
});
