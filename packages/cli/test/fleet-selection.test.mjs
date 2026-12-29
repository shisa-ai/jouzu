import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as nodeTest } from "node:test";
import {
	builtin,
	callRange,
	catalog,
	detectChecks,
	formatCommand,
	parseCommand,
	parseRecipe,
	selectors,
} from "../dist/fleet/recipe.js";
import { Fleet } from "../dist/fleet/runtime.js";
import { scripted } from "../dist/fleet/scripted.js";
import { sandboxProblem } from "../dist/fleet/workspace.js";

const skip = sandboxProblem() ?? false;
const test = (title, fn) => nodeTest(title, { skip }, fn);
const good = { changes: { "solution.py": "def result(i): return i\n" } };
const bad = { changes: { "solution.py": "def result(i): return -2\n" } };

/** `replies` maps a call key to a reply, or to raw text, or to a list with one entry per try. */
function setup(t, replies = {}, name = "compare", change = () => {}) {
	const root = mkdtempSync(join(tmpdir(), "fleet-select-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const recipe = builtin(name);
	change(recipe);
	const config = scripted(root, recipe);
	const keys = [];
	const start = config.driver.start;
	config.driver.start = async (request) => {
		const tries = keys.filter((key) => key === request.key).length;
		keys.push(request.key);
		const answer = await start(request);
		let reply = replies[request.key];
		if (Array.isArray(reply)) reply = reply[Math.min(tries, reply.length - 1)];
		if (reply?.error) return { ...answer, error: reply.error };
		if (reply !== undefined) answer.text = typeof reply === "string" ? reply : JSON.stringify(reply);
		return answer;
	};
	return { config, keys, run: Fleet.create(config) };
}
const judges = (keys) => keys.filter((key) => key.startsWith("judge")).length;

test("no judge runs when one candidate or none passes the checks", async (t) => {
	const one = setup(t);
	const s = await one.run.execute();
	assert.equal(s.status, "verified");
	assert.equal(s.selected, "worker-3");
	assert.equal(one.keys.length, 4);
	assert.match(s.decisions[0].reason, /only candidate/);

	const none = setup(t, { "worker-0": bad, "worker-1": bad, "worker-2": bad, "worker-3": bad });
	const failed = await none.run.execute();
	assert.equal(failed.status, "abstained");
	assert.equal(failed.selected, undefined);
	assert.equal(judges(none.keys), 0);
	assert.match(failed.summary, /No candidate passed/);
});

test("one judge compares only the candidates that passed", async (t) => {
	const { run, keys } = setup(t, { "worker-1": good, "judge.0.0": { pick: 1, reason: "Clearer." } });
	const s = await run.execute();
	assert.equal(judges(keys), 1);
	assert.deepEqual([...s.decisions[0].order].sort(), ["worker-1", "worker-3"]);
	assert.equal(s.selected, s.decisions[0].order[1]);
	assert.equal(s.status, "verified");
});

test("a worker that returns nothing usable is retried, then set aside", async (t) => {
	const retried = setup(t, { "worker-0": ["not json", good] });
	const s = await retried.run.execute();
	assert.equal(s.status, "verified");
	assert.equal(s.missing, undefined);
	assert.equal(retried.keys.filter((key) => key === "worker-0").length, 2);

	const lost = setup(t, { "worker-0": "not json", "worker-1": { error: "Output token limit reached." } });
	const survived = await lost.run.execute();
	assert.equal(survived.status, "verified");
	assert.equal(survived.selected, "worker-3");
	assert.deepEqual(survived.pool, ["worker-2", "worker-3"]);
	assert.match(survived.missing["worker-0"], /Invalid JSON/);
	assert.match(survived.missing["worker-1"], /token limit/);

	const all = Object.fromEntries([0, 1, 2, 3].map((i) => [`worker-${i}`, "not json"]));
	const failed = await setup(t, all).run.execute();
	assert.equal(failed.status, "failed");
	assert.match(failed.error, /No worker returned a usable patch.*Invalid JSON/);
});

test("a judge without a usable answer does not discard passing work", async (t) => {
	for (const reply of ["not json", { pick: 7, reason: "x" }, { error: "Request timed out." }]) {
		const { run } = setup(t, { "worker-1": good, "judge.0.0": reply });
		const s = await run.execute();
		assert.equal(s.status, "verified", s.error);
		assert.equal(s.selected, "worker-1");
		assert.match(s.decisions.at(-1).reason, /earliest candidate that passed/);
	}
	const { run } = setup(t, { "worker-1": good, "judge.0.0": { pick: null, reason: "Neither is right." } });
	const abstained = await run.execute();
	assert.equal(abstained.status, "abstained");
	assert.equal(abstained.selected, undefined);
});

test("adaptive stops after one passing attempt and otherwise judges only passing ones", async (t) => {
	const early = setup(t, { "worker-0": good }, "adaptive");
	assert.equal((await early.run.execute()).selected, "worker-0");
	assert.equal(early.keys.length, 1);
	const later = setup(t, { "worker-0": "not json" }, "adaptive");
	const s = await later.run.execute();
	assert.equal(s.selected, "worker-3", s.error);
	assert.equal(judges(later.keys), 0);
});

test("a cross-test that treats every candidate alike is not evidence", async (t) => {
	const use = (recipe) => Object.assign(recipe.steps[2], { strategy: "cross-test" });
	for (const [script, shown] of [
		["raise SystemExit(1)", false],
		["import solution", false],
		["import solution,sys;sys.exit('# b' not in open('solution.py').read())", true],
	]) {
		const reply = { changes: { "solution.py": "def result(i): return i\n# b\n" } };
		const { config, run } = setup(t, { "worker-1": reply, cross: { script } }, "compare", use);
		let extra;
		const start = config.driver.start;
		run.driver.start = async (request) => {
			if (request.key.startsWith("judge")) ({ extra } = JSON.parse(request.prompt));
			return start(request);
		};
		await run.execute();
		assert.equal(Boolean(extra), shown, script);
	}
});

test("a tournament accepts an odd number of candidates", async (t) => {
	const { run, keys } = setup(t, { "worker-0": good, "worker-1": good }, "compare", (recipe) =>
		Object.assign(recipe.steps[2], { strategy: "tournament" }),
	);
	const s = await run.execute();
	assert.equal(s.status, "verified", s.error);
	assert.equal(judges(keys), 2);
});

test("a finished run can be kept or discarded after its deadline", async (t) => {
	const { run } = setup(t);
	await run.execute();
	run.state.deadline = Date.now() - 1000;
	run.driver.check = () => "cancelled";
	await run.accept();
	assert.equal(run.state.status, "accepted");
});

test("replay keeps the reason a worker is missing", async (t) => {
	const { run, config } = setup(t, { "worker-0": "not json" });
	const s = await run.execute();
	const again = await Fleet.replay(config, s).execute();
	assert.equal(again.selected, s.selected, again.error);
	assert.match(again.missing["worker-0"], /Invalid JSON/);
});

test("models see only the chosen files while checks use the whole project", async (t) => {
	const secret = "PRIVATE_NOTE";
	const base = setup(t, {}, "solo");
	const prompts = [];
	const start = base.config.driver.start;
	const launch = (reply) => {
		const config = {
			...base.config,
			files: { ...base.config.files, "other.py": `# ${secret}\nvalue = 1\n` },
			visible: ["solution.py"],
		};
		config.recipe.suites.project = [["python3", "-B", "-c", "import other, solution; assert other.value == 1"]];
		config.driver.start = async (request) => {
			prompts.push(request.prompt);
			const answer = await start(request);
			return reply ? { ...answer, text: JSON.stringify(reply) } : answer;
		};
		return Fleet.create(config).execute();
	};
	const s = await launch();
	assert.equal(s.status, "verified", s.error);
	assert.ok(prompts.every((prompt) => !prompt.includes(secret)));
	assert.match(prompts[0], /other files that are not shown/);
	const blind = await launch({ changes: { "other.py": "value = 1\n" } });
	assert.equal(blind.status, "failed");
	assert.match(blind.error, /not shown: other\.py/);
});

test("limits that cannot finish a run stop it before any model call", async (t) => {
	const { config, keys } = setup(t);
	const tryWith = (change) => {
		const next = { ...config, recipe: structuredClone(config.recipe), roles: structuredClone(config.roles) };
		change(next);
		return () => Fleet.create(next);
	};
	assert.throws(
		tryWith((c) => {
			c.recipe.limits.starts = 3;
		}),
		/at least 4 model calls/,
	);
	assert.throws(
		tryWith((c) => {
			c.files = { "solution.py": "x".repeat(49000) };
		}),
		/Choose fewer files/,
	);
	assert.throws(
		tryWith((c) => {
			c.files = { "solution.py": "x".repeat(36000) };
			c.roles.reviewer.context = 60000;
		}),
		/reviewer: reading 4 copies/,
	);
	assert.deepEqual(keys, []);
});

test("the call range shown for each recipe matches what it uses", async (t) => {
	for (const name of catalog) {
		const { run, keys } = setup(t, {}, name);
		await run.execute();
		const { min, max } = callRange(run.state.recipe);
		assert.ok(keys.length >= min && keys.length <= max, `${name}: ${keys.length} is outside ${min}-${max}`);
	}
	for (const strategy of selectors) {
		const replies = Object.fromEntries([0, 1, 2, 3].map((i) => [`worker-${i}`, good]));
		const { run, keys } = setup(t, replies, "compare", (recipe) => Object.assign(recipe.steps[2], { strategy }));
		await run.execute();
		assert.ok(keys.length <= callRange(run.state.recipe).max, `${strategy}: ${keys.length}`);
	}
});

nodeTest("stored recipes without the checks-first setting parse to the current default", () => {
	const recipe = JSON.parse(JSON.stringify(builtin("compare")));
	delete recipe.steps[2].checksFirst;
	assert.equal(parseRecipe(recipe).steps[2].checksFirst, true);
});

nodeTest("project checks are found from its tests, and commands keep their words", () => {
	assert.equal(detectChecks({ "a.py": "" }), undefined);
	assert.match(detectChecks({ "test_a.py": "" })[0].at(-1), /unittest/);
	// unittest would find no tests in a folder that is not a package.
	assert.equal(detectChecks({ "scripts/test_a.py": "" }), undefined);
	assert.equal(detectChecks({ "pkg/__init__.py": "", "pkg/test_a.py": "" }).length, 1);
	assert.equal(detectChecks({ "test_a.py": "", "a.test.js": 'require("node:test")' }).length, 2);
	assert.deepEqual(detectChecks({ "a.test.mjs": 'import test from "node:test";' }), [["node", "--test"]]);
	assert.equal(detectChecks({ "a.test.js": 'import { test } from "vitest";' }), undefined);
	assert.deepEqual(parseCommand(`node --test "my file.mjs" 'x y' a"b c"d`), [
		"node",
		"--test",
		"my file.mjs",
		"x y",
		"ab cd",
	]);
	for (const argv of [
		["node", "--test"],
		["sh", "-c", 'a "b" && c\\d'],
		["x", ""],
	])
		assert.deepEqual(parseCommand(formatCommand(argv)), argv);
	for (const command of ["", "  ", "a && b", "a | b", 'a "b']) assert.throws(() => parseCommand(command));
});
