import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as nodeTest } from "node:test";
import { sandboxProblem } from "../dist/fleet/workspace.js";

const skip = sandboxProblem() ?? false;
const test = (title, fn) => nodeTest(title, { skip }, fn);

import { builtin, parseRecipe } from "../dist/fleet/recipe.js";
import { Fleet, loadRun, pruneRuns } from "../dist/fleet/runtime.js";
import { scripted } from "../dist/fleet/scripted.js";
import { bracket } from "./fixtures/fleet-bracket.mjs";

function setup(t, recipe = bracket(builtin("compare"))) {
	const root = mkdtempSync(join(tmpdir(), "fleet-run-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const config = scripted(root, recipe);
	return { config, root };
}
nodeTest("strict graph, roles and budget fail before dispatch", async (t) => {
	const { config } = setup(t);
	let started = 0;
	config.driver.start = () => started++;
	for (const steps of [[{ op: "shell" }], [{ op: "repeat", rounds: Infinity }], config.recipe.steps.toReversed()])
		assert.throws(() => parseRecipe({ ...config.recipe, steps }));
	const self = builtin("self-review");
	self.steps[2].role = "other";
	assert.throws(() => parseRecipe(self), /implementer/);
	assert.throws(() => builtin("solo", [["-v"]]));
	for (const kind of ["review", "research"]) {
		const recipe = builtin(kind);
		recipe.steps.push({ op: "approve" });
		assert.throws(() => parseRecipe(recipe), /approval/);
	}
	config.roles = {};
	config.recipe.limits.usd = 1;
	assert.throws(
		() => Fleet.create(config),
		(e) => e.message.includes("coder") && e.message.includes("reviewer"),
	);
	assert.equal(started, 0);
});
for (const side of ["none", 0, 1])
	test(`resume with semifinal input drift: ${side}`, async (t) => {
		const { config, root } = setup(t);
		config.recipe.limits.concurrency = 1;
		const started = [],
			start = config.driver.start;
		let run;
		config.driver.start = async (request) => {
			started.push(request.id);
			const out = await start(request);
			if (request.key === "judge.0.0") run.pause();
			return out;
		};
		run = Fleet.create(config);
		await run.execute();
		assert.equal(run.state.status, "paused");
		assert.equal(started.length, 5);
		const id = run.state.id;
		const restored = Fleet.open(root, id, config.driver);
		const second = restored.state.pool.slice(2);
		config.driver.start = async (req) => {
			started.push(req.id);
			if (side !== "none" && req.key === "judge.0.1")
				writeFileSync(join(root, id, second[side], "solution.py"), "changed");
			return start(req);
		};
		await restored.execute();
		const result = loadRun(root, id);
		if (side === "none") {
			assert.equal(result.status, "verified");
			assert.equal(started.length, 7);
			assert.equal(new Set(started).size, 7);
			assert.equal(result.selected, result.pool[3]);
			assert.equal(result.decisions.length, 3);
			assert.match(result.preview, /solution.py/);
			await restored.execute();
			assert.equal(started.length, 7);
		} else {
			assert.equal(result.status, "failed");
			assert.match(result.error, /changed/);
			assert.equal(result.preview, undefined);
		}
	});
test("lost binding reconciles a terminal child without repeating generation", async (t) => {
	const { config, root } = setup(t);
	let starts = 0;
	const start = config.driver.start;
	config.driver.start = (r) => {
		starts++;
		return start(r);
	};
	config.driver.bind = async () => {
		throw Error("receipt lost");
	};
	const run = Fleet.create(config);
	await run.execute();
	assert.equal(run.state.status, "paused");
	config.driver.bind = async () => {};
	const restored = Fleet.open(root, run.state.id, config.driver);
	await restored.execute();
	assert.equal(restored.state.status, "verified");
	assert.equal(starts, 7);
});
test("cancellation rejects late results and application; retention removes only terminal runs", async (t) => {
	const { config, root } = setup(t);
	const start = config.driver.start;
	let run;
	config.driver.start = async (r) => {
		run.cancel();
		return start(r);
	};
	run = Fleet.create(config);
	await run.execute();
	assert.equal(run.state.status, "cancelled");
	await assert.rejects(run.apply());
	const kept = Fleet.create(config);
	pruneRuns(root, Date.now() + 8 * 86400000);
	assert.throws(() => loadRun(root, run.state.id));
	assert.equal(loadRun(root, kept.state.id).status, "ready");
});

test("a later round cannot certify an eliminated contestant that changed", async (t) => {
	const { config } = setup(t);
	const start = config.driver.start;
	config.driver.start = async (r) => {
		if (r.key === "judge.1.0") writeFileSync(join(r.cwd, "..", "worker-0", "solution.py"), "changed");
		return start(r);
	};
	const s = await Fleet.create(config).execute();
	assert.equal(s.status, "failed");
	assert.match(s.error, /changed/);
	assert.equal(s.preview, undefined);
});

test("replay rejects a changed suite and never substitutes a slot; smaller controls keep their own evidence", async (t) => {
	const { config, root } = setup(t);
	const start = config.driver.start;
	config.driver.start = async (r) => {
		const a = await start(r);
		if (r.key === "worker-3") a.text = "malformed";
		return a;
	};
	const s = await Fleet.create(config).execute();
	assert.equal(s.status, "failed");
	assert.throws(() => Fleet.replay(config, s, ["worker-0", "worker-1", "worker-2", "worker-3"]));
	const adaptiveRecipe = builtin("adaptive");
	adaptiveRecipe.steps[2].checksFirst = false;
	const adaptive = scripted(root, adaptiveRecipe);
	const early = await Fleet.replay(adaptive, s, ["worker-0"]).execute();
	assert.equal(early.status, "failed");
	assert.equal(early.attempts.length, 0);
	assert.match(early.error, /Missing contestant/);
	assert.throws(() => Fleet.replay(adaptive, s, ["worker-1"]));
	const pair = scripted(root, bracket(builtin("pair")));
	const smaller = await Fleet.replay(pair, s, ["worker-0", "worker-1"]).execute();
	assert.equal(smaller.attempts.length, 1);
	assert.equal(smaller.decisions.length, 1);
	pair.recipe.suites.project = [["true"]];
	assert.throws(() => Fleet.replay(pair, s, ["worker-0", "worker-1"]), /check suite/);
});

test("adaptive replay needs no other slots if the first worker passes both checks", async (t) => {
	const { config, root } = setup(t);
	config.recipe.suites.project = [["true"]];
	const start = config.driver.start;
	config.driver.start = async (r) => (r.key === "worker-3" ? { ...(await start(r)), text: "malformed" } : start(r));
	const s = await Fleet.create(config).execute();
	assert.equal(s.status, "failed");
	const adaptive = scripted(root, builtin("adaptive"));
	adaptive.recipe.suites.project = [["true"]];
	const early = await Fleet.replay(adaptive, s, ["worker-0"]).execute();
	assert.equal(early.status, "verified");
	assert.deepEqual(early.pool, ["worker-0"]);
	assert.deepEqual(early.attempts, []);
});

test("adaptive recovery never reuses a different candidate's final verification", async (t) => {
	const { config, root } = setup(t, builtin("adaptive"));
	config.recipe.steps[2].checksFirst = false;
	config.recipe.suites.smoke = [["true"]];
	config.recipe.steps[1].suite = "smoke";
	const start = config.driver.start;
	config.driver.start = async (r) => {
		const a = await start(r);
		if (r.key.startsWith("judge.")) a.text = JSON.stringify({ pick: r.scope.indexOf("worker-3"), reason: "winner" });
		return a;
	};
	const run = Fleet.create(config);
	const s = await run.execute();
	assert.equal(s.selected, "worker-3");
	assert.equal(s.status, "verified");
	assert.ok(s.verification.adaptive.some((c) => !c.passed));
	s.status = "running";
	delete s.finished;
	delete s.preview;
	run.save();
	const recovered = await Fleet.open(root, s.id, config.driver).execute();
	assert.equal(recovered.status, "verified");
	assert.equal(recovered.selected, "worker-3");
	assert.equal(recovered.attempts.length, 5);
});

test("confirmation sees both revisions; edits to the test suite are dropped and reported", async (t) => {
	const { config } = setup(t, builtin("converge"));
	const start = config.driver.start;
	let before;
	config.driver.start = async (r) => {
		if (r.key === "confirm-1") before = JSON.parse(r.prompt).inputs;
		return start(r);
	};
	const s = await Fleet.create(config).execute();
	assert.equal(s.status, "verified");
	assert.equal(before.length, 2);
	assert.notDeepEqual(before[0].files, before[1].files);
	const solo = setup(t, builtin("solo")).config;
	solo.files["test_sample.py"] = "raise AssertionError()";
	const send = solo.driver.start;
	solo.driver.start = async (r) => ({
		...(await send(r)),
		text: JSON.stringify({ changes: { "test_sample.py": null } }),
	});
	const kept = await Fleet.create(solo).execute();
	assert.deepEqual(kept.candidates["worker-0"].ignored, ["test_sample.py"]);
	assert.equal(kept.candidates["worker-0"].hash, kept.candidates.base.hash);
	for (const path of ["tests/fixtures/data.txt", "test_sample.py", "test.ts", "src/helpers.spec.ts", "verify.py"]) {
		solo.recipe.suites.project = [["python3", "-B", "verify.py"]];
		solo.files[path] = "assert False";
		solo.driver.start = async (r) => ({ ...(await send(r)), text: JSON.stringify({ changes: { [path]: "pass" } }) });
		const s = await Fleet.create(solo).execute();
		assert.deepEqual(s.candidates["worker-0"].ignored, [path]);
		assert.notEqual(s.status, "verified", path);
	}
});
