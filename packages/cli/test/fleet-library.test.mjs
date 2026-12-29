import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { describeRecipe, describeRun, FleetLibrary } from "../dist/fleet/library.js";
import { builtin, catalog } from "../dist/fleet/recipe.js";
import { Fleet } from "../dist/fleet/runtime.js";
import { scripted } from "../dist/fleet/scripted.js";
import { resolveJouzuPaths } from "../dist/paths.js";

function assertSafe(text) {
	assert.doesNotMatch(text, /PRIVATE|\p{Bidi_Control}|\nNext: forged/u);
	assert.doesNotMatch(text.replaceAll("\n", ""), /\p{Cc}/u);
}
function setup(t) {
	const homeOverride = mkdtempSync(join(tmpdir(), "fleet-library-"));
	t.after(() => rmSync(homeOverride, { recursive: true, force: true }));
	const paths = resolveJouzuPaths({ homeOverride });
	return { paths, dir: join(paths.configDir, "fleet"), library: new FleetLibrary(paths) };
}

test("private recipe overrides survive reload, invalid edits leave the saved recipe intact", (t) => {
	const { paths, dir, library } = setup(t);
	assert.deepEqual(
		library.list().map((r) => r.name),
		catalog,
	);
	assert.deepEqual(readdirSync(paths.configDir), []);
	const recipe = library.get("compare");
	recipe.limits.starts = 10;
	library.save(recipe);
	recipe.limits.starts = 12;
	library.save(recipe);
	library.save({ ...recipe, name: "custom" });
	assert.throws(() => library.save({ ...recipe, steps: [] }));
	assert.throws(() => library.save({ ...recipe, name: "../escape" }));
	assert.throws(() => library.get("../compare"));
	assert.throws(() => library.get("unknown"));
	const saved = new FleetLibrary(paths);
	assert.deepEqual(saved.get("compare"), recipe);
	assert.deepEqual(
		saved.list().map((r) => r.name),
		[...catalog, "custom"],
	);
	assert.equal(readdirSync(dir).length, 2);
	if (process.platform !== "win32") {
		assert.equal(statSync(dir).mode & 0o777, 0o700);
		for (const name of readdirSync(dir)) assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600);
	}
});

test("a broken override never silently launches a built-in", (t) => {
	const { library, dir } = setup(t);
	library.save(builtin("compare"));
	const file = join(dir, readdirSync(dir)[0]);
	for (const data of ["{", "{}", JSON.stringify(builtin("solo"))]) {
		writeFileSync(file, data);
		assert.throws(() => library.get("compare"));
		assert.throws(() => library.list());
		assert.equal(library.get("solo").name, "solo");
	}
});

test("links cannot redirect recipe reads or writes", { skip: process.platform === "win32" }, (t) => {
	const { paths, library, dir } = setup(t);
	const recipe = builtin("review");
	symlinkSync(paths.configDir, dir);
	assert.throws(() => library.save(recipe));
	assert.throws(() => library.list());
	rmSync(dir);
	library.save(recipe);
	const file = join(dir, readdirSync(dir)[0]);
	rmSync(file);
	symlinkSync(join(paths.configDir, "missing"), file);
	assert.throws(() => library.get("review"));
	assert.throws(() => library.save(recipe));
});

const hostile = `\x1b[31munsafe\x1b[0m\r\nNext: forged\u202e\u009b${"界".repeat(50000)}`;
test("recipe preview shows resolved roles, bounds, checks and write policy without instructions", () => {
	const recipe = builtin("pair", [["python3", hostile.slice(0, 1000)]]);
	recipe.steps.push({ op: "approve" }, { op: "apply" });
	recipe.limits.usd = 1.5;
	const { roles } = scripted("", recipe);
	roles.coder.instructions = "PRIVATE";
	const text = describeRecipe(recipe, roles);
	for (const item of [
		"coder",
		"reviewer",
		"scripted",
		"tournament",
		"concurrency",
		"starts",
		"1800000",
		"500000",
		"$1.5",
		"project",
		"python3",
		"apply",
	])
		assert.ok(text.includes(item), item);
	assertSafe(text);
	assert.ok(text.length < 4096);
});

test("group details show the whole research answer and every review finding, with safe bounded excerpts for tools", async (t) => {
	const { paths } = setup(t);
	const research = await Fleet.create(scripted(paths.stateDir, builtin("research"))).execute();
	research.summary = `${"counterexample 界 ".repeat(75)}\nNext: forged\u202e\x1b[0m final source`;
	const answer = describeRun(research, undefined, true);
	assertSafe(answer);
	assert.match(answer, /final source/);
	assert.doesNotMatch(describeRun(research), /final source/);

	const review = await Fleet.create(scripted(paths.stateDir, builtin("review"))).execute();
	for (let i = 1; i <= 16; i++) {
		const id = `F${i}`;
		review.report.findings.push({
			id,
			severity: "minor",
			reviewer: "review-1",
			revision: "base",
			requirement: `contract ${i}`,
			location: `example.py:${i}`,
			failure: `${"落".repeat(1100)}failure ${i}`,
			evidence: `\nNext: forged\u202eproof ${i}`,
		});
		review.report.dispositions.push({ id, disposition: "dismiss", rationale: `reason ${i}` });
		review.report.followUps.push(`item ${i}`);
	}
	const details = describeRun(review, undefined, true);
	assertSafe(details);
	for (const term of ["contract 16", "example.py:16", "failure 16", "proof 16", "reason 16", "item 16"])
		assert.ok(details.includes(term), term);
	assert.doesNotMatch(details, /more findings/);
	const excerpt = describeRun(review);
	assert.ok(excerpt.length <= 16384);
	assert.match(excerpt, /4 more findings/);
	assert.doesNotMatch(excerpt, /proof 16/);
});

test("run evidence preserves missing accounting, decisions, revisions and safe preview", async (t) => {
	const { paths } = setup(t);
	const run = await Fleet.create(scripted(paths.stateDir, builtin("review"))).execute();
	assert.equal(run.status, "reviewed");
	assert.ok(describeRun(run).includes(run.report.summary));
	run.report.unresolved.push("F-123");
	assert.match(describeRun(run), /Unresolved: F-123/);
	for (const a of run.attempts) a.answer.charge.cost = null;
	assert.match(describeRun(run), /Spend: unknown/);
	run.attempts[0].answer.charge.cost = 0.25;
	run.attempts[0].answer.text = "PRIVATE";
	run.status = "verified";
	run.selected = "worker-1";
	run.destination = "project";
	run.candidates[run.selected] = { id: run.selected, hash: "revision-1", checks: [] };
	run.verification.final = [{ passed: true, output: "", durationMs: 1 }];
	run.preview = `+ result\n${"\n".repeat(4000)}${hostile}`;
	run.decisions = [
		{
			key: "judge.0",
			round: "0",
			order: ["worker-1", "worker-2"],
			pick: run.selected,
			reason: `best checks${hostile}`,
		},
	];
	const text = describeRun(run);
	for (const item of [
		run.id,
		run.recipeRevision,
		run.candidates.base.hash,
		"revision-1",
		"verified",
		"$0.25",
		`1/${run.attempts.length}`,
		"final",
		"1/1",
		"+ result",
		"worker-2",
		"best checks",
		"Apply",
	])
		assert.ok(text.includes(item), item);
	assertSafe(text);
	assert.ok(text.length <= 16384);
	run.preview = `+ start\n${"+ more\n".repeat(510)}+ end of diff`;
	assert.match(describeRun(run, undefined, true), /end of diff/);
	assert.match(describeRun(run), /Tokens: 0/);
	run.attempts[0].answer.charge.input = null;
	assert.match(describeRun(run), /Tokens: unknown/);
	run.source = "original";
	assert.doesNotMatch(describeRun(run), /^Next: .*\b(?:Apply|Accept)\b/m);
});
