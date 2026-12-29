import assert from "node:assert/strict";
import test from "node:test";
import { fleetReport } from "../dist/fleet/metrics.js";

function charge(stage, cost, overrides = {}) {
	return { stage, cost, input: 10, cached: 4, output: 5, durationMs: 500, queueMs: 20, ...overrides };
}

function row(task, arm, passed, overrides = {}) {
	return {
		task,
		arm,
		passed,
		repeat: 0,
		elapsedMs: 600,
		grades: { a: false, b: true },
		charges: [charge("generation", 2)],
		decisions: [],
		...overrides,
	};
}

test("charges generation on replay; separates graded picks from repaired delivery", () => {
	const {
		arms: { judge },
	} = fleetReport(
		[
			row("x", "solo", false),
			row("y", "solo", false),
			row("x", "judge", true, {
				selected: "a",
				repair: { resolved: 2, unresolved: 1, regressions: 1, exhausted: true },
				charges: [charge("generation", 2), charge("selector", 1), charge("repair", 2, { retry: true })],
			}),
			row("y", "judge", true, {
				selected: "b",
				elapsedMs: 900,
				charges: [charge("generation", 2), charge("selector", 1)],
			}),
		],
		1,
	);
	assert.equal(judge.passRate, 1);
	assert.equal(judge.selectedPassRate, 0.5);
	assert.equal(judge.anyPassRate, 1);
	assert.equal(judge.mixedPools, 2);
	assert.equal(judge.mixedPickRate, 0.5);
	assert.deepEqual(judge.repair, { runs: 1, resolved: 2, unresolved: 1, regressions: 1, exhausted: 1 });
	assert.equal(judge.usage.cost, 8);
	assert.equal(judge.selectorCost, 2);
	assert.equal(judge.costPerSuccess, 4);
	assert.equal(judge.vsSolo.costPerAdditionalSuccess, 2);
	assert.equal(judge.usage.retries, 1);
	assert.equal(judge.usage.input, 50);
	assert.equal(judge.usage.cached, 20);
	assert.equal(judge.stages.selector.outputPerSecond, 10);
	assert.equal(judge.stages.selector.queueMs.median, 20);
	assert.equal(judge.stages.selector.durationMs.p95, 500);
	assert.deepEqual(judge.elapsedMs, { median: 750, p95: 900 });
});

test("retains timeouts, abstentions and infrastructure errors; propagates missing accounting independently", () => {
	const {
		arms: { pair },
	} = fleetReport(
		[
			row("x", "solo", false),
			row("x", "pair", true, { charges: [charge("generation", 2), charge("judge", null, { cached: null })] }),
			row("y", "pair", false, { failure: "timeout", charges: [] }),
			row("z", "pair", false, { failure: "transport" }),
			row("w", "pair", false, { abstained: true }),
		],
		0,
	);
	assert.equal(pair.passRate, 0.25);
	assert.equal(pair.failures, 2);
	assert.equal(pair.timeouts, 1);
	assert.equal(pair.infrastructureFailures, 1);
	assert.equal(pair.abstentions, 1);
	assert.equal(pair.missingChargeRows, 1);
	assert.equal(pair.usage.cost, null);
	assert.equal(pair.usage.costCoverage, 0.75);
	assert.equal(pair.stages.judge.input, 10);
	assert.equal(pair.stages.judge.cached, null);
	assert.equal(pair.selectorCost, null);
	assert.equal(pair.costPerSuccess, null);
	assert.equal(pair.vsSolo.costPerAdditionalSuccess, null);
	assert.equal(pair.vsSolo.missingSolo, 3);
});

test("compares reversed presentations only on the same graded pool and round", () => {
	const decision = (order, pick) => ({ round: "final", order, pick });
	const {
		arms: { pair },
	} = fleetReport(
		[
			row("x", "pair", false, { decisions: [decision(["a", "b"], "a"), decision(["b", "a"], "b")] }),
			row("x", "pair", false, {
				repeat: 1,
				grades: { a: false, b: true, c: true },
				decisions: [decision(["b", "a"], "b"), { round: "semi", order: ["b", "c"], pick: "b" }],
			}),
			row("y", "pair", false, { abstained: true, decisions: [decision(["b", "a"])] }),
		],
		2,
	);
	assert.equal(pair.rounds.final.mixedPools, 4);
	assert.equal(pair.rounds.final.mixedPickRate, 0.5);
	assert.equal(pair.rounds.final.discardedPassing, 2);
	assert.equal(pair.rounds.final.abstentions, 1);
	assert.deepEqual(pair.rounds.final.picksByPosition, [3, 0]);
	assert.equal(pair.rounds.final.reversedPairs, 1);
	assert.equal(pair.rounds.final.changedPicks, 1);
	assert.equal(pair.rounds.semi.mixedPickRate, null);
	assert.equal(pair.rounds.semi.discardedPassing, 1);
});

test("distinguishes model and incomplete pool failures from transport failures", () => {
	const failures = [
		"Provider HTTP 503",
		"Output token limit reached.",
		"Invalid JSON from worker-0.",
		"Incomplete generation pool.",
		"Missing semifinals.",
		"Evaluation budget exhausted.",
		"Child timed out or cancelled.",
	];
	const {
		arms: { pair },
	} = fleetReport(
		failures.map((failure, i) => row(String(i), "pair", false, { failure })),
		1,
	);
	assert.equal(pair.failures, failures.length);
	assert.equal(pair.modelFailures, 2);
	assert.equal(pair.incompletePools, 2);
	assert.equal(pair.budgetFailures, 1);
	assert.equal(pair.timeouts, 1);
	assert.equal(pair.infrastructureFailures, 1);
});

test("bootstrap weights tasks equally despite unequal repeats and excludes unmatched assignments", () => {
	const rows = [row("missing", "solo", true), row("other", "pair", false)];
	for (const repeat of [0, 1, 2]) rows.push(row("a", "solo", false, { repeat }), row("a", "pair", true, { repeat }));
	rows.push(row("b", "solo", true), row("b", "pair", false));
	const report = fleetReport(rows, 42);
	assert.deepEqual(report, fleetReport([...rows].reverse(), 42));
	assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
	const paired = report.arms.pair.vsSolo;
	assert.equal(paired.tasks, 2);
	assert.equal(paired.pairs, 4);
	assert.equal(paired.incomplete, true);
	assert.equal(paired.missingArm, 1);
	assert.equal(paired.missingSolo, 1);
	assert.equal(paired.difference, 0);
	assert.equal(paired.taskPassRate, 0.5);
	assert.equal(paired.taskSoloPassRate, 0.5);
	assert.equal(paired.passRate, 0.75);
	assert.equal(paired.constantTaskDelta, false);
	assert.deepEqual(paired.ci95, [-1, 1]);
});

test("missing charges alone invalidate spend; absent comparisons and zero denominators stay null", () => {
	const {
		arms: { pair },
	} = fleetReport([row("x", "pair", false, { charges: [], grades: {} })], 0);
	assert.equal(pair.usage.cost, null);
	assert.equal(pair.costPerSuccess, null);
	assert.equal(pair.vsSolo.difference, null);
	assert.equal(pair.vsSolo.ci95, null);
	assert.equal(pair.mixedPickRate, null);
	assert.equal(pair.vsSolo.incomplete, true);
	assert.equal(pair.usage.observedCost, null);
	assert.equal(pair.anyPassRate, null);
	assert.equal(pair.selectedPassRate, null);
});

test("separates verification, failed assignments and refinement from selector errors", () => {
	const { arms } = fleetReport(
		[
			row("a", "solo", false),
			row("a", "pair", false, { verificationFailed: true, abstained: true, selected: "b" }),
			row("b", "pair", false, { failure: "transport", abstained: true, grades: {}, charges: [], elapsedMs: 0 }),
			row("c", "pair", false, { selected: "a" }),
			row("d", "pair", false, { abstained: true }),
			row("a", "converge", true, { refinement: true, selected: "b" }),
		],
		2,
	);
	assert.equal(arms.pair.verificationFailures, 1);
	assert.equal(arms.pair.abstentions, 1);
	assert.equal(arms.pair.failures, 1);
	assert.equal(arms.pair.mixedFailingPicks, 1);
	assert.equal(arms.pair.gradedPools, 3);
	assert.equal(arms.pair.selectedPassRate, 1 / 3);
	assert.equal(arms.pair.passRate, 0);
	assert.equal(arms.pair.elapsedCoverage, 0.75);
	assert.equal(arms.converge.passRate, 1);
	assert.equal(arms.converge.anyPassRate, null);
	assert.equal(arms.converge.mixedPools, 0);
	assert.equal(arms.converge.vsSolo.selectedPassRate, null);
	assert.equal(arms.converge.vsSolo.ci95, null);
});

test("matches reversed brackets once, not across repeats, changed finalists or different grades", () => {
	const pick = (round, order) => ({ round, order, pick: order[0] });
	const grades = { a: false, b: true, c: true };
	const original = [pick("0", ["a", "b"]), pick("1", ["a", "c"])];
	const reverse = [pick("0", ["b", "a"]), pick("1", ["c", "b"])];
	const { arms } = fleetReport(
		[
			row("x", "tournament", false, { grades, decisions: original }),
			row("x", "reversed", true, { grades, decisions: [...reverse, reverse[0]] }),
			row("x", "reversed", true, { repeat: 1, grades, decisions: reverse }),
			row("x", "tournament", false, { repeat: 1, grades: { ...grades, c: false }, decisions: original }),
			row("x", "tournament", false, { repeat: 2, grades, decisions: original }),
		],
		2,
	);
	const rounds = arms.reversed.rounds;
	assert.equal(rounds[0].reversedPairs, 1);
	assert.equal(rounds[0].changedPicks, 1);
	assert.equal(rounds[0].changedPickRate, 1);
	assert.equal(rounds[0].failingToPassing, 1);
	assert.equal(rounds[1].reversedPairs, 0);
	assert.deepEqual(rounds[0].positionPickRates, [1, 0]);
	assert.equal(arms.tournament.rounds[0].reversedPairs, 0);
});

test("counts reused work in full charges but not new selector inference; no cache double count", () => {
	const { arms } = fleetReport(
		[
			row("x", "stronger-final", true, {
				charges: [
					charge("generation", 2, { reused: true }),
					charge("judge", 1, { reused: true }),
					charge("judge", 3),
					charge("judge", null, { output: null, retry: true }),
				],
			}),
		],
		1,
	);
	const arm = arms["stronger-final"];
	assert.equal(arm.usage.tokens, null);
	assert.equal(arm.usage.observedCost, 6);
	assert.equal(arm.stages.generation.tokens, 15);
	assert.equal(arm.stages.judge.totalDurationMs, 1500);
	assert.equal(arm.stages.judge.costCoverage, 2 / 3);
	assert.equal(arm.selectorCost, null);
	assert.equal(arm.selectorUsage.observedCost, 4);
	assert.equal(arm.incrementalSelectorUsage.observedCost, 3);
	assert.equal(arm.incrementalSelectorUsage.costCoverage, 0.5);
	assert.equal(arm.incrementalSelectorUsage.retries, 1);
});
