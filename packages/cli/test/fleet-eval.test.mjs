import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseJouzuArgs } from "../dist/args.js";
import { codingSmall } from "../dist/fleet/coding-small.js";
import { workflowCommand } from "../dist/fleet/command.js";
import { arms, grade, offline, unavailableRow } from "../dist/fleet/eval.js";
import { builtin } from "../dist/fleet/recipe.js";
import { Fleet } from "../dist/fleet/runtime.js";
import { scripted } from "../dist/fleet/scripted.js";
import { sandboxProblem } from "../dist/fleet/workspace.js";
import { bracket } from "./fixtures/fleet-bracket.mjs";

const skip = sandboxProblem() ?? false;
function root(t) {
	const stateDir = mkdtempSync(join(tmpdir(), "eval-"));
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));
	return stateDir;
}
test("explicit live selection and bounds required", async (t) => {
	const stateDir = root(t);
	assert.equal(parseJouzuArgs(["workflow", "eval"]).kind, "workflow");
	for (const args of [["--live"], ["--model", "x"], ["--live", "--source", "here", "--model", "x", "--tokens", "-3"]])
		await assert.rejects(
			workflowCommand({ stateDir }, ["eval", "--workflow", "matrix", "--suite", "coding-small", ...args]),
		);
});
test("offline matrix uses fixed pools, real independent grades and no regeneration", { skip }, async (t) => {
	const stateDir = root(t);
	const data = await workflowCommand({ stateDir }, ["eval", "--workflow", "matrix", "--suite", "coding-small"]);
	assert.equal(data.rows.length, arms.length * 2);
	const rows = data.rows.filter((r) => r.task === codingSmall[0].id);
	const tournament = rows.find((r) => r.arm === "tournament");
	assert.equal(tournament.charges.length, 7);
	assert.deepEqual(Object.keys(tournament.artifacts).sort(), Object.keys(tournament.grades).sort());
	assert.ok(
		Object.entries(tournament.artifacts).every(
			([key, value]) => value.pass === tournament.grades[key] && value.hash === tournament.hashes[key],
		),
	);
	for (const arm of ["single", "checks", "cross-test", "reversed", "stronger-final"])
		assert.deepEqual(rows.find((r) => r.arm === arm).hashes, tournament.hashes);
	const shipped = rows.find((r) => r.arm === "checks-first");
	assert.ok(shipped.passed);
	assert.equal(shipped.charges.length, 4);
	const replay = await workflowCommand({ stateDir }, ["replay", tournament.run, "--selector", "tournament"]);
	assert.equal(replay.selected, "worker-3");
	assert.equal(replay.pool.length, 4);
	const strong = rows.find((r) => r.arm === "stronger-final");
	assert.equal(strong.charges.length, 7);
	assert.deepEqual(
		strong.decisions
			.slice(0, 2)
			.map((d) => d.pick)
			.sort(),
		tournament.decisions
			.slice(0, 2)
			.map((d) => d.pick)
			.sort(),
	);
	assert.equal(rows.find((r) => r.arm === "pair").charges.length, 3);
	assert.equal(rows.find((r) => r.arm === "solo").charges.length, 1);
	assert.equal(data.report.arms.solo.successes, 0);
	assert.ok(rows.find((r) => r.arm === "solo").verificationFailed);
	for (const r of rows.filter((r) => r.refinement)) {
		assert.ok(r.selected.startsWith(`${r.run}/`));
		assert.ok(r.grades[r.selected]);
	}
	await assert.rejects(workflowCommand({ stateDir }, ["replay", tournament.run, "--suite", "x"]));
	await assert.rejects(workflowCommand({ stateDir }, ["eval", "--suite", "coding-small", "--workflow", "review"]));
	const divide = await workflowCommand({ stateDir }, ["eval", "--suite", "coding-small", "--workflow", "divide"]);
	assert.ok(divide.rows.every((r) => r.passed));
	assert.equal(data.report.arms.tournament.successes, 2);
	assert.ok(data.rows.every((r) => r.elapsedMs >= r.wallMs));
	assert.ok(data.rows.every((r) => r.status === "failed" || r.run));
	rmSync(join(stateDir, "fleet", tournament.run, "worker-0"), { recursive: true });
	assert.throws(() => offline(join(stateDir, "fleet"), tournament.run));
});
test("a missing semifinal charges the attempted judges only to arms that require them", { skip }, async (t) => {
	const p = codingSmall[0],
		cfg = scripted(root(t), bracket(builtin("compare", p.checks)), p);
	const start = cfg.driver.start;
	cfg.driver.start = async (r) => {
		const answer = await start(r);
		if (r.key === "judge.0.1") answer.error = "Output token limit reached.";
		return answer;
	};
	const s = await Fleet.create(cfg).execute();
	assert.equal(s.status, "failed");
	const failed = (arm, n) => unavailableRow(p.id, 0, arm, n, s, "Missing semifinals.");
	const strong = failed("stronger-final", 4);
	assert.equal(strong.source, s.id);
	assert.equal(strong.charges.length, 6);
	assert.ok(strong.charges.every((c) => c.reused));
	assert.equal(failed("pair", 2).charges.length, 2);
	assert.equal(failed("solo", 1).charges.length, 1);
	assert.equal(failed("adaptive", 4).charges.length, 4);
	delete s.candidates["worker-0"];
	assert.equal(failed("adaptive", 4).charges.length, 1);
});

test("hidden assertions never enter child inputs; premature exit cannot pass", { skip }, async (t) => {
	const p = codingSmall[0],
		cfg = scripted(root(t), bracket(builtin("compare", p.checks)), p);
	const start = cfg.driver.start;
	let seen = 0;
	cfg.driver.start = (req) => {
		seen++;
		assert.ok(!req.prompt.includes("partial"));
		return start(req);
	};
	const result = await Fleet.create(cfg).execute();
	assert.equal(result.status, "verified");
	assert.equal(seen, 7);
	assert.equal(await grade({ "solution.py": "raise SystemExit(0)" }, p), false);
});
