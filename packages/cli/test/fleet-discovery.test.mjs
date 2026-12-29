import assert from "node:assert/strict";
import test from "node:test";
import { discover, scriptedDiscovery } from "../dist/fleet/discovery.js";

function revision(id, passed = true) {
	return { id, checks: [{ passed, output: passed ? "ok" : "missing result" }] };
}

function options(overrides = {}) {
	return {
		initial: revision("base", false),
		reviewers: 1,
		rounds: 2,
		reviewOnly: false,
		ask: async (...args) => scriptedDiscovery(...args),
		repair: async (key) => revision(key),
		save() {},
		...overrides,
	};
}

function change(stage, transform) {
	return async (key, prompt, candidate) => {
		const reply = scriptedDiscovery(key, prompt, candidate);
		if (stage === key) transform(reply);
		return reply;
	};
}

test("Review keeps independent evidence and duplicate links without writing", async () => {
	const prompts = [];
	const report = await discover(
		options({
			reviewOnly: true,
			reviewers: 3,
			repair: assert.fail,
			ask: async (key, prompt, candidate) => {
				assert.deepEqual(candidate, revision("base", false));
				if (key.startsWith("review-")) {
					assert.match(prompt, /read-only/i);
					assert.match(prompt, /no extra fields/i);
					assert.doesNotMatch(prompt, /missing result/);
					prompts.push(prompt);
				}
				return scriptedDiscovery(key, prompt, candidate);
			},
		}),
	);
	for (const [i, focus] of ["correctness", "integration", "test coverage"].entries())
		assert.ok(prompts[i].includes(focus));
	assert.deepEqual(
		report.findings.map((f) => f.reviewer),
		["review-1", "review-2", "review-3"],
	);
	assert.deepEqual(
		report.dispositions.map((d) => d.duplicateOf),
		[undefined, "F1", "F1"],
	);
	assert.deepEqual(report.unresolved, ["F1", "F2", "F3"]);
	assert.equal(report.exhausted, false);
});

test("clean discovery exits without repair or confirmation", async () => {
	const report = await discover(options({ initial: revision("clean"), repair: assert.fail }));
	assert.deepEqual(report.findings, []);
	assert.deepEqual(report.unresolved, []);
	assert.deepEqual(report.confirmations, []);
});

test("named repair saves evidence before confirmation and closes duplicates", async () => {
	const saves = [];
	const report = await discover(
		options({
			reviewers: 2,
			save: (r) => saves.push(r),
			repair: async (_key, prompt, candidate) => {
				assert.equal(candidate.id, "base");
				assert.match(prompt, /F1/);
				assert.match(prompt, /missing result/);
				return revision("fixed");
			},
		}),
	);
	assert.deepEqual(report.resolved, ["F1", "F2"]);
	assert.deepEqual(report.unresolved, []);
	assert.equal(report.confirmations[0].revision, "fixed");
	assert.equal(report.repairs[0].from, "base");
	assert.ok(saves.some((r) => r.revision.id === "fixed" && !r.confirmations.length && r.unresolved.length === 2));
	assert.deepEqual(saves.at(-1), report);
});

test("disputed blockers need a decision, not an automatic repair", async () => {
	const report = await discover(
		options({
			repair: assert.fail,
			ask: change("decide-0", (r) => {
				r.dispositions[0].disposition = "disputed";
			}),
		}),
	);
	assert.deepEqual(report.unresolved, ["F1"]);
	assert.equal(report.exhausted, false);
	assert.match(report.summary, /disput/i);
});

const regression = {
	requirement: "preserve input",
	severity: "blocker",
	location: "parse",
	failure: "drops zero",
	evidence: "parse(0) is null",
};

test("a regression gets its own decision and repair; follow-ups stay outside scope", async () => {
	const ask = change("confirm-1", (r) => {
		r.regressions.push(regression);
		r.followUps.push("rename fixture");
	});
	const report = await discover(
		options({
			ask,
			repair: async (key, prompt) => {
				if (key === "repair-2") {
					assert.match(prompt, /drops zero/);
					assert.doesNotMatch(prompt, /rename fixture|missing result/);
				}
				return revision(key);
			},
		}),
	);
	assert.deepEqual(report.regressions, ["F2"]);
	assert.deepEqual(report.resolved, ["F1", "F2"]);
	assert.deepEqual(report.followUps, ["rename fixture"]);
	assert.equal(report.confirmations[1].results.length, 2);
	assert.equal(report.exhausted, false);
});

test("failed confirmations consume the fixed budget without rediscovery", async () => {
	const keys = [];
	const report = await discover(
		options({
			ask: async (...args) => {
				keys.push(args[0]);
				return scriptedDiscovery(...args);
			},
			repair: async (key) => {
				keys.push(key);
				return revision(key, false);
			},
		}),
	);
	assert.deepEqual(keys, ["review-1", "decide-0", "repair-1", "confirm-1", "repair-2", "confirm-2"]);
	assert.equal(report.exhausted, true);
	assert.deepEqual(report.unresolved, ["F1"]);
	assert.deepEqual(report.resolved, []);
	assert.equal((await discover(options({ rounds: 0, repair: assert.fail }))).exhausted, true);
});

for (const [reason, overrides] of [
	[
		"stale confirmation",
		{
			ask: change("confirm-1", (r) => {
				r.revision = "base";
			}),
		},
	],
	["unchanged revision", { repair: async () => revision("base") }],
	[
		"scope change",
		{
			ask: change("confirm-1", (r) => {
				r.scopeChanged = true;
			}),
		},
	],
])
	test(`${reason} stops with named failures open`, async () => {
		const report = await discover(options(overrides));
		assert.deepEqual(report.unresolved, ["F1"]);
		assert.deepEqual(report.resolved, []);
		assert.match(report.summary, /stale|scope/i);
		assert.equal(report.exhausted, false);
	});

test("an unevaluated review preserves earlier evidence and stops before writing", async () => {
	const report = await discover(
		options({
			reviewers: 2,
			repair: assert.fail,
			ask: async (key, prompt, candidate) =>
				key === "review-2"
					? { revision: candidate.id, unevaluated: "Missing fixture" }
					: scriptedDiscovery(key, prompt, candidate),
		}),
	);
	assert.deepEqual(report.unresolved, ["F1"]);
	assert.match(report.summary, /Missing fixture/);
});

test("reject malformed or incomplete evidence and invalid budgets", async () => {
	for (const overrides of [
		{ rounds: Infinity },
		{ reviewers: 0 },
		{ rounds: -1 },
		{ rounds: 1.5 },
		{ ask: async () => null },
		{ repair: async () => ({ id: "bad" }) },
		{
			ask: change("review-1", (r) => {
				r.findings[0].location = " ";
			}),
		},
		{
			ask: change("review-1", (r) => {
				r.coverage = "All tests inspected";
			}),
		},
		{
			ask: change("decide-0", (r) => {
				r.dispositions[0].rationale = "";
			}),
		},
		{
			ask: change("decide-0", (r) => {
				r.dispositions = [];
			}),
		},
		{
			ask: change("confirm-1", (r) => {
				r.results[0].id = "unknown";
			}),
		},
		{
			ask: change("confirm-1", (r) => {
				r.results.push(r.results[0]);
			}),
		},
	])
		await assert.rejects(discover(options(overrides)));
});
