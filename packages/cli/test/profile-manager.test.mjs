import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import {
	applyProfile,
	ProfileBusyError,
	ProfileConflictError,
	ProfileStateError,
	planProfile,
	readProfileState,
} from "../dist/profile-manager.js";
import { loadBundledProfile } from "../dist/profiles.js";

function paths(root) {
	return {
		agentDir: join(root, "agent"),
		stateDir: join(root, "state"),
		cacheDir: join(root, "cache"),
		sessionDir: join(root, "state", "sessions"),
		profileStatePath: join(root, "state", "profile-state.json"),
		backupDir: join(root, "state", "backups"),
	};
}

function temporary() {
	const root = mkdtempSync(join(tmpdir(), "jouzu-profile-manager-"));
	return { root, paths: paths(root) };
}

function cleanup(root) {
	rmSync(root, { recursive: true, force: true });
}

function hash(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}

test("profile planning is non-mutating and apply converges", () => {
	const fixture = temporary();
	try {
		cleanup(fixture.root);
		const profile = loadBundledProfile("ja");
		const plan = planProfile(profile, fixture.paths, "0.1.0");
		assert.equal(existsSync(fixture.root), false);
		assert.deepEqual(plan, {
			schemaVersion: 1,
			profile: "ja",
			profileVersion: 7,
			manifestSha256: profile.manifestSha256,
			agentDir: fixture.paths.agentDir,
			actions: [
				{
					type: "create",
					target: "APPEND_SYSTEM.md",
					reason: "missing",
					desiredSha256: profile.assets.find((asset) => asset.target === "APPEND_SYSTEM.md").sha256,
				},
				{ type: "state-update", target: "profile-state.json", reason: "state-missing" },
				{
					type: "create",
					target: "prompts/jouzu-review.md",
					reason: "missing",
					desiredSha256: profile.assets.find((asset) => asset.target === "prompts/jouzu-review.md").sha256,
				},
				{
					type: "create",
					target: "skills/jouzu-analysis/SKILL.md",
					reason: "missing",
					desiredSha256: profile.assets.find((asset) => asset.target === "skills/jouzu-analysis/SKILL.md").sha256,
				},
				{
					type: "create",
					target: "skills/jouzu-anti-slop/SKILL.md",
					reason: "missing",
					desiredSha256: profile.assets.find((asset) => asset.target === "skills/jouzu-anti-slop/SKILL.md").sha256,
				},
				{
					type: "create",
					target: "skills/jouzu-clear-writing/SKILL.md",
					reason: "missing",
					desiredSha256: profile.assets.find((asset) => asset.target === "skills/jouzu-clear-writing/SKILL.md").sha256,
				},
				{
					type: "create",
					target: "skills/jouzu-cua/SKILL.md",
					reason: "missing",
					desiredSha256: profile.assets.find((asset) => asset.target === "skills/jouzu-cua/SKILL.md").sha256,
				},
				{
					type: "create",
					target: "skills/jouzu-delegation/SKILL.md",
					reason: "missing",
					desiredSha256: profile.assets.find((asset) => asset.target === "skills/jouzu-delegation/SKILL.md").sha256,
				},
				...[
					"references/configuration.md",
					"references/controls.md",
					"references/history.md",
					"references/models.md",
					"references/saved-files.md",
					"SKILL.md",
				].map((name) => ({
					type: "create",
					target: `skills/jouzu-reference/${name}`,
					reason: "missing",
					desiredSha256: profile.assets.find((asset) => asset.target === `skills/jouzu-reference/${name}`).sha256,
				})),
				{
					type: "create",
					target: "skills/jouzu-session-review/SKILL.md",
					reason: "missing",
					desiredSha256: profile.assets.find((asset) => asset.target === "skills/jouzu-session-review/SKILL.md").sha256,
				},
				{
					type: "create",
					target: "skills/jouzu-source-check/SKILL.md",
					reason: "missing",
					desiredSha256: profile.assets.find((asset) => asset.target === "skills/jouzu-source-check/SKILL.md").sha256,
				},
			],
		});

		const result = applyProfile(profile, fixture.paths, "0.1.0");
		assert.equal(result.changed, true);
		assert.match(result.transactionId, /^[0-9a-f-]{36}$/);
		assert.equal(
			readFileSync(join(fixture.paths.agentDir, "APPEND_SYSTEM.md"), "utf8"),
			profile.assets[0].bytes.toString(),
		);
		assert.deepEqual(planProfile(profile, fixture.paths, "0.1.0").actions, []);
		assert.equal(applyProfile(profile, fixture.paths, "0.1.0").changed, false);
	} finally {
		cleanup(fixture.root);
	}
});

test("reference files are installed exactly and preserve user edits on reapply", () => {
	const fixture = temporary();
	try {
		const profile = loadBundledProfile("core");
		applyProfile(profile, fixture.paths, "0.1.0");
		const references = profile.assets.filter((asset) => asset.target.startsWith("skills/jouzu-reference/"));
		assert.equal(references.length, 6);
		for (const asset of references) {
			assert.deepEqual(readFileSync(join(fixture.paths.agentDir, asset.target)), asset.bytes);
		}
		const target = "skills/jouzu-reference/references/configuration.md";
		const file = join(fixture.paths.agentDir, target);
		writeFileSync(file, "user customization\n");
		assert.equal(
			planProfile(profile, fixture.paths, "0.1.0").actions.find((a) => a.target === target)?.reason,
			"managed-modified",
		);
		assert.throws(() => applyProfile(profile, fixture.paths, "0.1.0"), ProfileConflictError);
		assert.equal(readFileSync(file, "utf8"), "user customization\n");
	} finally {
		cleanup(fixture.root);
	}
});

test("unmanaged and modified managed files conflict before any write", () => {
	const fixture = temporary();
	try {
		const profile = loadBundledProfile("ja");
		mkdirSync(fixture.paths.agentDir, { recursive: true });
		const target = join(fixture.paths.agentDir, "APPEND_SYSTEM.md");
		writeFileSync(target, "user-owned\n");
		const plan = planProfile(profile, fixture.paths, "0.1.0");
		assert.equal(plan.actions.find((action) => action.target === "APPEND_SYSTEM.md")?.reason, "unmanaged-different");
		assert.throws(() => applyProfile(profile, fixture.paths, "0.1.0"), ProfileConflictError);
		assert.equal(readFileSync(target, "utf8"), "user-owned\n");
		assert.equal(existsSync(fixture.paths.profileStatePath), false);

		rmSync(target);
		applyProfile(profile, fixture.paths, "0.1.0");
		writeFileSync(target, "locally modified\n");
		assert.equal(
			planProfile(profile, fixture.paths, "0.1.0").actions.find((action) => action.target === "APPEND_SYSTEM.md")
				?.reason,
			"managed-modified",
		);
		assert.throws(() => applyProfile(profile, fixture.paths, "0.1.0"), ProfileConflictError);
		assert.equal(readFileSync(target, "utf8"), "locally modified\n");
	} finally {
		cleanup(fixture.root);
	}
});

test("unsupported CP932 content is reported and left byte-identical", () => {
	const fixture = temporary();
	try {
		const bytes = Buffer.from([0x82, 0xa0, 0x82, 0xa2, 0x0d, 0x0a]);
		mkdirSync(fixture.paths.agentDir, { recursive: true });
		const target = join(fixture.paths.agentDir, "APPEND_SYSTEM.md");
		writeFileSync(target, bytes);
		const plan = planProfile(loadBundledProfile("ja"), fixture.paths, "0.1.0");
		assert.equal(plan.actions.find((action) => action.target === "APPEND_SYSTEM.md")?.reason, "unsupported-encoding");
		assert.throws(() => applyProfile(loadBundledProfile("ja"), fixture.paths, "0.1.0"), ProfileConflictError);
		assert.deepEqual(readFileSync(target), bytes);
	} finally {
		cleanup(fixture.root);
	}
});

test("matching unmanaged files are adopted without rewriting", () => {
	const fixture = temporary();
	try {
		const profile = loadBundledProfile("core");
		for (const asset of profile.assets) {
			const path = join(fixture.paths.agentDir, ...asset.target.split("/"));
			mkdirSync(join(path, ".."), { recursive: true });
			writeFileSync(path, asset.bytes);
		}
		const before = profile.assets.map((asset) =>
			readFileSync(join(fixture.paths.agentDir, ...asset.target.split("/"))),
		);
		const plan = planProfile(profile, fixture.paths, "0.1.0");
		assert.equal(plan.actions.filter((action) => action.type === "adopt").length, profile.assets.length);
		applyProfile(profile, fixture.paths, "0.1.0");
		const after = profile.assets.map((asset) => readFileSync(join(fixture.paths.agentDir, ...asset.target.split("/"))));
		assert.deepEqual(after, before);
	} finally {
		cleanup(fixture.root);
	}
});

test("upgrading Core backs up and retires the prior managed repository skill", () => {
	const fixture = temporary();
	try {
		const core = loadBundledProfile("core");
		const priorBytes = Buffer.from("prior repository skill\n");
		const priorTarget = "skills/jouzu-core/SKILL.md";
		const prior = {
			...core,
			version: 7,
			manifestSha256: "c".repeat(64),
			assets: [...core.assets, { target: priorTarget, sha256: hash(priorBytes), bytes: priorBytes }],
		};
		applyProfile(prior, fixture.paths, "0.1.4");
		const plan = planProfile(core, fixture.paths, "0.1.4");
		assert.equal(plan.actions.find((action) => action.target === priorTarget)?.type, "delete");
		const result = applyProfile(core, fixture.paths, "0.1.4");
		assert.equal(existsSync(join(fixture.paths.agentDir, ...priorTarget.split("/"))), false);
		assert.ok(result.backupDir);
		assert.deepEqual(readFileSync(join(result.backupDir, ...priorTarget.split("/"))), priorBytes);
	} finally {
		cleanup(fixture.root);
	}
});

test("switching from JA to Core backs up and retires only managed JA assets", () => {
	const fixture = temporary();
	try {
		const ja = loadBundledProfile("ja");
		const core = loadBundledProfile("core");
		applyProfile(ja, fixture.paths, "0.1.0");
		const userAgents = join(fixture.paths.agentDir, "AGENTS.md");
		writeFileSync(userAgents, "user-owned\n");
		const plan = planProfile(core, fixture.paths, "0.1.0");
		assert.equal(plan.actions.find((action) => action.target === "APPEND_SYSTEM.md")?.type, "delete");
		const result = applyProfile(core, fixture.paths, "0.1.0");
		assert.equal(existsSync(join(fixture.paths.agentDir, "APPEND_SYSTEM.md")), false);
		assert.equal(readFileSync(userAgents, "utf8"), "user-owned\n");
		assert.ok(result.backupDir);
		assert.ok(existsSync(join(result.backupDir, "APPEND_SYSTEM.md")));
		assert.deepEqual(planProfile(core, fixture.paths, "0.1.0").actions, []);
	} finally {
		cleanup(fixture.root);
	}
});

test("managed updates are backed up before atomic replacement", () => {
	const fixture = temporary();
	try {
		const core = loadBundledProfile("core");
		applyProfile(core, fixture.paths, "0.1.0");
		const replacement = Buffer.from("updated managed asset\n");
		const updated = {
			...core,
			version: 4,
			manifestSha256: "b".repeat(64),
			assets: core.assets.map((asset, index) =>
				index === 0 ? { ...asset, bytes: replacement, sha256: hash(replacement) } : asset,
			),
		};
		const changed = updated.assets[0];
		const target = join(fixture.paths.agentDir, ...changed.target.split("/"));
		const original = readFileSync(target);
		assert.equal(planProfile(updated, fixture.paths, "0.1.0").actions[1].type, "update");
		const result = applyProfile(updated, fixture.paths, "0.1.0");
		assert.equal(readFileSync(target, "utf8"), "updated managed asset\n");
		assert.deepEqual(readFileSync(join(result.backupDir, ...changed.target.split("/"))), original);
	} finally {
		cleanup(fixture.root);
	}
});

test("stale state after an interrupted asset update converges without overwriting", () => {
	const fixture = temporary();
	try {
		const core = loadBundledProfile("core");
		applyProfile(core, fixture.paths, "0.1.0");
		const replacement = Buffer.from("replacement asset\n");
		const updated = {
			...core,
			version: 4,
			manifestSha256: "a".repeat(64),
			assets: core.assets.map((asset, index) =>
				index === 0 ? { ...asset, bytes: replacement, sha256: hash(replacement) } : asset,
			),
		};
		const target = join(fixture.paths.agentDir, ...updated.assets[0].target.split("/"));
		writeFileSync(target, replacement);
		const plan = planProfile(updated, fixture.paths, "0.1.0");
		assert.deepEqual(
			plan.actions.map((action) => action.type),
			["state-update"],
		);
		applyProfile(updated, fixture.paths, "0.1.0");
		assert.equal(readFileSync(target, "utf8"), "replacement asset\n");
		assert.equal(readProfileState(fixture.paths.profileStatePath).profileVersion, 4);
	} finally {
		cleanup(fixture.root);
	}
});

test("symlink profile targets conflict without touching the link destination", {
	skip: process.platform === "win32" ? "symlink privileges vary on Windows" : false,
}, () => {
	const fixture = temporary();
	try {
		const outside = join(fixture.root, "outside.md");
		writeFileSync(outside, "outside\n");
		mkdirSync(fixture.paths.agentDir, { recursive: true });
		symlinkSync(outside, join(fixture.paths.agentDir, "APPEND_SYSTEM.md"));
		const plan = planProfile(loadBundledProfile("ja"), fixture.paths, "0.1.0");
		assert.equal(plan.actions.find((action) => action.target === "APPEND_SYSTEM.md")?.reason, "unsafe-target");
		assert.throws(() => applyProfile(loadBundledProfile("ja"), fixture.paths, "0.1.0"), ProfileConflictError);
		assert.equal(readFileSync(outside, "utf8"), "outside\n");
	} finally {
		cleanup(fixture.root);
	}
});

test("an existing operation lock is preserved", () => {
	const fixture = temporary();
	try {
		mkdirSync(fixture.paths.stateDir, { recursive: true });
		const lock = join(fixture.paths.stateDir, "profile.lock");
		writeFileSync(lock, "other operation\n");
		assert.throws(() => applyProfile(loadBundledProfile("core"), fixture.paths, "0.1.0"), ProfileStateError);
		assert.equal(readFileSync(lock, "utf8"), "other operation\n");
	} finally {
		cleanup(fixture.root);
	}
});

function liveLock(stateDir) {
	mkdirSync(stateDir, { recursive: true, mode: 0o700 });
	const lock = join(stateDir, "profile.lock");
	const record = `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), token: "other" })}\n`;
	writeFileSync(lock, record, { mode: 0o600 });
	return { lock, record };
}

/** Run `body` on another thread after `delayMs`, while the caller is blocked in a synchronous wait. */
function later(delayMs, body, data) {
	const source = `const { workerData } = require("node:worker_threads"); const fs = require("node:fs");
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${delayMs});
		(${body.toString()})(workerData, fs);`;
	const worker = new Worker(source, { eval: true, workerData: data });
	return new Promise((resolve, reject) => {
		worker.once("error", reject);
		worker.once("exit", resolve);
	});
}

test("a start waits for a live profile owner and finds the profile converged", (t) => {
	const converged = temporary();
	const fixture = temporary();
	const now = Date.now;
	let wallStepMs = 0;
	const clock = t.mock.method(Date, "now", () => now() + wallStepMs);
	let polls = 0;
	try {
		applyProfile(loadBundledProfile("core"), converged.paths, "0.1.0");
		const { lock, record } = liveLock(fixture.paths.stateDir);
		const wait = t.mock.method(Atomics, "wait", () => {
			polls++;
			// Step the wall clock while the live owner still has work left. Converge only after
			// another poll confirms the same owner is still live and the wait has not timed out.
			if (polls === 1) wallStepMs = 75_000;
			if (polls === 2) {
				fs.cpSync(converged.paths.agentDir, fixture.paths.agentDir, { recursive: true });
				fs.copyFileSync(converged.paths.profileStatePath, fixture.paths.profileStatePath);
			}
			return "timed-out";
		});
		try {
			const result = applyProfile(loadBundledProfile("core"), fixture.paths, "0.1.0", undefined, {
				lockWaitMs: 10_000,
			});
			assert.equal(polls, 2);
			assert.equal(result.changed, false);
			assert.equal(result.plan.actions.length, 0);
			assert.equal(readFileSync(lock, "utf8"), record);
		} finally {
			wait.mock.restore();
		}
	} finally {
		clock.mock.restore();
		cleanup(converged.root);
		cleanup(fixture.root);
	}
});

test("a start waits for a live profile owner to release the lock and then applies", async () => {
	const fixture = temporary();
	try {
		const { lock } = liveLock(fixture.paths.stateDir);
		const owner = later(300, ({ lock }, fs) => fs.unlinkSync(lock), { lock });
		const result = applyProfile(loadBundledProfile("core"), fixture.paths, "0.1.0", undefined, { lockWaitMs: 10_000 });
		await owner;
		assert.equal(result.changed, true);
		assert.equal(existsSync(lock), false);
		assert.equal(planProfile(loadBundledProfile("core"), fixture.paths, "0.1.0").actions.length, 0);
	} finally {
		cleanup(fixture.root);
	}
});

test("a start that reads profile.lock before its owner writes the record waits for the owner", async () => {
	const fixture = temporary();
	try {
		mkdirSync(fixture.paths.stateDir, { recursive: true, mode: 0o700 });
		const lock = join(fixture.paths.stateDir, "profile.lock");
		// The owner has created the lock file and not yet written its record into it.
		writeFileSync(lock, "", { mode: 0o600 });
		const record = `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), token: "other" })}\n`;
		const owner = later(
			150,
			({ lock, record }, fs) => {
				fs.writeFileSync(lock, record);
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
				fs.unlinkSync(lock);
			},
			{ lock, record },
		);
		const result = applyProfile(loadBundledProfile("core"), fixture.paths, "0.1.0", undefined, { lockWaitMs: 10_000 });
		await owner;
		assert.equal(result.changed, true);
		assert.equal(existsSync(lock), false);
	} finally {
		cleanup(fixture.root);
	}
});

test("an empty profile.lock older than a record write is refused at once", () => {
	const fixture = temporary();
	try {
		mkdirSync(fixture.paths.stateDir, { recursive: true, mode: 0o700 });
		const lock = join(fixture.paths.stateDir, "profile.lock");
		writeFileSync(lock, "", { mode: 0o600 });
		const old = new Date(Date.now() - 60_000);
		utimesSync(lock, old, old);
		const started = performance.now();
		assert.throws(
			() => applyProfile(loadBundledProfile("core"), fixture.paths, "0.1.0", undefined, { lockWaitMs: 10_000 }),
			(error) => error instanceof ProfileStateError,
		);
		assert.ok(performance.now() - started < 5_000, "no wait for a lock that is not being created");
		assert.equal(readFileSync(lock, "utf8"), "");
	} finally {
		cleanup(fixture.root);
	}
});

test("Windows EPERM creating profile.lock retries and reports a busy profile", (t) => {
	const fixture = temporary();
	const profile = loadBundledProfile("core");
	const lock = join(fixture.paths.stateDir, "profile.lock");
	const platform = Object.getOwnPropertyDescriptor(process, "platform");
	const lockWaitMs = 200;
	const attempts = [];
	const open = fs.openSync;
	let elapsed = 0;
	const now = t.mock.method(performance, "now", () => elapsed);
	const wait = t.mock.method(Atomics, "wait", (_buffer, _index, _expected, ms) => {
		assert.ok(ms > 0);
		elapsed += ms;
		return "timed-out";
	});
	const create = t.mock.method(fs, "openSync", (path, flags, ...args) => {
		if (path !== lock || flags !== "wx") return open(path, flags, ...args);
		attempts.push(elapsed);
		throw Object.assign(new Error("lock deletion is in progress"), { code: "EPERM" });
	});
	try {
		Object.defineProperty(process, "platform", { ...platform, value: "win32" });
		syncBuiltinESMExports();
		assert.throws(
			() => applyProfile(profile, fixture.paths, "0.1.0", undefined, { lockWaitMs }),
			(error) => error instanceof ProfileBusyError && error.message.includes(lock),
		);
		assert.ok(wait.mock.callCount() > 0);
		assert.equal(attempts[0], 0);
		assert.ok(attempts.length > 1, "the lock creation was retried");
		assert.ok(attempts.at(-1) >= lockWaitMs, "the busy error waited for the deadline");
		assert.equal(existsSync(fixture.paths.profileStatePath), false);
		assert.equal(existsSync(lock), false);
	} finally {
		Object.defineProperty(process, "platform", platform);
		create.mock.restore();
		syncBuiltinESMExports();
		wait.mock.restore();
		now.mock.restore();
		cleanup(fixture.root);
	}
});

test("a live profile owner that keeps the lock ends the wait with a busy error, not a repair hint", () => {
	const fixture = temporary();
	try {
		const { lock, record } = liveLock(fixture.paths.stateDir);
		const started = Date.now();
		assert.throws(
			() => applyProfile(loadBundledProfile("core"), fixture.paths, "0.1.0", undefined, { lockWaitMs: 300 }),
			(error) => error instanceof ProfileBusyError && !(error instanceof ProfileStateError),
		);
		assert.ok(Date.now() - started >= 300);
		assert.equal(readFileSync(lock, "utf8"), record);
	} finally {
		cleanup(fixture.root);
	}
});
