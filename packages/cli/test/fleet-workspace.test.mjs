import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	applyTree,
	chooseFiles,
	diff,
	inspect,
	materialize,
	nodeProgram,
	readTree,
	runCheck,
	sandboxProblem,
	snapshot,
	validateTree,
} from "../dist/fleet/workspace.js";

function temp(t) {
	const dir = mkdtempSync(join(tmpdir(), "fleet-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function repo(t) {
	const cwd = temp(t);
	const git = (...args) => execFileSync("git", args, { cwd });
	git("init", "-q");
	writeFileSync(join(cwd, "tracked"), "original");
	git("add", "tracked");
	writeFileSync(join(cwd, "tracked"), "dirty\n");
	writeFileSync(join(cwd, ".gitignore"), "ignored\n");
	writeFileSync(join(cwd, "ignored"), "local");
	writeFileSync(join(cwd, "extra"), "untracked");
	return cwd;
}

test("rejects ambiguous paths, likely credentials and unsupported text", () => {
	for (const path of [
		"",
		"/x",
		"../x",
		"a/./x",
		"a//b",
		"a\\b",
		"C:/x",
		"x/.GiT/config",
		"x/.env.local",
		".npmrc",
		"id_rsa",
		"key.pem",
		"credentials.json",
		"__proto__",
		"a\nb",
	]) {
		assert.throws(() => validateTree({ [path]: "" }), path);
	}
	for (const value of [null, 1, "\0", "\ud800", "x".repeat(2 ** 21)]) assert.throws(() => validateTree({ x: value }));
	assert.throws(() => validateTree({ a: "", "a/b": "" }));
});

test("the campaign store is neither project input nor a patch target", (t) => {
	const cwd = repo(t);
	writeFileSync(join(cwd, ".multiloop.txt"), "project");
	const base = snapshot(cwd);
	mkdirSync(join(cwd, ".multiloop"));
	const registry = ".multiloop/registry.json";
	writeFileSync(join(cwd, registry), "private");
	assert.deepEqual(snapshot(cwd), base);
	execFileSync("git", ["add", "-f", registry], { cwd });
	assert.deepEqual(snapshot(cwd), base);
	assert.equal(base[".multiloop.txt"], "project");
	for (const path of [registry, ".multiloop", ".multiloop/active/lane/state.json"])
		assert.throws(() => validateTree({ [path]: "proposed" }), /sensitive/);
});

test("private copies expose extra drift and refuse reuse", (t) => {
	const dir = join(temp(t), "copy");
	const tree = { "a/b": "日本語", ".gitignore": "ignored" };
	materialize(dir, tree);
	if (process.platform !== "win32") assert.equal(statSync(dir).mode & 0o077, 0);
	assert.deepEqual(readTree(dir), tree);
	assert.throws(() => materialize(dir, {}));
	writeFileSync(join(dir, "ignored"), "new");
	assert.deepEqual(readTree(dir), { ...tree, ignored: "new" });
});

test("preview and apply only the delta against dirty Git inputs", (t) => {
	const cwd = repo(t);
	const base = snapshot(cwd);
	assert.deepEqual(base, { tracked: "dirty\n", extra: "untracked", ".gitignore": "ignored\n" });
	const next = { tracked: "changed\n", ".gitignore": base[".gitignore"], "nested/new": "new" };
	const patch = diff(base, next);
	assert.match(patch, /@@ .*@@\n-dirty\n\+changed/);
	assert.match(patch, /nested\/new/);
	assert.deepEqual(snapshot(cwd), base);
	if (process.platform !== "linux") {
		assert.throws(() => applyTree(cwd, base, next), /requires Linux/);
		assert.deepEqual(snapshot(cwd), base);
		return;
	}
	applyTree(cwd, base, next);
	assert.deepEqual(snapshot(cwd), next);
	assert.equal(readFileSync(join(cwd, "ignored"), "utf8"), "local");
	assert.throws(() => snapshot(join(cwd, "nested")));
});

test("refuses drift and hidden collisions before any writes", (t) => {
	const cwd = repo(t);
	const base = snapshot(cwd);
	const next = { ...base, tracked: "change" };
	assert.throws(() => applyTree(cwd, base, { ...next, ignored: "overwrite" }));
	writeFileSync(join(cwd, "extra"), "later");
	assert.throws(() => applyTree(cwd, base, next));
	assert.equal(readFileSync(join(cwd, "tracked"), "utf8"), "dirty\n");
	assert.equal(readFileSync(join(cwd, "ignored"), "utf8"), "local");
});

function intercept(method, replacement, run) {
	const original = fs[method];
	try {
		fs[method] = (...args) => replacement(original, ...args);
		syncBuiltinESMExports();
		run();
	} finally {
		fs[method] = original;
		syncBuiltinESMExports();
	}
}

const linux = { skip: process.platform !== "linux" };

test("interrupted staging leaves whole files and only explicit recovery resumes", linux, (t) => {
	const cwd = repo(t);
	const base = snapshot(cwd);
	const next = { ...base, tracked: "first", extra: "second", "nested/new": "third" };
	const file = join(cwd, "tracked");
	chmodSync(file, 0o640);
	const before = statSync(file);
	intercept(
		"writeFileSync",
		(write, fd, text) => {
			if (text !== "second") return write(fd, text);
			write(fd, "sec");
			throw Error("interrupted");
		},
		() => assert.throws(() => applyTree(cwd, base, next), /interrupted/),
	);
	assert.deepEqual(snapshot(cwd), { ...base, tracked: "first" });
	const published = statSync(file);
	assert.notEqual(published.ino, before.ino);
	assert.equal(published.mode & 0o777, 0o640);
	assert.throws(() => applyTree(cwd, base, next));
	applyTree(cwd, base, next, true);
	assert.deepEqual(snapshot(cwd), next);
	applyTree(cwd, base, next, true);
	assert.equal(statSync(file).ino, published.ino);
});

test("recovery preflights additions, deletions, unchanged files and unrelated drift", linux, (t) => {
	const cwd = repo(t);
	const base = snapshot(cwd);
	const next = { tracked: "pending", added: "done", ".gitignore": base[".gitignore"] };
	unlinkSync(join(cwd, "extra"));
	writeFileSync(join(cwd, "added"), "done");
	for (const path of ["added", "extra", "unexpected", ".gitignore"]) {
		const file = join(cwd, path);
		writeFileSync(file, "competing");
		assert.throws(() => applyTree(cwd, base, next, true));
		assert.equal(readFileSync(join(cwd, "tracked"), "utf8"), base.tracked);
		if (Object.hasOwn(next, path)) writeFileSync(file, next[path]);
		else unlinkSync(file);
	}
	assert.throws(() => applyTree(cwd, base, { ...next, ignored: "local" }, true));
	applyTree(cwd, base, next, true);
	assert.deepEqual(snapshot(cwd), next);
});

test("a competing edit during staging survives", linux, (t) => {
	const cwd = repo(t);
	const base = snapshot(cwd);
	intercept(
		"writeFileSync",
		(write, fd, text) => {
			write(fd, text);
			write(join(cwd, "tracked"), "other");
		},
		() => assert.throws(() => applyTree(cwd, base, { ...base, tracked: "candidate" })),
	);
	assert.deepEqual(snapshot(cwd), { ...base, tracked: "other" });
});

test("a competing addition at publication is never overwritten", linux, (t) => {
	const cwd = repo(t);
	const base = snapshot(cwd);
	intercept(
		"linkSync",
		(link, source, destination) => {
			writeFileSync(join(cwd, "added"), "other");
			link(source, destination);
		},
		() => assert.throws(() => applyTree(cwd, base, { ...base, added: "candidate" }), { code: "EEXIST" }),
	);
	assert.deepEqual(snapshot(cwd), { ...base, added: "other" });
});

test("swapping a pinned parent cannot redirect publication or cleanup", linux, (t) => {
	const cwd = repo(t);
	const outside = temp(t);
	const dir = join(cwd, "nested");
	mkdirSync(dir);
	writeFileSync(join(dir, "file"), "old");
	writeFileSync(join(outside, "file"), "old");
	const base = snapshot(cwd);
	intercept(
		"writeFileSync",
		(write, fd, text) => {
			write(fd, text);
			renameSync(dir, join(cwd, "moved"));
			symlinkSync(outside, dir);
		},
		() => assert.throws(() => applyTree(cwd, base, { ...base, "nested/file": "candidate" })),
	);
	for (const path of [outside, join(cwd, "moved")]) {
		assert.deepEqual(readdirSync(path), ["file"]);
		assert.equal(readFileSync(join(path, "file"), "utf8"), "old");
	}
});

test("omits executable, binary and symlink inputs, and rejects linked parents", {
	skip: process.platform === "win32",
}, (t) => {
	const cwd = repo(t);
	const base = snapshot(cwd);
	const path = join(cwd, "tracked");
	chmodSync(path, 0o755);
	assert.throws(() => applyTree(cwd, base, { ...base, tracked: "new" }));
	chmodSync(path, 0o644);
	const omitted = (reason) => {
		const found = inspect(cwd);
		assert.equal(found.files.tracked, undefined);
		assert.deepEqual(found.omitted, [{ path: "tracked", reason }]);
	};
	writeFileSync(path, Buffer.from([255]));
	omitted("binary");
	writeFileSync(path, "-----BEGIN PRIVATE KEY-----");
	omitted("credential");
	writeFileSync(path, "x");
	chmodSync(path, 0o755);
	omitted("executable");
	unlinkSync(path);
	symlinkSync("extra", path);
	omitted("link");
	unlinkSync(path);
	unlinkSync(join(cwd, "ignored"));
	const outside = temp(t);
	symlinkSync(outside, join(cwd, "ignored"));
	const current = snapshot(cwd);
	assert.throws(() => applyTree(cwd, current, { ...current, "ignored/new": "x" }));
	assert.equal(existsSync(join(outside, "new")), false);
});

test("confined checks have private writes, no host files, inherited secrets or network", async (t) => {
	const problem = sandboxProblem();
	const check = (script, ms = 5000, signal = new AbortController().signal) =>
		runCheck({ input: "original" }, ["sh", "-ec", script], ms, signal);
	if (problem) {
		const result = await check("true").catch(() => ({ passed: false }));
		assert.equal(result.passed, false);
		return t.skip(problem);
	}
	const host = join(temp(t), "host");
	writeFileSync(host, "hidden");
	process.env.FLEET_TEST_SECRET = "hidden";
	t.after(() => {
		delete process.env.FLEET_TEST_SECRET;
	});
	const result =
		await check(`test ! -e '${host.replaceAll("'", "'\\''")}'; test ! -e /etc/passwd; test ! -e /proc/1/root; test -z "$FLEET_TEST_SECRET"
		test "$(cat input)" = original; echo changed >input; touch /tmp/marker
		node -e 'if (Object.keys(require("os").networkInterfaces()).some(name => name !== "lo")) process.exit(1)'; echo done`);
	assert.equal(result.passed, true, result.output);
	assert.match(result.output, /done/);
	assert.equal((await check('test ! -e /tmp/marker; test "$(cat input)" = original')).passed, true);
	assert.equal((await check("exit 4")).passed, false);
	const flood = await check("yes");
	assert.equal(flood.passed, false);
	assert.ok(flood.output.length < 100000);
	assert.match((await check("sleep 10", 100)).output, /timed out/);
	assert.match((await check("sleep 10", 5000, AbortSignal.timeout(100))).output, /cancelled/);
});

test("checks can run Node wherever it is installed", { skip: sandboxProblem() ?? false }, async (t) => {
	const bin = temp(t);
	const shim = temp(t);
	// Version managers put a script named node ahead of the program.
	writeFileSync(join(shim, "node"), "#!/bin/sh\nexit 9\n", { mode: 0o755 });
	fs.copyFileSync(process.execPath, join(bin, "node"));
	chmodSync(join(bin, "node"), 0o755);
	assert.equal(nodeProgram(`${shim}:${bin}`), fs.realpathSync(join(bin, "node")));
	const result = await runCheck({ "a.txt": "x" }, ["node", "-p", "1+1"], 20000, new AbortController().signal);
	assert.equal(result.passed, true, result.output);
	assert.match(result.output, /^2/);
	const visible = await runCheck({ "a.txt": "x" }, ["ls", "/opt/fleet"], 20000, new AbortController().signal);
	assert.equal(visible.output.trim(), "node");
});

test("file choices accept paths, folders and patterns, and name what cannot be sent", () => {
	const files = { "README.md": "", "src/a.ts": "", "src/deep/b.ts": "", "src/deep/c.md": "" };
	const omitted = [{ path: "logo.png", reason: "binary" }];
	const choose = (...patterns) => chooseFiles(files, omitted, patterns);
	assert.deepEqual(choose("README.md"), ["README.md"]);
	assert.deepEqual(choose("./src/"), ["src/a.ts", "src/deep/b.ts", "src/deep/c.md"]);
	assert.deepEqual(choose("src/*.ts"), ["src/a.ts"]);
	assert.deepEqual(choose("**/*.ts", "README.md"), ["README.md", "src/a.ts", "src/deep/b.ts"]);
	assert.equal(choose(".").length, 4);
	assert.throws(
		() => choose("src/a"),
		(e) => e.pattern === "src/a" && !e.omitted,
	);
	assert.throws(
		() => choose("logo.png"),
		(e) => e.omitted.reason === "binary",
	);
});

test("a project with scripts, links and images still starts, and applying leaves them alone", {
	skip: process.platform === "win32",
}, (t) => {
	const cwd = repo(t);
	writeFileSync(join(cwd, "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
	writeFileSync(join(cwd, "logo.png"), Buffer.from([137, 80, 0, 255]));
	symlinkSync("tracked", join(cwd, "alias"));
	execFileSync("git", ["add", "run.sh", "logo.png", "alias"], { cwd });
	const { files, omitted } = inspect(cwd);
	assert.deepEqual(omitted, [
		{ path: "alias", reason: "link" },
		{ path: "logo.png", reason: "binary" },
		{ path: "run.sh", reason: "executable" },
	]);
	applyTree(cwd, files, { ...files, extra: "changed" });
	assert.equal(readFileSync(join(cwd, "extra"), "utf8"), "changed");
	assert.equal(statSync(join(cwd, "run.sh")).mode & 0o777, 0o755);
	assert.equal(fs.readlinkSync(join(cwd, "alias")), "tracked");
});
