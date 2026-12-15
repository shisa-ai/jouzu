import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	watch,
	writeFileSync,
} from "node:fs";
import fs, { open } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveJouzuPaths } from "../dist/paths.js";
import { stageTracked } from "../dist/sandbox/git-stage.js";
import { sandboxSession } from "../dist/sandbox/pi.js";
import { openRestricted } from "../dist/sandbox/restricted.js";

const linux = process.platform === "linux";
async function setup(t) {
	const base = mkdtempSync("/tmp/jz-restricted-");
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const root = join(base, "project");
	mkdirSync(root);
	const paths = resolveJouzuPaths({ homeOverride: join(base, "state") });
	writeFileSync(join(base, "outside"), "sentinel");
	mkdirSync(join(root, ".git"));
	writeFileSync(join(root, ".env"), "private");
	symlinkSync(base, join(root, "link"));
	linkSync(join(base, "outside"), join(root, "alias"));
	const view = await openRestricted(root, paths);
	t.after(() => view.close());
	return { view, paths, root, base };
}
const probe = spawnSync("/usr/bin/bwrap", [
	"--unshare-all",
	"--unshare-user",
	"--disable-userns",
	"--ro-bind",
	"/usr",
	"/usr",
	"--symlink",
	"usr/lib",
	"/lib",
	"--symlink",
	"usr/lib64",
	"/lib64",
	"--",
	"/usr/bin/true",
]);
test("restricted workspace refuses an unavailable backend", { skip: !linux }, async (t) => {
	const calls = [];
	const spawn = childProcess.spawn;
	const blocked = t.mock.method(childProcess, "spawn", (executable, ...args) => {
		if (executable === "/usr/bin/bash") return spawn(executable, ...args);
		calls.push(executable);
		throw new Error("unavailable");
	});
	syncBuiltinESMExports();
	try {
		await assert.rejects(setup(t), /SANDBOX_BACKEND_UNAVAILABLE/);
		assert.deepEqual(calls, ["/usr/bin/bwrap"]);
	} finally {
		blocked.mock.restore();
		syncBuiltinESMExports();
	}
});
test("restricted startup rejects missing checks, a host network namespace and writable inputs before copying data", {
	skip: !linux,
}, async (t) => {
	const spawn = childProcess.spawn;
	for (const mode of ["noop", "host-network", "writable"]) {
		if (mode === "writable" && probe.status !== 0) continue;
		let checked = false;
		const stub = t.mock.method(childProcess, "spawn", (exe, args, options) => {
			if (exe !== "/usr/bin/bwrap") return spawn(exe, args, options);
			const source = args.indexOf("/src");
			assert.ok(source > 1);
			assert.deepEqual(readdirSync(args[source - 1]), []);
			checked = true;
			if (mode === "noop") return spawn("/usr/bin/true", [], options);
			if (mode === "host-network")
				return spawn(
					"/usr/bin/printf",
					["%s\\n", "mnt:[0]", "user:[0]", "pid:[0]", readlinkSync("/proc/self/ns/net"), "ipc:[0]"],
					options,
				);
			const degraded = [...args];
			degraded[source - 2] = "--bind";
			return spawn(exe, degraded, options);
		});
		syncBuiltinESMExports();
		try {
			await assert.rejects(setup(t), /SANDBOX_BACKEND_UNAVAILABLE/);
			assert.equal(checked, true);
		} finally {
			stub.mock.restore();
			syncBuiltinESMExports();
		}
	}
});
test("optional public proxy rejects loopback through the real sandbox bridge", {
	skip:
		!linux || probe.status !== 0 || !existsSync("/usr/bin/socat") || !existsSync("/etc/ssl/certs/ca-certificates.crt"),
}, async (t) => {
	const initial = process.env.JOUZU_SANDBOX_NETWORK;
	try {
		process.env.JOUZU_SANDBOX_NETWORK = "public-443";
		const { view, paths } = await setup(t);
		const session = await sandboxSession(view, paths);
		t.after(() => session.dispose());
		const call = async (name, input) =>
			(await session.agent.state.tools.find((tool) => tool.name === name).execute("id", input)).content[0].text;
		const offline = {
			network: "off",
			command: 'test ! -e /connect.sock && test -z "$HTTPS_PROXY$https_proxy" && echo offline',
		};
		assert.equal(await call("workspace_shell", offline), "offline\n");
		const { id } = JSON.parse(await call("workspace_job", { action: "start", ...offline }));
		assert.equal(JSON.parse(await call("workspace_job", { action: "wait", id })).output, "offline\n");
		assert.equal(await call("workspace_shell", { command: "test -S /connect.sock && echo online" }), "online\n");
		const audit = join(paths.stateDir, "sandbox", "audit");
		const modes = readdirSync(audit)
			.map((file) => JSON.parse(readFileSync(join(audit, file), "utf8")))
			.filter((r) => r.tool === "workspace_shell")
			.map((r) => r.network)
			.sort();
		assert.deepEqual(modes, ["off", "off", "public-443"]);
		const result = await view.shell(
			`exec 5<>/dev/tcp/127.0.0.1/8181; printf 'CONNECT 127.0.0.1:443 HTTP/1.1\\r\\nHost: fixture\\r\\n\\r\\n' >&5; head -1 <&5`,
		);
		assert.match(result, /403 Forbidden/);
	} finally {
		if (initial === undefined) delete process.env.JOUZU_SANDBOX_NETWORK;
		else process.env.JOUZU_SANDBOX_NETWORK = initial;
	}
});
test("restricted process limits match status, reject invalid timeouts and stop descendants on deadline", {
	skip: !linux || probe.status !== 0,
	timeout: 15000,
}, async (t) => {
	const { view, root, paths } = await setup(t);
	assert.equal(view.limits.timeoutSeconds, 120);
	await assert.rejects(view.shell("echo forbidden", undefined, "public-443"), /SANDBOX_INVALID_NETWORK/);
	const prior = process.env.JOUZU_SANDBOX_TIMEOUT;
	let short;
	try {
		for (const value of ["", "0", "-1", "1.5", "100ms", "3601", "Infinity"]) {
			process.env.JOUZU_SANDBOX_TIMEOUT = value;
			await assert.rejects(openRestricted(root, paths), /SANDBOX_INVALID_TIMEOUT/);
		}
		process.env.JOUZU_SANDBOX_TIMEOUT = "1";
		short = await openRestricted(root, paths);
	} finally {
		if (prior === undefined) delete process.env.JOUZU_SANDBOX_TIMEOUT;
		else process.env.JOUZU_SANDBOX_TIMEOUT = prior;
	}
	t.after(() => short.close());
	const { permissions } = await import("../dist/sandbox/permissions.js");
	assert.notEqual(permissions(short, paths).policy, permissions(view, paths).policy);
	assert.equal(short.limits.timeoutSeconds, 1);
	await assert.rejects(short.shell("sleep 30 & wait"), /SANDBOX_TIMEOUT/);
	assert.equal(await short.shell("echo ready"), "ready\n");
	const status = spawnSync(
		process.execPath,
		[fileURLToPath(new URL("../dist/cli.js", import.meta.url)), "--sandbox-status"],
		{
			cwd: root,
			env: {
				JOUZU_SANDBOX: "restricted",
				JOUZU_SANDBOX_TIMEOUT: "1",
				JOUZU_HOME: paths.configDir,
				PATH: process.env.PATH,
			},
			encoding: "utf8",
			timeout: 5000,
		},
	);
	assert.equal(status.status, 0, status.stderr);
	assert.deepEqual(JSON.parse(status.stdout).limits, short.limits);
	const session = await sandboxSession(short, paths);
	t.after(() => session.dispose());
	assert.deepEqual(JSON.parse(status.stdout).tools, session.getCallableToolNames().sort());
	assert.deepEqual(JSON.parse(status.stdout).reviewerTools, []);
	const result = await view.shell(
		'ulimit -H -u; ulimit -H -v; ulimit -H -n; ulimit -H -c; stat -f -c "%b %S" /tmp /work',
	);
	const [tasks, virtualKiB, files, core, tmp, work] = result.trim().split("\n");
	assert.equal(Number(tasks), view.limits.tasksPerUser);
	assert.equal(Number(virtualKiB) * 1024, view.limits.addressSpaceBytes);
	assert.equal(Number(files), view.limits.openFiles);
	assert.equal(Number(core), 0);
	const size = (pair) =>
		pair
			.split(" ")
			.map(Number)
			.reduce((a, b) => a * b);
	assert.equal(size(tmp), view.limits.tmpBytes);
	assert.equal(size(work), view.limits.workBytes);
	assert.equal(
		await view.shell(`truncate -s ${view.limits.fileBytes} at-limit && stat -c %s at-limit`),
		`${view.limits.fileBytes}\n`,
	);
	await assert.rejects(view.shell(`truncate -s ${view.limits.fileBytes + 1} too-large`), /SANDBOX_EXIT_/);
});
test("a missing cleanup guard stops launch before staging project data", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	let directory;
	const stub = t.mock.method(childProcess, "spawn", (exe, _args, options) => {
		assert.equal(exe, "/usr/bin/bash");
		directory = options.cwd;
		throw new Error("unavailable");
	});
	syncBuiltinESMExports();
	try {
		await assert.rejects(setup(t), /SANDBOX_BACKEND_UNAVAILABLE/);
		assert.match(directory, /^\/tmp\/jz-source-/);
		assert.equal(existsSync(directory), false);
	} finally {
		stub.mock.restore();
		syncBuiltinESMExports();
	}
});
test("abrupt host exit removes only its own filtered copy", {
	skip: !linux || probe.status !== 0,
	timeout: 15000,
}, async (t) => {
	const { root, base } = await setup(t);
	writeFileSync(join(root, "note"), "private");
	const script = `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
 const spawn=cp.spawn;cp.spawn=(exe,args,options)=>{const child=spawn(exe,args,options);if(exe==='/usr/bin/bwrap'&&args.at(-1).includes('echo ready'))child.stdout.once('data',()=>process.send(args[args.indexOf('/src')-1]));return child;};syncBuiltinESMExports();
 const {openRestricted}=await import(${JSON.stringify(new URL("../dist/sandbox/restricted.js", import.meta.url).href)});
 const {resolveJouzuPaths}=await import(${JSON.stringify(new URL("../dist/paths.js", import.meta.url).href)});
 const view=await openRestricted(process.cwd(),resolveJouzuPaths({homeOverride:process.env.JOUZU_HOME}));await view.shell('test -f note && echo ready && sleep 30');`;
	const child = childProcess.spawn(process.execPath, ["--input-type=module", "-e", script], {
		cwd: root,
		env: { PATH: process.env.PATH, JOUZU_HOME: join(base, "state") },
		stdio: ["ignore", "ignore", "inherit", "ipc"],
	});
	t.after(() => child.kill("SIGKILL"));
	const source = await new Promise((resolve, reject) => {
		child.once("message", resolve);
		child.once("error", reject);
		child.once("exit", () => reject(new Error("premature exit")));
	});
	assert.match(source, /^\/tmp\/jz-source-[a-zA-Z0-9]+\/project$/);
	assert.equal(readFileSync(join(source, "note"), "utf8"), "private");
	const dir = join(source, "..");
	const sibling = mkdtempSync("/tmp/jz-source-");
	t.after(() => rmSync(sibling, { recursive: true, force: true }));
	writeFileSync(join(sibling, "other"), "keep");
	const removed = new Promise((resolve) => {
		const watcher = watch(dir, () => {
			if (!existsSync(dir)) resolve();
		});
		t.after(() => watcher.close());
	});
	child.kill("SIGKILL");
	await removed;
	assert.equal(readFileSync(join(sibling, "other"), "utf8"), "keep");
	assert.equal(readFileSync(join(root, "note"), "utf8"), "private");
});

test("cancellation stops startup helpers holding launcher pipes before namespace setup", {
	skip: !linux || probe.status !== 0,
	timeout: 10000,
}, async (t) => {
	const { view } = await setup(t);
	const spawn = childProcess.spawn;
	const controller = new AbortController();
	const stub = t.mock.method(childProcess, "spawn", (_exe, _args, options) => {
		if (_exe !== "/usr/bin/bwrap") return spawn(_exe, _args, options);
		assert.equal(options.detached, true);
		const child = spawn("/bin/bash", ["-c", "sleep 20 & echo ready; wait"], options);
		child.stdout.once("data", () => controller.abort());
		return child;
	});
	syncBuiltinESMExports();
	try {
		await assert.rejects(view.shell("true", controller.signal), /SANDBOX_CANCELLED/);
	} finally {
		stub.mock.restore();
		syncBuiltinESMExports();
	}
});
test("closing a restricted session cancels running shells and drains staging before returning", {
	skip: !linux || probe.status !== 0,
	timeout: 10000,
}, async (t) => {
	const { view } = await setup(t);
	const spawn = childProcess.spawn;
	let ready;
	const started = new Promise((resolve) => {
		ready = resolve;
	});
	const directories = [];
	const stub = t.mock.method(childProcess, "spawn", (exe, args, options) => {
		const child = spawn(exe, args, options);
		if (exe !== "/usr/bin/bwrap") return child;
		directories.push(join(args[args.indexOf("/src") - 1], ".."));
		child.stdout.once("data", () => ready());
		return child;
	});
	syncBuiltinESMExports();
	try {
		const running = assert.rejects(view.shell("sleep 30 & echo ready; wait"), /SANDBOX_CANCELLED/);
		await started;
		const copying = assert.rejects(view.shell("sleep 30"), /SANDBOX_CANCELLED/);
		await Promise.all([view.close(), view.close()]);
		assert.equal(directories.length, 1);
		assert.equal(existsSync(directories[0]), false);
		await Promise.all([running, copying]);
		await assert.rejects(view.shell("true"), /SANDBOX_CLOSED/);
		await assert.rejects(view.write("after", "no"), /SANDBOX/);
	} finally {
		stub.mock.restore();
		syncBuiltinESMExports();
	}
});

test("linked worktrees allow project edits but keep both Git indexes outside the sandbox", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const base = mkdtempSync("/tmp/jz-linked-");
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const paths = resolveJouzuPaths({ homeOverride: join(base, "state") });
	const main = join(base, "repos/main"),
		linked = join(base, "repos/linked");
	mkdirSync(main, { recursive: true });
	const git = (cwd, ...args) =>
		childProcess
			.execFileSync("/usr/bin/git", args, {
				cwd,
				encoding: "utf8",
				env: { PATH: "/usr/bin", HOME: base, GIT_CONFIG_NOSYSTEM: "1" },
			})
			.trim();
	git(main, "init", "-q", "-b", "main");
	writeFileSync(join(main, "tracked"), "base\n");
	git(main, "add", "tracked");
	git(main, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "base");
	git(main, "worktree", "add", "-qb", "linked", linked);
	const files = [
		join(main, ".git/index"),
		join(linked, ".git"),
		join(git(linked, "rev-parse", "--absolute-git-dir"), "index"),
	];
	const snapshot = () => files.map((file) => readFileSync(file));
	const original = snapshot();
	const before = git(linked, "rev-parse", ":tracked");
	const prior = process.env.JOUZU_SANDBOX_GIT;
	try {
		process.env.JOUZU_SANDBOX_GIT = "stage";
		for (const profile of ["restricted", "workspace"]) {
			const view = await openRestricted(linked, paths, profile);
			try {
				await view.write("tracked", `${profile}\n`);
				assert.equal(await view.shell("test ! -e .git && cat tracked", undefined, "off"), `${profile}\n`);
				const after = git(linked, "hash-object", "tracked");
				await assert.rejects(view.read(".git"), /SANDBOX_PATH_DENIED/);
				await assert.rejects(view.write(".git", "replacement"), /SANDBOX_PATH_DENIED/);
				await assert.rejects(view.gitDiff("tracked"), /SANDBOX_PATH_DENIED/);
				await assert.rejects(view.gitStage("tracked", before, after), /SANDBOX_PATH_DENIED/);
				assert.deepEqual(snapshot(), original);
			} finally {
				await view.close();
			}
		}
	} finally {
		if (prior === undefined) delete process.env.JOUZU_SANDBOX_GIT;
		else process.env.JOUZU_SANDBOX_GIT = prior;
	}
});

test("Git review uses literal files and ignores repository configuration", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { root, paths, view } = await setup(t);
	assert.equal(view.gitDiff, undefined);
	const git = (...args) => {
		const result = spawnSync("/usr/bin/git", args, {
			cwd: root,
			env: { PATH: "/usr/bin", HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
		});
		assert.equal(result.status, 0, String(result.stderr));
	};
	git("init");
	const name = ":(glob)*";
	writeFileSync(join(root, name), "before\n");
	writeFileSync(join(root, "other"), "private\n");
	mkdirSync(join(root, "folder"));
	writeFileSync(join(root, "folder", ".env"), "private");
	git("--literal-pathspecs", "add", "--", name, "other", "folder/.env");
	rmSync(join(root, "folder"), { recursive: true });
	writeFileSync(join(root, "folder"), "replacement");
	git("config", "diff.external", "false");
	git("config", "core.fsmonitor", "false");
	const prior = process.env.JOUZU_SANDBOX_GIT;
	let review;
	try {
		process.env.JOUZU_SANDBOX_GIT = "diff";
		review = await openRestricted(root, paths);
	} finally {
		if (prior === undefined) delete process.env.JOUZU_SANDBOX_GIT;
		else process.env.JOUZU_SANDBOX_GIT = prior;
	}
	t.after(() => review.close());
	const session = await sandboxSession(review, paths);
	t.after(() => session.dispose());
	const tool = session.agent.state.tools.find((tool) => tool.name === "workspace_diff");
	const diff = async (path) => (await tool.execute("id", { path })).content[0].text;
	const index = readFileSync(join(root, ".git/index"));
	await review.write(name, "after\n");
	await review.write("other", "other change\n");
	const output = await diff(name);
	assert.match(output, /-before\n\+after/);
	assert.doesNotMatch(output, /private|other change/);
	assert.deepEqual(readFileSync(join(root, ".git/index")), index);
	for (const path of ["folder", ".env", ".git/config", "../outside", "link/outside", "alias", "."])
		await assert.rejects(diff(path), /SANDBOX/);
	assert.equal(await review.shell("test ! -e .git && test ! -e /repo"), "");
});
test("staging rejects oversized output before publishing the object or index", { skip: !linux }, async (t) => {
	const root = mkdtempSync("/tmp/jz-index-");
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "objects"));
	writeFileSync(join(root, "index"), "original");
	writeFileSync(join(root, "file"), "edit");
	const after = createHash("sha1").update("blob 4\0edit").digest("hex");
	const body = Buffer.alloc(768 * 1024 + 1 - 20);
	body.write("DIRC");
	const output = Buffer.concat([body, createHash("sha1").update(body).digest()]).toString("base64");
	const handles = [];
	try {
		for (const path of [".", "index", "objects", "file"]) handles.push(await open(join(root, path), "r"));
		await assert.rejects(
			stageTracked(...handles, { before: "1".repeat(40), after }, async () => output),
			/SANDBOX_PATH_DENIED/,
		);
		assert.equal(readFileSync(join(root, "index"), "utf8"), "original");
		assert.equal(existsSync(join(root, "index.lock")), false);
		assert.equal(existsSync(join(root, "objects", after.slice(0, 2))), false);
	} finally {
		await Promise.all(handles.map((handle) => handle.close()));
	}
});
test("staging requires reviewed file and index revisions and respects Git locks", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { root, paths } = await setup(t);
	const git = (...args) => {
		const result = spawnSync("/usr/bin/git", args, {
			cwd: root,
			env: { PATH: "/usr/bin", HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		});
		assert.equal(result.status, 0, result.stderr);
		return result.stdout;
	};
	git("init");
	const name = "source with spaces";
	writeFileSync(join(root, name), "old\n");
	writeFileSync(join(root, "other"), "keep\n");
	git("add", "--", name, "other");
	const prior = process.env.JOUZU_SANDBOX_GIT;
	let stageView;
	try {
		process.env.JOUZU_SANDBOX_GIT = "stage";
		stageView = await openRestricted(root, paths);
	} finally {
		if (prior === undefined) delete process.env.JOUZU_SANDBOX_GIT;
		else process.env.JOUZU_SANDBOX_GIT = prior;
	}
	t.after(() => stageView.close());
	const session = await sandboxSession(stageView, paths);
	t.after(() => session.dispose());
	const tool = session.agent.state.tools.find((tool) => tool.name === "workspace_stage");
	await stageView.write(name, "updated\n");
	const diff = await stageView.gitDiff(name);
	const [, before, after] = diff.match(/^index ([a-f0-9]{40})\.\.([a-f0-9]{40})/m);
	const stage = () => tool.execute("stage", { path: name, before, after });
	await stageView.write(name, "newer\n");
	await assert.rejects(stage(), /SANDBOX/);
	await stageView.write(name, "updated\n");
	const lock = join(root, ".git/index.lock");
	writeFileSync(lock, "busy");
	await assert.rejects(stage(), /SANDBOX/);
	assert.equal(readFileSync(lock, "utf8"), "busy");
	rmSync(lock);
	const bucket = join(root, ".git/objects", after.slice(0, 2));
	mkdirSync(bucket, { recursive: true });
	const object = join(bucket, after.slice(2));
	writeFileSync(object, "damaged");
	await assert.rejects(stage(), /SANDBOX/);
	assert.equal(readFileSync(object, "utf8"), "damaged");
	rmSync(object);
	assert.equal(git("show", `:${name}`), "old\n");
	await stage();
	assert.equal(git("show", `:${name}`), "updated\n");
	assert.equal(git("show", ":other"), "keep\n");
	assert.equal(existsSync(lock), false);
	await assert.rejects(stage(), /SANDBOX/);
	assert.equal(existsSync(lock), false);
	await stageView.write(name, "old\n");
	await stageView.gitStage(name, after, before);
	assert.equal(git("show", `:${name}`), "old\n");
});
test("restricted sessions refuse tools that disagree with launch permissions", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { view, paths } = await setup(t);
	const unexpected = async () => assert.fail("unexpected tool executed");
	for (const change of [
		{ gitStage: unexpected },
		{ gitCommit: unexpected },
		{ gitDiff: unexpected },
		{ mcp: unexpected },
		{ git: "diff" },
		{ mcpDigest: "configured" },
	]) {
		await assert.rejects(sandboxSession({ ...view, ...change }, paths), /SANDBOX_TOOL_MISMATCH/);
	}
});
test("foreground shell saves only successful UTF-8 stdout to a checked destination", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { view, root, paths } = await setup(t);
	const session = await sandboxSession(view, paths);
	t.after(() => session.dispose());
	const shell = session.agent.state.tools.find((tool) => tool.name === "workspace_shell");
	const save = (command, stdoutPath = "generated", signal) => shell.execute("id", { command, stdoutPath }, signal);
	const result = await save("echo warning >&2; echo generated; echo scratch > scratch");
	assert.deepEqual(JSON.parse(result.content[0].text), {
		written: "generated",
		bytes: Buffer.byteLength("generated\n"),
	});
	const audit = join(paths.stateDir, "sandbox", "audit");
	const receipt = JSON.parse(readFileSync(join(audit, readdirSync(audit)[0]), "utf8"));
	assert.match(receipt.stdoutTarget, /^[a-f0-9]{64}$/);
	assert.doesNotMatch(JSON.stringify(receipt), /generated|warning/);
	assert.equal(await view.read("generated"), "generated\n");
	assert.equal(existsSync(join(root, "scratch")), false);
	await save("tr a-z A-Z < generated");
	assert.equal(await view.read("generated"), "GENERATED\n");
	for (const command of ["echo partial; exit 1", "printf '\\377'", "printf '\\0'", "yes"])
		await assert.rejects(save(command), /SANDBOX/);
	await assert.rejects(save("echo cancelled", "generated", AbortSignal.abort()), /SANDBOX/);
	assert.equal(await view.read("generated"), "GENERATED\n");
	for (const path of [".env", "AGENTS.md", "link/outside", "alias", "../outside"])
		await assert.rejects(save("echo no", path), /SANDBOX_PATH_DENIED/);
	const spawn = childProcess.spawn;
	const stub = t.mock.method(childProcess, "spawn", (exe, ...args) => {
		if (exe === "/usr/bin/bwrap") writeFileSync(join(root, "generated"), "concurrent");
		return spawn(exe, ...args);
	});
	syncBuiltinESMExports();
	try {
		await assert.rejects(save("echo stale"), /SANDBOX_PATH_DENIED/);
		rmSync(join(root, "generated"));
		await assert.rejects(save("echo new"), /SANDBOX_PATH_DENIED/);
	} finally {
		stub.mock.restore();
		syncBuiltinESMExports();
	}
	assert.equal(await view.read("generated"), "concurrent");
});
test("workspace defaults to parent reads and a public proxy, with independent offline and read overrides", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { root, paths, base } = await setup(t);
	const group = join(root, "repos"),
		project = join(group, "app"),
		lib = join(group, "library");
	mkdirSync(project, { recursive: true });
	mkdirSync(lib);
	writeFileSync(join(lib, "note"), "reference");
	writeFileSync(join(lib, ".env"), "secret");
	const status = (cwd, extra = {}) =>
		spawnSync(process.execPath, [fileURLToPath(new URL("../dist/cli.js", import.meta.url)), "--sandbox-status"], {
			cwd,
			env: { PATH: process.env.PATH, HOME: base, JOUZU_HOME: paths.configDir, JOUZU_SANDBOX: "workspace", ...extra },
			encoding: "utf8",
			timeout: 10000,
		});
	const offline = { JOUZU_SANDBOX_NETWORK: "off" };
	const result = status(project, offline);
	assert.equal(result.status, 0, result.stderr);
	const info = JSON.parse(result.stdout);
	assert.equal(info.profile, "workspace");
	assert.equal(info.network, false);
	assert.deepEqual(info.readRoots, [group]);
	assert.equal(info.root, project);
	assert.equal(status(root, offline).status, 1);
	chmodSync(group, 0o777);
	assert.match(status(project, offline).stderr, /SANDBOX_PATH_DENIED/);
	chmodSync(group, 0o700);
	assert.equal(status(root, { ...offline, JOUZU_SANDBOX_READ_ROOTS: "[]" }).status, 0);
	const limited = JSON.parse(status(project, { ...offline, JOUZU_SANDBOX_READ_ROOTS: JSON.stringify([lib]) }).stdout);
	assert.deepEqual(limited.readRoots, [lib]);
	const narrow = JSON.parse(status(project, { ...offline, JOUZU_SANDBOX_READ_ROOTS: "[]" }).stdout);
	assert.deepEqual(narrow.readRoots, []);
	const strict = JSON.parse(status(project, { ...offline, JOUZU_SANDBOX: "restricted" }).stdout);
	assert.notEqual(strict.policy, narrow.policy);
	if (existsSync("/usr/bin/socat") && existsSync("/etc/ssl/certs/ca-certificates.crt")) {
		const online = status(project);
		assert.equal(online.status, 0, online.stderr);
		assert.equal(JSON.parse(online.stdout).network, "public-443");
	}
	const prior = process.env.JOUZU_SANDBOX_NETWORK;
	let view;
	try {
		process.env.JOUZU_SANDBOX_NETWORK = "off";
		view = await openRestricted(project, paths, "workspace");
	} finally {
		if (prior === undefined) delete process.env.JOUZU_SANDBOX_NETWORK;
		else process.env.JOUZU_SANDBOX_NETWORK = prior;
	}
	t.after(() => view.close());
	const session = await sandboxSession(view, paths);
	t.after(() => session.dispose());
	const read = async (path) =>
		(await session.agent.state.tools.find((tool) => tool.name === "inspect_read").execute("id", { path })).content[0]
			.text;
	assert.equal(await read(join(lib, "note")), "reference");
	const { permissions } = await import("../dist/sandbox/permissions.js");
	const access = permissions(view, paths);
	assert.equal(access.policy, info.policy);
	const grant = await access.grant("project", join(lib, "note"));
	assert.equal(grant.profile, "workspace");
	assert.throws(() => access.revoke(grant.id, "restricted"), /SANDBOX_PATH_DENIED/);
	access.revoke(grant.id);
	await assert.rejects(read(join(lib, ".env")), /SANDBOX/);
	await assert.rejects(view.write(join(lib, "note"), "changed"), /SANDBOX/);
	await view.write("note", "project");
	assert.equal(await view.shell("test ! -e ../library && cat note"), "project");
	renameSync(project, join(group, "moved"));
	mkdirSync(project);
	writeFileSync(join(project, "note"), "replacement");
	assert.equal(await read(join(project, "note")), "project");
});
test("extra read roots are pinned, policy-bound and limited to parent file tools", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { root, paths, base, view: plain } = await setup(t);
	const roots = ["library", "資料"].map((name) => join(base, name));
	for (const dir of roots) {
		mkdirSync(dir);
		writeFileSync(join(dir, "note"), "original");
		writeFileSync(join(dir, ".env"), "secret");
		symlinkSync(join(base, "outside"), join(dir, "link"));
	}
	const previous = process.env.JOUZU_SANDBOX_READ_ROOTS;
	async function open(inputs) {
		try {
			process.env.JOUZU_SANDBOX_READ_ROOTS = JSON.stringify(inputs);
			return await openRestricted(root, paths);
		} finally {
			if (previous === undefined) delete process.env.JOUZU_SANDBOX_READ_ROOTS;
			else process.env.JOUZU_SANDBOX_READ_ROOTS = previous;
		}
	}
	for (const invalid of [
		null,
		[],
		["."],
		[root],
		[base],
		[paths.stateDir],
		[roots[0], roots[0]],
		[roots[0], join(roots[0], "link")],
	])
		await assert.rejects(open(invalid), /SANDBOX/);
	const status = spawnSync(
		process.execPath,
		[fileURLToPath(new URL("../dist/cli.js", import.meta.url)), "--sandbox-status"],
		{
			cwd: root,
			env: {
				PATH: process.env.PATH,
				JOUZU_HOME: paths.configDir,
				JOUZU_SANDBOX: "restricted",
				JOUZU_SANDBOX_READ_ROOTS: JSON.stringify(roots),
			},
			encoding: "utf8",
			timeout: 10000,
		},
	);
	assert.equal(status.status, 0, status.stderr);
	assert.deepEqual(JSON.parse(status.stdout).readRoots, roots);
	const view = await open(roots);
	t.after(() => view.close());
	const session = await sandboxSession(view, paths);
	t.after(() => session.dispose());
	const call = async (name, path) =>
		(await session.agent.state.tools.find((tool) => tool.name === name).execute("test", { path })).content[0].text;
	for (const dir of roots) {
		assert.deepEqual(JSON.parse(await call("inspect_list", dir)), ["note"]);
		assert.equal(await call("inspect_read", join(dir, "note")), "original");
		for (const file of [".env", "link", "../outside"])
			await assert.rejects(call("inspect_read", join(dir, file)), /SANDBOX/);
		await assert.rejects(view.write(join(dir, "note"), "changed"), /SANDBOX/);
		await assert.rejects(view.read(join(dir, "note")), /SANDBOX/);
	}
	assert.equal(await view.shell(`test ! -e /shared && test ! -e ${roots[0]} && test ! -e library`), "");
	renameSync(roots[0], `${roots[0]}-old`);
	mkdirSync(roots[0]);
	writeFileSync(join(roots[0], "note"), "replacement");
	assert.equal(await call("inspect_read", join(roots[0], "note")), "original");
	const { permissions } = await import("../dist/sandbox/permissions.js");
	const policy = permissions(view, paths).policy;
	assert.notEqual(policy, permissions(plain, paths).policy);
	const replacement = await open(roots);
	t.after(() => replacement.close());
	assert.notEqual(policy, permissions(replacement, paths).policy);
});
test("shared inputs stay pinned, filtered, read-only and separate from the project", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { root, paths, base, view: plain } = await setup(t);
	const shared = join(base, "shared");
	mkdirSync(shared);
	writeFileSync(join(shared, "data"), "original");
	writeFileSync(join(shared, ".env"), "secret");
	mkdirSync(join(shared, ".mozilla"));
	writeFileSync(join(shared, ".mozilla", "profile"), "fixture");
	writeFileSync(join(shared, ".BASH_HISTORY"), "fixture");
	writeFileSync(join(root, "credentials.toml"), "fixture");
	writeFileSync(join(root, "history.ts"), "ordinary");
	symlinkSync(join(base, "outside"), join(shared, "link"));
	linkSync(join(base, "outside"), join(shared, "alias"));
	symlinkSync(shared, join(base, "redirect"));
	const previous = process.env.JOUZU_SANDBOX_SHARED;
	async function open(path) {
		try {
			process.env.JOUZU_SANDBOX_SHARED = path;
			return await openRestricted(root, paths);
		} finally {
			if (previous === undefined) delete process.env.JOUZU_SANDBOX_SHARED;
			else process.env.JOUZU_SANDBOX_SHARED = previous;
		}
	}
	for (const path of [root, base, paths.stateDir, "../shared", join(base, "redirect")])
		await assert.rejects(open(path), /SANDBOX/);
	const view = await open(shared);
	t.after(() => view.close());
	const session = await sandboxSession(view, paths);
	t.after(() => session.dispose());
	const call = async (name, path) =>
		(await session.agent.state.tools.find((tool) => tool.name === name).execute("shared", { path, source: "shared" }))
			.content[0].text;
	assert.equal(await plain.shell("test ! -e /shared"), "");
	assert.equal(await call("inspect_read", "data"), "original");
	assert.deepEqual(JSON.parse(await call("inspect_list", ".")), ["data"]);
	await assert.rejects(view.write("credentials.toml", "changed"), /SANDBOX_PATH_DENIED/);
	assert.equal(
		await view.shell(
			"test ! -e credentials.toml && test ! -e /shared/.mozilla && test ! -e /shared/.BASH_HISTORY && cat history.ts",
		),
		"ordinary",
	);
	for (const path of [".env", ".BASH_HISTORY", ".mozilla/profile", "link", "alias", "../outside", join(root, "file")])
		await assert.rejects(call("inspect_read", path), /SANDBOX/);
	await assert.rejects(view.write(join(shared, "data"), "changed"), /SANDBOX/);
	renameSync(shared, `${shared}-old`);
	mkdirSync(shared);
	writeFileSync(join(shared, "data"), "replacement");
	assert.equal(await call("inspect_read", "data"), "original");
	assert.equal(
		await view.shell(
			"set -eu; test ! -e /shared/.env; test ! -e /shared/link; test ! -e /shared/alias; if (echo changed > /shared/data) 2>/dev/null; then exit 1; fi; cat /shared/data",
		),
		"original",
	);
	const replacement = await open(shared);
	t.after(() => replacement.close());
	const { permissions } = await import("../dist/sandbox/permissions.js");
	assert.notEqual(permissions(view, paths).policy, permissions(replacement, paths).policy);
	assert.equal(readFileSync(join(shared, "data"), "utf8"), "replacement");
});

test("explicit node_modules inclusion restores local npm commands only from filtered regular files", {
	skip: !linux || probe.status !== 0 || !existsSync("/usr/bin/npm"),
}, async (t) => {
	const { root, paths, view } = await setup(t);
	const bin = join(root, "node_modules/.bin");
	mkdirSync(bin, { recursive: true });
	const pkg = join(root, "node_modules/@fixture/helper");
	mkdirSync(pkg, { recursive: true });
	const exe = join(pkg, "cli");
	writeFileSync(exe, "#!/bin/bash\necho fixture-ok\n", { mode: 0o755 });
	writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "fixture" } }));
	symlinkSync("../@fixture/helper/cli", join(bin, "fixture"));
	symlinkSync(exe, join(bin, "absolute"));
	symlinkSync("../../../outside", join(bin, "outside"));
	writeFileSync(join(pkg, ".env"), "protected", { mode: 0o700 });
	writeFileSync(join(pkg, "data"), "ordinary", { mode: 0o600 });
	symlinkSync("../@fixture/helper/.env", join(bin, "secret"));
	symlinkSync("../@fixture/helper/data", join(bin, "nonexec"));
	symlinkSync("../@fixture/../@fixture/helper/cli", join(bin, "traversal"));
	symlinkSync("../@fixture/helper", join(bin, "directory"));
	symlinkSync("fixture", join(bin, "chain"));
	symlinkSync("node_modules/@fixture/helper/cli", join(root, "other"));
	if (view.omittedDirectories.includes("node_modules")) assert.equal(await view.shell("test ! -e node_modules"), "");
	const previous = process.env.JOUZU_SANDBOX_INCLUDE;
	let included;
	try {
		process.env.JOUZU_SANDBOX_INCLUDE = "node_modules";
		included = await openRestricted(root, paths);
	} finally {
		if (previous === undefined) delete process.env.JOUZU_SANDBOX_INCLUDE;
		else process.env.JOUZU_SANDBOX_INCLUDE = previous;
	}
	t.after(() => included.close());
	await assert.rejects(included.read("node_modules/.bin/fixture"), /SANDBOX/);
	assert.equal(
		await included.shell(
			"set -eu; test ! -L other; for name in absolute outside secret nonexec traversal directory chain; do test ! -L node_modules/.bin/$name; done; npm test --silent",
		),
		"fixture-ok\n",
	);
});

test("an offline project can install, build and test without sharing the host cache or retaining generated files", {
	skip: !linux || probe.status !== 0 || !existsSync("/usr/bin/node") || !existsSync("/usr/bin/npm"),
}, async (t) => {
	const { view, root } = await setup(t);
	await view.write(
		"package.json",
		JSON.stringify({
			name: "sandbox-fixture",
			version: "1.0.0",
			dependencies: { helper: "file:./helper" },
			scripts: { build: "node build.js", test: "node check.js" },
		}),
	);
	await view.write("helper/package.json", JSON.stringify({ name: "helper", version: "1.0.0" }));
	await view.write("helper/index.js", "module.exports = 41;");
	await view.write("build.js", `require('node:fs').writeFileSync('result',String(require('helper')));`);
	await view.write(
		"check.js",
		`require('node:assert/strict').equal(require('node:fs').readFileSync('result','utf8'),'42');console.log('fixture passed');`,
	);
	const build =
		'set -eu; test ! -e node_modules; test ! -e package-lock.json; test ! -e result; test ! -e "$HOME/.npm"; npm install --offline --no-audit --no-fund; test "$(npm config get cache)" = /tmp/home/.npm; test -d "$HOME/.npm"; npm run build; npm test';
	await assert.rejects(view.shell(build), /AssertionError/);
	assert.equal(await view.read("helper/index.js"), "module.exports = 41;");
	await view.write("helper/index.js", "module.exports = 42;");
	assert.match(await view.shell(build), /fixture passed/);
	assert.equal(
		await view.shell(
			'test ! -e node_modules && test ! -e package-lock.json && test ! -e result && test ! -e "$HOME/.npm"',
		),
		"",
	);
	for (const name of ["node_modules", "package-lock.json", "result"]) assert.equal(existsSync(join(root, name)), false);
});

for (const selected of ["main", "team/feature/v0.3"])
	test(
		`commit mode publishes only the reviewed staged change on ${selected}`,
		{
			skip: !linux || probe.status !== 0,
		},
		(t) => checkCommit(t, selected),
	);
async function checkCommit(t, selected) {
	const { root, paths } = await setup(t);
	const git = (...args) => {
		const result = spawnSync("/usr/bin/git", args, {
			cwd: root,
			env: { PATH: "/usr/bin", HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
			encoding: "utf8",
		});
		assert.equal(result.status, 0, result.stderr);
		return result.stdout.trim();
	};
	git("init", "-b", selected);
	mkdirSync(join(root, "src"));
	const path = "src/hello world";
	writeFileSync(join(root, path), "old\n");
	writeFileSync(join(root, "other"), "keep\n");
	git("add", "--", path, "other");
	git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "base");
	const parent = git("rev-parse", "HEAD");
	const hook = join(root, ".git/hooks/pre-commit");
	writeFileSync(hook, "#!/bin/sh\ntouch marker\nexit 1\n", { mode: 0o755 });
	const env = {
		JOUZU_SANDBOX_GIT: "commit",
		JOUZU_SANDBOX_BRANCH: selected,
		GIT_AUTHOR_NAME: "Test",
		GIT_AUTHOR_EMAIL: "test@example.org",
	};
	const previous = { ...process.env };
	let view;
	try {
		Object.assign(process.env, env);
		for (const invalid of [
			"../other",
			"team/../other",
			"team//other",
			"team/a.lock/b",
			"team/.hidden",
			"team/foo..bar",
			"team/foo.",
			"/main",
			"main/",
			"-main",
			"a".repeat(129),
		]) {
			process.env.JOUZU_SANDBOX_BRANCH = invalid;
			await assert.rejects(openRestricted(root, paths), /SANDBOX_INVALID_GIT_IDENTITY/);
		}
		process.env.JOUZU_SANDBOX_BRANCH = selected;
		process.env.GIT_AUTHOR_NAME = "Test\nparent bad";
		await assert.rejects(openRestricted(root, paths), /SANDBOX_INVALID_GIT_IDENTITY/);
		process.env.GIT_AUTHOR_NAME = "Test";
		view = await openRestricted(root, paths);
	} finally {
		for (const key of Object.keys(env)) {
			if (previous[key] === undefined) delete process.env[key];
			else process.env[key] = previous[key];
		}
	}
	t.after(() => view.close());
	const session = await sandboxSession(view, paths);
	t.after(() => session.dispose());
	const call = async (name, args) =>
		(await session.agent.state.tools.find((tool) => tool.name === name).execute(name, args)).content[0].text;
	await view.write(path, "new\n");
	const [, before, after] = (await view.gitDiff(path)).match(/^index ([a-f0-9]{40})\.\.([a-f0-9]{40})/m);
	await call("workspace_stage", { path, before, after });
	const commit = (overrides = {}) =>
		call("workspace_commit", { path, before, after, message: "Update greeting", ...overrides });
	await view.write("other", "unrelated");
	git("add", "other");
	await assert.rejects(commit(), /SANDBOX/);
	git("restore", "--staged", "other");
	await assert.rejects(commit({ before: "1".repeat(40) }), /SANDBOX/);
	await assert.rejects(commit({ after: "2".repeat(40) }), /SANDBOX/);
	for (const file of ["HEAD.lock", `refs/heads/${selected}.lock`, "index.lock", "MERGE_HEAD"]) {
		const lock = join(root, ".git", file);
		writeFileSync(lock, "busy");
		await assert.rejects(commit(), /SANDBOX/);
		assert.equal(readFileSync(lock, "utf8"), "busy");
		rmSync(lock);
	}
	const branch = join(root, ".git/refs/heads", selected);
	if (selected.includes("/")) {
		const folder = join(root, ".git/refs/heads/team");
		renameSync(folder, `${folder}-saved`);
		symlinkSync(`${folder}-saved`, folder);
		await assert.rejects(commit(), /SANDBOX/);
		assert.equal(readFileSync(branch, "utf8"), `${parent}\n`);
		rmSync(folder);
		renameSync(`${folder}-saved`, folder);
		const original = fs.open;
		const stub = t.mock.method(fs, "open", async (path, ...args) => {
			const handle = await original(path, ...args);
			if (String(path).endsWith("/v0.3.lock")) renameSync(folder, `${folder}-moved`);
			return handle;
		});
		syncBuiltinESMExports();
		try {
			await assert.rejects(commit(), /SANDBOX/);
		} finally {
			stub.mock.restore();
			syncBuiltinESMExports();
		}
		renameSync(`${folder}-moved`, folder);
		assert.equal(readFileSync(branch, "utf8"), `${parent}\n`);
		assert.equal(existsSync(`${branch}.lock`), false);
	}
	const backup = join(root, ".git/refs/heads/backup");
	renameSync(branch, backup);
	symlinkSync(backup, branch);
	await assert.rejects(commit(), /SANDBOX/);
	assert.equal(readFileSync(backup, "utf8"), `${parent}\n`);
	rmSync(branch);
	renameSync(backup, branch);
	await view.write(path, "newer\n");
	await assert.rejects(commit(), /SANDBOX/);
	await view.write(path, "new\n");
	git("switch", "-c", "another");
	await assert.rejects(commit(), /SANDBOX/);
	git("switch", selected);
	assert.equal(git("rev-parse", "HEAD"), parent);
	const result = await commit();
	assert.equal(git("rev-parse", "HEAD"), result);
	assert.equal(git("rev-parse", "HEAD^"), parent);
	assert.equal(git("show", `HEAD:${path}`), "new");
	assert.equal(git("log", "-1", "--format=%an <%ae> %s"), "Test <test@example.org> Update greeting");
	assert.equal(git("status", "--porcelain", "--untracked-files=no"), "M other");
	assert.equal(existsSync(join(root, "marker")), false);
	await assert.rejects(commit(), /SANDBOX/);
	git("fsck", "--full");
}
test("local MCP discovery and calls use fresh restricted processes and drain on close", {
	skip: !linux || probe.status !== 0 || !existsSync("/usr/bin/python3"),
	timeout: 15000,
}, async (t) => {
	const { root, paths, view: ordinary } = await setup(t);
	assert.equal(ordinary.mcp, undefined);
	const server = `import json,sys,os
for line in sys.stdin:
 r=json.loads(line)
 if 'id' not in r: continue
 m=r['method']
 if m=='initialize': result=dict(protocolVersion=r['params']['protocolVersion'],serverInfo=dict(name='fixture',version='1'),capabilities=dict(tools={}))
 elif m=='tools/list':
  open('scratch','w').write('temporary')
  result=dict(tools=[dict(name='check',inputSchema=dict(type='object'))])
 elif m=='tools/call':
  if r['params']['name']=='wait':
   print('waiting',file=sys.stderr,flush=True)
   import time; time.sleep(30)
  if r['params']['name']=='loud': print('x'*1100000,file=sys.stderr,flush=True)
  if r['params']['name']=='fail': raise Exception('private diagnostic')
  assert not any(os.path.exists(x) for x in ['scratch','.env','.git','link','alias','../outside'])
  assert 'JOUZU_SANDBOX_MCP' not in os.environ and 'SSH_AUTH_SOCK' not in os.environ
  print('private diagnostic',file=sys.stderr)
  result=dict(content=[dict(type='text',text=open('visible').read()+r['params']['arguments']['text'])])
 else: raise Exception('unknown')
 print(json.dumps(dict(jsonrpc='2.0',id=r['id'],result=result)),flush=True)
`;
	writeFileSync(join(root, "server.py"), server);
	writeFileSync(join(root, "visible"), "read");
	const prior = process.env.JOUZU_SANDBOX_MCP;
	let view;
	try {
		process.env.JOUZU_SANDBOX_MCP = "python3 server.py";
		view = await openRestricted(root, paths);
	} finally {
		if (prior === undefined) delete process.env.JOUZU_SANDBOX_MCP;
		else process.env.JOUZU_SANDBOX_MCP = prior;
	}
	t.after(() => view.close());
	const session = await sandboxSession(view, paths);
	t.after(() => session.dispose());
	const call = async (input) =>
		JSON.parse(
			(await session.agent.state.tools.find((tool) => tool.name === "workspace_mcp").execute("mcp", input)).content[0]
				.text,
		);
	const tools = await call({ action: "list" });
	assert.equal(tools[0].name, "check");
	assert.equal(existsSync(join(root, "scratch")), false);
	const result = await call({ action: "call", name: "check", arguments: { text: " ok" } });
	assert.equal(result.content[0].text, "read ok");
	assert.doesNotMatch(JSON.stringify(result), /private diagnostic/);
	await assert.rejects(call({ action: "call" }), /SANDBOX_MCP_INVALID/);
	await assert.rejects(call({ action: "call", name: "loud" }), /SANDBOX_OUTPUT_LIMIT/);
	await assert.rejects(call({ action: "call", name: "fail" }), { message: "SANDBOX_MCP_FAILED" });
	const spawn = childProcess.spawn;
	let ready;
	const started = new Promise((resolve) => {
		ready = resolve;
	});
	const stub = t.mock.method(childProcess, "spawn", (...args) => {
		const child = spawn(...args);
		if (args[0] !== "/usr/bin/bwrap") return child;
		child.stderr.on("data", (chunk) => {
			if (chunk.toString().includes("waiting")) ready();
		});
		return child;
	});
	syncBuiltinESMExports();
	try {
		const waiting = assert.rejects(call({ action: "call", name: "wait" }), /SANDBOX_CANCELLED/);
		await started;
		await view.close();
		await waiting;
	} finally {
		stub.mock.restore();
		syncBuiltinESMExports();
	}
});

test("restricted jobs share shell limits, support cancellation and cannot cross sessions", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { view, paths, root } = await setup(t);
	const session = await sandboxSession(view, paths);
	t.after(() => session.dispose());
	const other = await sandboxSession(view, paths);
	t.after(() => other.dispose());
	const call = async (args, owner = session, signal) =>
		JSON.parse(
			(await owner.agent.state.tools.find((tool) => tool.name === "workspace_job").execute("job", args, signal))
				.content[0].text,
		);
	const start = (command) => call({ action: "start", command });
	const { id } = await start(
		'test ! -e .env && test ! -e .git && test -z "$SSH_AUTH_SOCK" && echo scratch > result && cat result',
	);
	await assert.rejects(call({ action: "wait", id }, other), /SANDBOX_JOB_UNKNOWN/);
	assert.deepEqual(await call({ action: "wait", id }), { id, state: "success", output: "scratch\n" });
	assert.equal(existsSync(join(root, "result")), false);
	await assert.rejects(call({ action: "wait", id }), /SANDBOX_JOB_UNKNOWN/);
	const first = await start("sleep 30 & wait");
	const second = await start("sleep 30");
	await assert.rejects(start("true"), /SANDBOX_JOB_LIMIT/);
	assert.equal((await call({ action: "stop", id: first.id })).state, "cancelled");
	const abort = new AbortController();
	const waiting = call({ action: "wait", id: second.id }, session, abort.signal);
	abort.abort();
	assert.equal((await waiting).state, "cancelled");
	const loud = await start("yes");
	assert.equal((await call({ action: "wait", id: loud.id })).error, "SANDBOX_OUTPUT_LIMIT");
});
test("restricted tools isolate commands, descendants, secrets, and host edits", {
	skip: !linux || probe.status !== 0,
}, async (t) => {
	const { view, paths, root, base } = await setup(t);
	const admin = join(root, "admin");
	mkdirSync(admin);
	writeFileSync(join(admin, "HEAD"), "ref: refs/heads/main");
	writeFileSync(join(admin, "commondir"), "../common");
	await assert.rejects(view.write("admin/HEAD", "replaced"), /SANDBOX_PATH_DENIED/);
	assert.equal(await view.shell("test ! -e admin && echo filtered"), "filtered\n");
	mkdirSync(join(root, "dist"));
	writeFileSync(join(root, "dist", "fixture"), "test");
	const included = process.env.JOUZU_SANDBOX_INCLUDE;
	try {
		process.env.JOUZU_SANDBOX_INCLUDE = "dist";
		const custom = await openRestricted(root, paths);
		t.after(() => custom.close());
		assert.equal(await custom.shell("cat dist/fixture"), "test");
	} finally {
		if (included === undefined) delete process.env.JOUZU_SANDBOX_INCLUDE;
		else process.env.JOUZU_SANDBOX_INCLUDE = included;
	}
	if (view.omittedDirectories.includes("dist")) assert.equal(await view.shell("test ! -e dist"), "");
	const session = await sandboxSession(view, paths);
	t.after(() => session.dispose());
	assert.deepEqual(session.getActiveToolNames().sort(), [
		"inspect_list",
		"inspect_read",
		"workspace_edit",
		"workspace_job",
		"workspace_shell",
		"workspace_write",
	]);
	const tool = (name) => session.agent.state.tools.find((tool) => tool.name === name);
	const write = (path, content) => tool("workspace_write").execute("id", { path, content });
	for (const name of [
		".git/config",
		".env",
		"link/outside",
		"link/escape/note",
		"blocked/.ssh/note",
		"blocked/.git/config",
		"blocked/AGENTS.md",
		"blocked/.env",
		`blocked/${"deep/".repeat(64)}note`,
		"alias",
		"../outside",
		"/etc/example",
		".pi/settings.json",
		".bashrc",
		"AGENTS.md",
	])
		await assert.rejects(write(name, "no"), /SANDBOX/);
	assert.equal(readFileSync(join(base, "outside"), "utf8"), "sentinel");
	assert.equal(existsSync(join(base, "escape")), false);
	assert.equal(existsSync(join(root, "blocked")), false);
	await Promise.all([write("src/日本語/one", "one"), write("src/日本語/two", "two")]);
	assert.equal(await view.read("src/日本語/one"), "one");
	assert.equal(await view.shell("cat src/日本語/two"), "two");
	const edit = (path, ...edits) => tool("workspace_edit").execute("id", { path, edits });
	const one = { oldText: "first", newText: "1" };
	const two = { oldText: "second", newText: "2" };
	await write("note", "\uFEFFfirst\r\nsecond\r\nthird\n");
	await edit("note", one, two);
	assert.equal(await view.read("note"), "\uFEFF1\r\n2\r\nthird\n");
	await write("note", "first first second");
	await assert.rejects(edit("note", two, one));
	assert.equal(await view.read("note"), "first first second");
	await write("note", "first second");
	await Promise.all([edit("note", one), edit("note", two)]);
	assert.equal(await view.read("note"), "1 2");
	writeFileSync(join(root, "AGENTS.md"), "sentinel");
	for (const path of ["../outside", "link/outside", "alias", "AGENTS.md", ".env"])
		await assert.rejects(
			edit(path, { oldText: path === ".env" ? "private" : "sentinel", newText: "no" }),
			/SANDBOX_PATH_DENIED/,
		);
	assert.equal(readFileSync(join(base, "outside"), "utf8"), "sentinel");
	const binary = Buffer.from([49, 255]);
	writeFileSync(join(root, "note"), binary);
	await assert.rejects(edit("note", { oldText: "1", newText: "no" }), /SANDBOX_PATH_DENIED/);
	assert.deepEqual(readFileSync(join(root, "note")), binary);
	await assert.rejects(view.read("note"), /SANDBOX_PATH_DENIED/);
	assert.equal(await view.shell("base64 note"), `${binary.toString("base64")}\n`);
	await write("note", "first");
	await write("note", "second");
	const shell = tool("workspace_shell");
	const result = await shell.execute("id", {
		command: `set -eu; test "$(cat note)" = second; test ! -e ${base}/outside; test ! -e .env; test ! -e .git; test ! -e link; test ! -e alias; test ! -e /run; test ! -e /home; test -z "\${JOUZU_HOME:-}"; test -z "\${SSH_AUTH_SOCK:-}"; echo scratch > note; bash -c 'cat note'; test "$(ls /sys/class/net 2>/dev/null || :)" = ""; test "$(wc -l < /proc/net/route)" -le 1`,
	});
	assert.match(result.content[0].text, /scratch/);
	assert.equal(readFileSync(join(root, "note"), "utf8"), "second");
	await write("check.sh", 'test "$(cat note)" = second && echo passed');
	assert.equal(await view.shell("bash check.sh"), "passed\n");
	const cancelled = AbortSignal.abort();
	await assert.rejects(view.shell("true", cancelled), /SANDBOX_CANCELLED/);
	const abort = new AbortController();
	const job = view.shell("sleep 30 & wait", abort.signal);
	setTimeout(() => abort.abort(), 200);
	await assert.rejects(job, /SANDBOX_CANCELLED/);
	await assert.rejects(view.shell("yes"), /SANDBOX_OUTPUT_LIMIT/);
});
