import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { fileURLToPath } from "node:url";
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
test("confirmation cannot grant a revision changed during the prompt", linux, async (t) => {
	const { view, paths, file } = await setup(t);
	const p = permissions(view, paths);
	const revision = await p.revision(file);
	assert.match(revision, /^[0-9a-f]{64}$/);
	writeFileSync(file, "replacement");
	for (const scope of ["session", "project"])
		await assert.rejects(p.grant(scope, file, revision), /SANDBOX_PATH_DENIED/);
	assert.deepEqual(p.rules(), []);
	await assert.rejects(p.read(file), /SANDBOX/);
	await p.grant("once", file, await p.revision(file));
	assert.equal(await p.read(file), "replacement");
});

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
test("sensitive history, browser profiles and tool credentials cannot receive read grants", linux, async (t) => {
	const { view, paths, file } = await setup(t);
	const access = permissions(view, paths);
	for (const name of [
		".bash_history",
		".zsh_history",
		".pgpass",
		".env.test\nbackup",
		"multi\nline.pem",
		".gitconfig",
		".credentials.json",
		"credentials.toml",
		"id_ecdsa",
		"id_ed25519_sk",
		".mozilla/firefox/default/cookies.sqlite",
		".codex/sessions/session.jsonl",
	]) {
		const target = join(file, "..", name);
		mkdirSync(join(target, ".."), { recursive: true });
		writeFileSync(target, "fixture");
		await assert.rejects(access.grant("project", target), /SANDBOX_PATH_DENIED/, name);
	}
	assert.deepEqual(access.rules(), []);
});
test("read grants distinguish valid replacement characters from invalid UTF-8 bytes", linux, async (t) => {
	const { view, paths, file } = await setup(t);
	const p = permissions(view, paths);
	writeFileSync(file, "\uFFFD");
	const grant = await p.grant("project", file);
	assert.equal(await p.read(file), "\uFFFD");
	const saved = join(paths.stateDir, "sandbox", "grants", `${grant.id}.json`);
	const record = JSON.parse(readFileSync(saved, "utf8"));
	record.content = createHash("sha256").update(JSON.stringify("\uFFFD")).digest("hex");
	writeFileSync(saved, JSON.stringify(record));
	await assert.rejects(p.read(file), /SANDBOX_PATH_DENIED/);
	await p.grant("session", file);
	writeFileSync(file, Buffer.from([0xff]));
	await assert.rejects(p.read(file), /SANDBOX_PATH_DENIED/);
	await assert.rejects(p.grant("once", file), /SANDBOX_PATH_DENIED/);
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
	const online = { ...offline, network: "public-443", hosts: ["registry.example"] };
	const scoped = permissions(online, paths);
	const entry = await scoped.grant("project", file);
	for (const hosts of [undefined, ["other.example"], ["registry.example", "other.example"]])
		await assert.rejects(permissions({ ...online, hosts }, paths).read(file), /SANDBOX_PATH_DENIED/);
	scoped.revoke(entry.id);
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
test("CLI revocation needs neither the restricted runner nor unrelated grant records", linux, async (t) => {
	const { view, paths, file, root } = await setup(t);
	const running = permissions({ ...view, shell: true }, paths);
	const grant = await running.grant("project", file);
	assert.equal(await running.read(file), "private sentinel");
	const run = (profile, cwd, ...args) =>
		spawnSync(process.execPath, [fileURLToPath(new URL("../dist/cli.js", import.meta.url)), ...args], {
			cwd,
			env: {
				PATH: process.env.PATH,
				JOUZU_HOME: paths.configDir,
				JOUZU_SANDBOX: profile,
				JOUZU_SANDBOX_SHARED: join(root, "missing"),
			},
			encoding: "utf8",
			timeout: 10000,
		});
	const sibling = join(root, "other");
	mkdirSync(sibling);
	assert.equal(run("restricted", root, "--sandbox-status").status, 1);
	assert.equal(run("inspect", root, "--sandbox-revoke", grant.id).status, 1);
	assert.equal(run("restricted", sibling, "--sandbox-revoke", grant.id).status, 1);
	const broken = join(paths.stateDir, "sandbox", "grants", "broken.json");
	writeFileSync(broken, "invalid", { mode: 0o600 });
	const result = run("restricted", root, "--sandbox-revoke", grant.id);
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(JSON.parse(result.stdout), { revoked: grant.id });
	assert.equal(readFileSync(broken, "utf8"), "invalid");
	rmSync(broken);
	await assert.rejects(running.read(file), /SANDBOX_PATH_DENIED/);
	const audit = join(paths.stateDir, "sandbox", "audit");
	const receipts = readdirSync(audit).map((name) => JSON.parse(readFileSync(join(audit, name), "utf8")));
	const receipt = receipts.find((r) => r.tool === "revoke_read");
	assert.equal(receipt.profile, "restricted");
	assert.equal(receipt.grantId, grant.id);
	assert.equal(receipt.backend, "linux-dirfd");
});
test("grant, read and revocation receipts share attribution without recording file data", linux, async (t) => {
	const { view, paths, file } = await setup(t);
	let now = 1000;
	const p = permissions(view, paths, () => now++);
	const dir = join(paths.stateDir, "sandbox", "audit");
	for (const scope of ["session", "project"]) {
		const grant = await p.grant(scope, file);
		await p.record("inspect_read", { path: file }, (attribute) => p.read(file, attribute));
		p.revoke(grant.id);
		await assert.rejects(p.read(file));
		const data = readdirSync(dir)
			.sort()
			.map((name) => readFileSync(join(dir, name), "utf8"));
		assert.doesNotMatch(data.join(""), /private sentinel|manual.txt|jz-grants/);
		const matching = data.map((text) => JSON.parse(text)).filter((r) => r.grantId === grant.id);
		assert.deepEqual(
			matching.map((r) => r.tool),
			["grant_read", "inspect_read", "revoke_read"],
		);
		assert.ok(matching.every((r) => r.source === scope && r.outcome === "success"));
	}
	const saved = await p.grant("project", file);
	renameSync(dir, `${dir}-saved`);
	writeFileSync(dir, "blocked");
	p.revoke(saved.id);
	await assert.rejects(p.read(file));
	await assert.rejects(p.grant("project", file));
	assert.deepEqual(p.rules(), []);
});
test("a failed final receipt rolls back new read permissions", linux, async (t) => {
	const { view, paths, file } = await setup(t);
	const audit = join(paths.stateDir, "sandbox", "audit");
	for (const scope of ["session", "project"]) {
		let tick = 0;
		const p = permissions(view, paths, () => {
			if (++tick === 3) {
				renameSync(audit, `${audit}-${scope}`);
				writeFileSync(audit, "blocked");
			}
			return 1000;
		});
		await assert.rejects(p.grant(scope, file), /SANDBOX_RECEIPT_FAILED_EFFECTS_UNKNOWN/);
		assert.deepEqual(p.rules(), []);
		await assert.rejects(p.read(file), /SANDBOX_PATH_DENIED/);
		rmSync(audit);
	}
});
test(
	"audit rotation preserves recent pending receipts across sessions but ages out abandoned ones",
	linux,
	async (t) => {
		const { view, paths } = await setup(t);
		const dir = join(paths.stateDir, "sandbox", "audit");
		const first = permissions(view, paths, () => 1000);
		let now = 2000;
		const other = permissions(view, paths, () => now++);
		await first.record("workspace_shell", {}, async () => {
			const [name] = readdirSync(dir);
			const path = join(dir, name);
			const abandoned = join(dir, `1001-${name.slice(5)}`);
			writeFileSync(abandoned, readFileSync(path));
			for (let i = 0; i < 499; i++) writeFileSync(join(dir, `${1002 + i}-${name.slice(5)}`), "{}");
			await other.record("inspect_list", {}, async () => true);
			for (const receipt of [path, abandoned])
				assert.equal(JSON.parse(readFileSync(receipt, "utf8")).outcome, "pending");
			return true;
		});
		const completed = readdirSync(dir).find((name) => name.startsWith("1000-"));
		assert.equal(JSON.parse(readFileSync(join(dir, completed), "utf8")).outcome, "success");
		now += 86400000;
		await other.record("inspect_list", {}, async () => true);
		assert.equal(readdirSync(dir).length, 500);
		assert.equal(
			readdirSync(dir).some((name) => name.startsWith("1001-")),
			false,
		);
	},
);

test("audit retention evicts oldest receipts, keeps unrelated files and omits command output", linux, async (t) => {
	const { view, paths } = await setup(t);
	let now = 999;
	const p = permissions(view, paths, () => now++);
	await p.record("inspect_list", {}, async () => true);
	const dir = join(paths.stateDir, "sandbox", "audit");
	const [first] = readdirSync(dir);
	writeFileSync(join(dir, "unrelated"), "preserve");
	for (let i = 0; i < 499; i++) writeFileSync(join(dir, `${1001 + i}-${first.slice(4)}`), "{}");
	now = 2000;
	await assert.rejects(
		p.record("workspace_shell", { command: "private command" }, async () => {
			throw new Error("SANDBOX_EXIT_7: private output");
		}),
	);
	const names = readdirSync(dir);
	assert.equal(names.length, 501);
	assert.ok(names.includes("unrelated"));
	assert.ok(!names.includes(first));
	const text = readFileSync(
		join(
			dir,
			names.find((name) => name.startsWith("2000-")),
		),
		"utf8",
	);
	assert.doesNotMatch(text, /private/);
	assert.equal(JSON.parse(text).exitCode, 7);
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
