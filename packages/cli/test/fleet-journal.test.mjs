import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { builtin } from "../dist/fleet/recipe.js";
import { Fleet, loadRun } from "../dist/fleet/runtime.js";
import { scripted } from "../dist/fleet/scripted.js";

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "fleet-journal-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return scripted(root, builtin("review"));
}
const read = (run) => loadRun(run.root, run.state.id);
const reopen = (run) => Fleet.open(run.root, run.state.id, run.driver);
const call = (run) =>
	run.lock(async () => {
		await run.call("probe", "reviewer", "Review", ["base"]);
	});

test("only the current controller can pause or cancel, including during execution", async (t) => {
	const run = Fleet.create(fixture(t));
	const other = reopen(run);
	await run.lock(async () => {
		assert.throws(() => other.pause());
		assert.throws(() => other.cancel());
		assert.equal(other.control.signal.aborted, false);
		run.pause();
		assert.equal(read(run).status, "paused");
	});
	assert.throws(() => other.pause(), /Stale/);
	assert.throws(() => other.cancel(), /Stale/);
	assert.equal(other.state.status, "ready");
	assert.equal(read(run).status, "paused");
	run.driver.start = () => {
		run.cancel();
		return new Promise(() => {});
	};
	assert.equal((await run.execute()).status, "cancelled");
});

for (const phase of ["applying", "applied"]) {
	test(`owner cancellation during ${phase} survives restart with evidence`, async (t) => {
		const run = Fleet.create(fixture(t));
		Object.assign(run.state, { status: phase, preview: "patch", verificationInputs: { applied: "hash" } });
		run.save();
		run.driver.check = () => "cancelled";
		await assert.rejects(phase === "applying" ? run.apply() : run.accept(), /cancelled/);
		const s = read(run);
		assert.equal(s.status, "cancelled");
		assert.match(s.error, new RegExp(phase));
		assert.equal(s.preview, "patch");
		assert.equal(s.verificationInputs.applied, "hash");
		run.driver.check = () => "active";
		await assert.rejects(reopen(run).accept());
	});
}

for (const method of ["start", "recover", "bind"]) {
	test(`stalled ${method} is bounded and late completion cannot change the journal`, { timeout: 3000 }, async (t) => {
		const cfg = fixture(t);
		cfg.roles.reviewer.timeoutMs = 100;
		const pending = Promise.withResolvers();
		const start = cfg.driver.start;
		let answer;
		let starts = 0;
		cfg.driver.start = async (req) => {
			starts++;
			answer = await start(req);
			return method === "start" ? pending.promise : answer;
		};
		if (method === "bind") cfg.driver.bind = () => pending.promise;
		let run = Fleet.create(cfg);
		if (method === "recover") {
			await call(run);
			delete run.state.attempts[0].answer;
			run.state.attempts[0].started = Date.now();
			run.save();
			cfg.driver.recover = () => pending.promise;
			run = reopen(run);
		}
		await assert.rejects(call(run), /receipt|paused|timed out|deadline/i);
		const before = read(run);
		pending.resolve(answer);
		await setImmediate();
		assert.deepEqual(read(run), before);
		assert.equal(run.state.updated, before.updated);
		if (method === "bind") {
			assert.equal(before.status, "paused");
			assert.equal(before.attempts[0].answer.text, answer.text);
			cfg.driver.bind = async () => {};
			const resumed = reopen(run);
			resumed.state.status = "running";
			await call(resumed);
			assert.equal(read(resumed).attempts[0].bound, true);
		} else {
			assert.equal(before.attempts[0].answer, undefined);
			await assert.rejects(call(reopen(run)));
		}
		assert.equal(starts, 1);
	});
}

test("the run deadline bounds a missing receipt even with a longer role timeout", { timeout: 3000 }, async (t) => {
	const cfg = fixture(t);
	cfg.driver.bind = () => new Promise(() => {});
	const run = Fleet.create(cfg);
	run.state.deadline = Date.now() + 100;
	run.save();
	await assert.rejects(call(run), /deadline/);
	assert.ok(read(run).attempts[0].answer);
});

test("a dollar cap requires finite positive prices", (t) => {
	const cfg = fixture(t);
	cfg.recipe.limits.usd = 1;
	for (const price of [undefined, 0, -1, NaN, Infinity, "1"]) {
		cfg.roles.reviewer.usdPerMillion = price;
		assert.throws(() => Fleet.create(cfg), /price/);
	}
});

test("malformed charges fail without retries; unknown usage remains unknown", async (t) => {
	for (const patch of [
		{ input: -1 },
		{ output: 0.5 },
		{ cached: 1 },
		{ cost: -1 },
		{ cost: Infinity },
		{ input: NaN },
	]) {
		const cfg = fixture(t);
		cfg.recipe.limits.retries = 1;
		const start = cfg.driver.start;
		cfg.driver.start = async (req) => {
			const answer = await start(req);
			Object.assign(answer.charge, patch);
			return answer;
		};
		const run = Fleet.create(cfg);
		await assert.rejects(call(run), /charge|usage|accounting/i);
		assert.equal(read(run).attempts.length, 1);
	}
	const cfg = fixture(t);
	cfg.roles.reviewer.usdPerMillion = 1;
	cfg.recipe.limits.usd = 1;
	const start = cfg.driver.start;
	cfg.driver.start = async (req) => {
		const answer = await start(req);
		Object.assign(answer.charge, { input: null, cached: null, output: null, cost: null });
		return answer;
	};
	const run = Fleet.create(cfg);
	await call(run);
	const charge = read(run).attempts[0].answer.charge;
	assert.equal(charge.input, null);
	assert.equal(charge.cost, null);
});

test("the final charge is checked against earlier spend", async (t) => {
	const cfg = fixture(t);
	cfg.roles.reviewer.usdPerMillion = 1;
	cfg.recipe.limits.usd = 1;
	const start = cfg.driver.start;
	cfg.driver.start = async (req) => {
		const answer = await start(req);
		answer.charge.cost = 0.6;
		return answer;
	};
	const run = Fleet.create(cfg);
	await call(run);
	await assert.rejects(
		run.lock(async () => {
			await run.call("last", "reviewer", "Review", ["base"]);
		}),
		/budget/i,
	);
	assert.equal(read(run).attempts.length, 2);
});

test("the last call cannot overrun its monetary budget, even on a retryable error", async (t) => {
	for (const error of [undefined, "provider error"]) {
		const cfg = fixture(t);
		cfg.roles.reviewer.usdPerMillion = 1;
		Object.assign(cfg.recipe.limits, { usd: 1, retries: 1 });
		const start = cfg.driver.start;
		cfg.driver.start = async (req) => {
			const answer = await start(req);
			answer.charge.cost = 2;
			answer.error = error;
			return answer;
		};
		const run = Fleet.create(cfg);
		await assert.rejects(call(run), /budget/i);
		const s = read(run);
		assert.equal(s.attempts.length, 1);
		assert.equal(s.attempts[0].answer.charge.cost, 2);
		await assert.rejects(call(reopen(run)), /budget/i);
	}
});
