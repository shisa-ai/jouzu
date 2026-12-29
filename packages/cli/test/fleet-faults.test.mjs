import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { builtin, catalog, selectors } from "../dist/fleet/recipe.js";
import { Fleet } from "../dist/fleet/runtime.js";
import { scripted } from "../dist/fleet/scripted.js";
import { sandboxProblem } from "../dist/fleet/workspace.js";
import { bracket } from "./fixtures/fleet-bracket.mjs";

const skip = sandboxProblem() ?? false;
function fixture(t, name = "compare") {
	const root = mkdtempSync(join(tmpdir(), "fleet-fault-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return scripted(root, builtin(name));
}
for (const name of catalog)
	test(`offline example: ${name}`, { skip }, async (t) => {
		const cfg = fixture(t, name);
		const s = await Fleet.create(cfg).execute();
		assert.equal(s.status, ["research", "review"].includes(name) ? "reviewed" : "verified", s.error ?? s.summary);
		if (name === "converge") {
			assert.equal(s.report.resolved.length, 3);
			assert.match(s.candidates["repair-1"].repair, /solution.py/);
		}
	});
for (const strategy of selectors)
	test(`selector: ${strategy}`, { skip }, async (t) => {
		const cfg = fixture(t);
		cfg.recipe.steps[2].strategy = strategy;
		const s = await Fleet.create(cfg).execute();
		assert.equal(s.status, "verified", s.error);
		assert.equal(s.selected, "worker-3");
	});
test("application rechecks destination and is idempotent", { skip }, async (t) => {
	const cfg = fixture(t, "solo");
	const cwd = join(cfg.root, "repo");
	execFileSync("git", ["init", "-q", cwd]);
	cfg.destination = cwd;
	const path = join(cwd, "solution.py");
	writeFileSync(path, cfg.files["solution.py"]);
	cfg.recipe.steps.push({ op: "approve" }, { op: "apply" });
	const run = Fleet.create(cfg);
	await run.execute();
	assert.equal(run.state.status, "approval");
	await assert.rejects(run.apply());
	assert.equal(readFileSync(path, "utf8"), cfg.files["solution.py"]);
	writeFileSync(path, "dirty");
	await assert.rejects(run.approve(), /changed/);
	assert.equal(readFileSync(path, "utf8"), "dirty");
	writeFileSync(path, cfg.files["solution.py"]);
	await run.apply();
	assert.equal(run.state.status, "applied");
	await run.apply();
	await run.accept();
	assert.equal(run.state.status, "accepted");
});
test("start/token limits and invalid verdicts cannot produce previews", { skip }, async (t) => {
	for (const options of [{ starts: 1 }, { tokens: 10 }]) {
		const cfg = fixture(t);
		Object.assign(cfg.recipe.limits, options);
		// Known to be too small before any model is called.
		assert.throws(() => Fleet.create(cfg), /limit/);
	}
	const cfg = fixture(t);
	bracket(cfg.recipe);
	// Seven calls finish a bracket. The retried worker needs an eighth.
	Object.assign(cfg.recipe.limits, { starts: 7, retries: 1 });
	const start = cfg.driver.start;
	let failed = false;
	cfg.driver.start = async (r) => {
		const a = await start(r);
		if (r.key !== "worker-0" || failed) return a;
		failed = true;
		return { ...a, text: "malformed" };
	};
	const s = await Fleet.create(cfg).execute();
	assert.equal(s.status, "failed");
	assert.match(s.error, /limit/);
	assert.equal(s.attempts.length, 7);
	assert.equal(s.preview, undefined);
	for (const pick of [null, 2]) {
		const cfg = fixture(t, "pair");
		bracket(cfg.recipe);
		const start = cfg.driver.start;
		cfg.driver.start = async (r) => {
			const a = await start(r);
			if (r.key.startsWith("judge")) a.text = JSON.stringify({ pick, reason: "No evidence." });
			return a;
		};
		const s = await Fleet.create(cfg).execute();
		assert.equal(s.status, pick === null ? "abstained" : "failed");
		assert.equal(s.preview, undefined);
	}
});
test("missing workspace prevents selection; deterministic ties and early stopping", { skip }, async (t) => {
	const cfg = fixture(t);
	bracket(cfg.recipe);
	const start = cfg.driver.start;
	cfg.driver.start = async (r) => {
		const a = await start(r);
		if (r.key.startsWith("judge.0.0")) rmSync(join(r.cwd, "..", r.scope[1]), { recursive: true });
		return a;
	};
	const s = await Fleet.create(cfg).execute();
	assert.equal(s.status, "failed");
	assert.equal(s.preview, undefined);
	for (const strategy of ["checks", "adaptive"]) {
		const config = fixture(t);
		config.recipe.steps[2].strategy = strategy;
		config.recipe.suites.project = [["true"]];
		const result = await Fleet.create(config).execute();
		assert.equal(result.selected, "worker-0");
		if (strategy === "adaptive") assert.equal(result.attempts.length, 1);
		else assert.equal(result.decisions[0].tie, true);
	}
});
