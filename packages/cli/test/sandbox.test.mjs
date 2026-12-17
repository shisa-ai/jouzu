import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveJouzuPaths } from "../dist/paths.js";
import { allow, createCaches, decide, gitFolders, projectPolicy } from "../dist/sandbox/policy.js";
import { savedAccess } from "../dist/sandbox/saved.js";
import { Sandbox } from "../dist/sandbox/session.js";
import { limitedCommand, limitsCommands, shellLimits, shellProblem } from "../dist/sandbox/shell.js";

/**
 * A home with a project, made under the real home folder: the temporary folder is writable in every
 * sandbox, so a test there could not tell "inside the project" from "in a temporary folder".
 */
function fixture(t) {
	const home = realpathSync(mkdtempSync(join(homedir(), ".jouzu-sandbox-test-")));
	t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
	const root = join(home, "work", "project");
	const other = join(home, "work", "other");
	for (const path of [root, other, join(home, ".ssh"), join(home, ".gnupg", "private-keys-v1.d"), join(home, ".cache")])
		mkdirSync(path, { recursive: true });
	const paths = resolveJouzuPaths({ homeOverride: join(home, "jouzu"), env: {}, homeDir: home });
	mkdirSync(paths.agentDir, { recursive: true, mode: 0o700 });
	writeFileSync(join(home, ".ssh", "id_work"), "key");
	writeFileSync(join(home, ".ssh", "id_work.pub"), "public");
	writeFileSync(join(home, ".ssh", "config"), "config");
	writeFileSync(join(home, ".gnupg", "private-keys-v1.d", "one.key"), "key");
	writeFileSync(join(paths.agentDir, "auth.json"), "{}");
	return { home, root, other, paths, policy: projectPolicy(root, paths, home, {}) };
}
const git = (cwd, ...args) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

test("sandbox policy: the project is writable, everything is readable, and secrets ask", (t) => {
	const { home, root, other, paths } = fixture(t);
	git(root, "init", "-q");
	const policy = projectPolicy(root, paths, home, {});
	const write = (path) => decide(policy, "write", path);
	const read = (path) => decide(policy, "read", path);
	for (const path of [
		"a.txt",
		"AGENTS.md",
		".env",
		".git/config",
		".git/index",
		".git/hooks/pre-commit",
		".claude/settings.json",
	])
		assert.equal(write(join(root, path)), "allow", path);
	for (const path of [join(other, "a"), join(home, ".zshrc"), `${root}-copy/a`]) {
		assert.equal(write(path), "ask", path);
		assert.equal(read(path), "allow", path);
	}
	assert.equal(write(join(home, ".cache", "tool", "x")), "allow");
	for (const path of [".ssh/id_work", ".gnupg/private-keys-v1.d/one.key"])
		assert.equal(read(join(home, path)), "ask", path);
	for (const path of [
		".ssh/config",
		".ssh/id_work.pub",
		".npmrc",
		".config/gh/hosts.yml",
		".aws/credentials",
		".netrc",
	])
		assert.equal(read(join(home, path)), "allow", path);
	assert.equal(read(join(paths.agentDir, "auth.json")), "ask");
});

test("sandbox policy: a browser can start, but its saved logins ask", (t) => {
	const { home, root, paths } = fixture(t);
	const profile = join(home, ".config", "google-chrome", "Default");
	mkdirSync(profile, { recursive: true });
	for (const name of ["Cookies", "Login Data", "Preferences"]) writeFileSync(join(profile, name), "x");
	const policy = projectPolicy(root, paths, home, {});
	const read = (path) => decide(policy, "read", path);
	for (const name of ["Cookies", "Login Data"]) assert.equal(read(join(profile, name)), "ask", name);
	assert.equal(read(join(profile, "Preferences")), "allow");
	assert.equal(read(join(home, ".config", "google-chrome", "Local State")), "allow");
});

test("sandbox policy: a later rule wins for the same path, and the longest path wins", () => {
	const policy = { read: "allow", write: "ask", rules: [...allow("/a", "write")] };
	policy.rules.push({ path: "/a/b", access: "write", decision: "deny" });
	assert.equal(decide(policy, "write", "/a/x"), "allow");
	assert.equal(decide(policy, "write", "/a/b/x"), "deny");
	policy.rules.push(...allow("/a/b", "write"));
	assert.equal(decide(policy, "write", "/a/b/x"), "allow");
});

test("sandbox policy: worktrees and subfolders can use their repository's Git data", (t) => {
	const { home, root, paths } = fixture(t);
	git(root, "init", "-q");
	git(root, "commit", "-q", "--allow-empty", "-m", "one");
	const tree = join(home, "work", "tree");
	git(root, "worktree", "add", "-q", tree);
	const sub = join(root, "packages", "one");
	mkdirSync(sub, { recursive: true });
	for (const start of [tree, sub]) {
		const policy = projectPolicy(start, paths, home, {});
		assert.equal(decide(policy, "write", join(root, ".git", "objects", "x")), "allow", start);
		assert.equal(decide(policy, "write", join(root, "README.md")), "ask", start);
	}
	writeFileSync(join(home, "work", "other", ".git"), `gitdir: ${home}\n`);
	assert.deepEqual(gitFolders(join(home, "work", "other")), [], "a pointer to a folder without HEAD is ignored");
});

const limited = limitsCommands && !shellProblem(shellLimits({ read: "allow", write: "ask", rules: [] }, tmpdir()));

test("sandbox commands: changes stay in the project, and everyday tools work", { skip: !limited }, (t) => {
	const { home, root, other, paths } = fixture(t);
	git(root, "init", "-q");
	const policy = projectPolicy(root, paths, home, {});
	const run = (command, extra = []) => {
		const limits = shellLimits({ ...policy, rules: [...policy.rules, ...extra] }, paths.stateDir);
		return spawnSync("/bin/bash", ["-c", limitedCommand(limits, command)], { cwd: root, encoding: "utf8" });
	};
	const works = (command, extra) => {
		const result = run(command, extra);
		assert.equal(result.status, 0, `${command}\n${result.stderr}`);
		return result.stdout;
	};
	assert.equal(works("printf '%s' \"it's fine\" > a.txt; cat a.txt"), "it's fine", "quotes survive");
	works("git add a.txt && git -c user.name=t -c user.email=t@t commit -qm one && git status --short");
	works(`cat '${home}/.ssh/config' && ls /usr/bin > /dev/null && mktemp && touch '${home}/.cache/x'`);
	assert.match(run(`touch '${other}/x'`).stderr, /Read-only file system|not permitted/);
	works("touch .git/hooks/pre-commit && ps -p $$");
	for (const secret of [".ssh/id_work", ".gnupg/private-keys-v1.d/one.key"])
		assert.match(run(`cat '${home}/${secret}'`).stderr, /denied|not permitted/, secret);
	works(`touch '${other}/x'`, allow(other, "write"));
	assert.equal(
		works(`cat '${home}/.gnupg/private-keys-v1.d/one.key'`, allow(join(home, ".gnupg", "private-keys-v1.d"), "read")),
		"key",
	);
	assert.equal(run("exit 7").status, 7, "the exit status is the command's");
});

test("sandbox: an installed program's cache folder exists before its first run", {
	skip: process.platform === "win32",
}, (t) => {
	const { home } = fixture(t);
	const bin = join(home, "bin");
	mkdirSync(bin);
	for (const name of ["npm", "cargo"]) writeFileSync(join(bin, name), "");
	createCaches(home, { PATH: bin });
	for (const path of [".npm", ".cargo/registry", ".cargo/.package-cache"])
		assert.ok(existsSync(join(home, path)), path);
	assert.equal(existsSync(join(home, ".gradle")), false, "nothing is created for a program that is not installed");
});

test("sandbox session: each answer allows what it says", async (t) => {
	const { root, other, paths } = fixture(t);
	const sandbox = Sandbox.open(root, paths);
	const file = join(other, "a.txt");
	const asked = [];
	let answer;
	sandbox.setAsk(async (question) => {
		asked.push(question);
		return answer;
	});
	const write = (path, options) => sandbox.authorize({ access: "write", path }, options);

	assert.equal(await write(join(root, "x")), undefined);
	assert.equal(asked.length, 0, "the project never asks");
	answer = { allow: "once" };
	assert.equal(await write(file), undefined);
	assert.equal(await write(file), undefined);
	assert.equal(asked.length, 2, "once means once");
	assert.deepEqual(asked[0].folders.slice(0, 2), [other, join(other, "..")]);
	answer = { deny: "use docs" };
	assert.match(await write(file), /They said: use docs/);
	answer = { allow: "session", folder: other };
	assert.equal(await write(file), undefined);
	const count = asked.length;
	assert.equal(await write(join(other, "b", "c.txt")), undefined);
	assert.equal(asked.length, count, "the folder is allowed until close");
	assert.equal(Sandbox.open(root, paths).grants().length, 0, "and only until close");

	const missing = join(other, "..", "new", "deep");
	answer = { allow: "project", folder: missing };
	assert.equal(await write(join(missing, "x")), undefined);
	assert.ok(existsSync(missing), "a folder must exist before a command can use it");
	const next = Sandbox.open(root, paths);
	assert.equal(next.allows({ access: "write", path: join(missing, "y") }), true);
	assert.equal(next.restored.folders, 1);
	next.revoke(next.grants()[0].id);
	assert.equal(Sandbox.open(root, paths).grants().length, 0);

	answer = { allow: "everything" };
	assert.equal(await write("/etc/hosts"), undefined);
	assert.equal(sandbox.mode, "auto");
	assert.equal(sandbox.shell(), undefined, "commands then run without limits");
	assert.equal(Sandbox.open(root, paths).mode, "ask", "auto is never saved");
});

test("sandbox session: a folder with secrets inside asks, and the answer covers them", async (t) => {
	const { home, root, paths } = fixture(t);
	const sandbox = Sandbox.child({
		policy: projectPolicy(root, paths, home, {}),
		mode: "ask",
		stateDir: paths.stateDir,
	});
	const folder = join(home, ".ssh");
	const key = { access: "read", path: join(folder, "id_work") };
	assert.equal(sandbox.allows({ access: "read", path: folder }), true, "listing names is fine");
	let question;
	sandbox.setAsk(async (asked) => {
		question = asked;
		return { allow: "session", folder: asked.folders[0] };
	});
	assert.equal(await sandbox.authorize({ access: "read", path: folder, deep: true }), undefined);
	assert.equal(question.kind, "secret");
	assert.equal(sandbox.allows(key), true);
	assert.equal(sandbox.allows({ access: "write", path: key.path }), false, "reading a key does not allow changing it");
});

test("sandbox session: concurrent sessions merge folder changes without restoring revoked access", async (t) => {
	const { root, other, paths } = fixture(t);
	const open = () => Sandbox.open(root, paths);
	const a = open(),
		b = open();
	for (const [session, folder] of [
		[a, other],
		[b, join(other, "new")],
	]) {
		session.setAsk(async () => ({ allow: "project", folder }));
		await session.authorize({ access: "write", path: join(folder, "x") });
	}
	const stale = open();
	assert.equal(stale.grants().length, 2);
	a.revoke(a.grants()[0].id);
	stale.setMode("deny");
	assert.equal(open().mode, "deny");
	assert.deepEqual(
		open()
			.grants()
			.map((g) => g.path),
		[join(other, "new")],
	);
});

test("sandbox session: only the named command gets the requested new directory once", { skip: !limited }, async (t) => {
	const { root, other, paths } = fixture(t);
	const sandbox = Sandbox.open(root, paths);
	sandbox.setAsk(async () => ({ allow: "once" }));
	const path = join(other, "new");
	const command = `touch '${path}/once' && ! touch '${other}/sibling'`;
	const request = { access: "write", path, command };
	await sandbox.authorize(request);
	assert.ok(existsSync(path));
	const run = (name) =>
		spawnSync("/bin/bash", ["-c", limitedCommand(sandbox.shell(name), command)], { cwd: root }).status;
	assert.notEqual(run(), 0, "background");
	assert.notEqual(run("pwd"), 0);
	assert.equal(run(command), 0);
	assert.notEqual(run(command), 0);
	await sandbox.authorize(request);
	sandbox.endRequest();
	assert.notEqual(run(command), 0);
});

test("sandbox session: nothing waits when nobody can answer", async (t) => {
	const { root, other, paths } = fixture(t);
	const sandbox = Sandbox.open(root, paths);
	const request = { access: "write", path: join(other, "a") };
	assert.match(await sandbox.authorize(request), /nobody can answer/);
	assert.match(await Sandbox.child(sandbox.snapshot()).authorize(request), /nobody can answer/);
	sandbox.setAsk(() => assert.fail("deny never asks"));
	sandbox.setMode("deny");
	assert.match(await sandbox.authorize(request), /\/mode deny/);
	const restored = Sandbox.open(root, paths);
	assert.equal(restored.mode, "deny");
	assert.equal(restored.restored.mode, true);
	assert.equal(Sandbox.open(root, paths, "ask").restored.mode, false, "a mode for this launch is not a restored one");
	const cancelled = Sandbox.open(root, paths, "ask");
	cancelled.setAsk(() => assert.fail("a stopped turn must not ask"));
	assert.match(await cancelled.authorize(request, { signal: AbortSignal.abort() }), /without an answer/);
});

test("sandbox session: requests made together are asked one at a time, and one answer can cover both", async (t) => {
	const { root, other, paths } = fixture(t);
	const sandbox = Sandbox.open(root, paths);
	let open = 0;
	let asked = 0;
	sandbox.setAsk(async () => {
		asked++;
		assert.equal(++open, 1);
		await new Promise((done) => setTimeout(done, 5));
		open--;
		return { allow: "session", folder: other };
	});
	const files = ["a", "b", "c"].map((name) => join(other, name));
	assert.deepEqual(await Promise.all(files.map((path) => sandbox.authorize({ access: "write", path }))), [
		undefined,
		undefined,
		undefined,
	]);
	assert.equal(asked, 1);
});

test("sandbox: a damaged saved file allows nothing and says so", (t) => {
	const { root, other, paths } = fixture(t);
	const saved = savedAccess(paths.stateDir, realpathSync(root));
	saved.save({ mode: "deny", folders: [{ id: "1", path: other, access: "write" }] });
	assert.equal(Sandbox.open(root, paths).mode, "deny");
	const folder = join(paths.stateDir, "sandbox", "projects");
	for (const name of readdirSync(folder)) writeFileSync(join(folder, name), "{");
	const sandbox = Sandbox.open(root, paths);
	assert.equal(sandbox.mode, "ask");
	assert.equal(sandbox.restored.damaged, true);
	assert.equal(sandbox.allows({ access: "write", path: join(other, "x") }), false);
});
