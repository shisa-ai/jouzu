import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { codingSmall } from "../dist/fleet/coding-small.js";

// Each edit introduces a plausible omission that the visible checks miss.
const omissions = {
	"exact-name": ["name in files", "files.get(name)"],
	"busy-time": ["max(end, stop)", "stop"],
	"picker-order": ["casefold()", "lower()"],
	"trace-page": ["len(raw) + 1", "len(text) + 1"],
	"split-bill": ["total * w % scale", "(total * w / scale) % 1"],
	"cycle-members": ["list(graph[start])", "[v for v in graph[start] if v != start]"],
	"expiry-cache": ["deadline <= now", "deadline < now"],
	"shift-plan": ["len(plan), plan", "len(plan), tuple(reversed(plan))"],
};

test("coding-small has distinct problems across development and held-out splits", () => {
	const dev = codingSmall.filter((p) => p.split === "dev");
	const held = codingSmall.filter((p) => p.split === "held-out");
	assert.equal(dev.length, 2);
	assert.ok(held.length >= 6);
	assert.equal(dev.length + held.length, codingSmall.length);
	for (const key of ["id", "task", "files", "grade", "solution"]) {
		assert.equal(new Set(codingSmall.map((p) => JSON.stringify(p[key]))).size, codingSmall.length, key);
	}
});

function run(cwd, argv) {
	assert.deepEqual(argv.slice(0, -1), ["python3", "-I", "-B", "-c"]);
	const result = spawnSync(argv[0], argv.slice(1), { cwd, encoding: "utf8", timeout: 5000 });
	assert.ifError(result.error);
	assert.equal(result.signal, null);
	if (result.status !== 0) {
		assert.equal(result.status, 1);
		assert.match(result.stderr, /AssertionError/, result.stderr);
	}
	return result;
}

for (const problem of codingSmall) {
	test(`${problem.id}: only the reference passes both smoke checks and independent grading`, (t) => {
		const { files, solution, checks, grade, task } = problem;
		for (const tree of [files, solution]) {
			assert.deepEqual(Object.keys(tree), ["solution.py"]);
			assert.ok(Buffer.byteLength(tree["solution.py"]) <= 2500);
		}
		assert.ok(checks.length > 0);
		assert.ok(![task, files["solution.py"], ...checks.map((c) => c.at(-1))].some((s) => s.includes(grade.at(-1))));
		const cwd = mkdtempSync(join(tmpdir(), "fleet-coding-"));
		t.after(() => rmSync(cwd, { recursive: true, force: true }));
		const path = join(cwd, "solution.py");
		writeFileSync(path, files["solution.py"]);
		assert.equal(run(cwd, grade).status, 1);
		assert.ok(checks.map((c) => run(cwd, c)).some((r) => r.status === 1));

		const reference = solution["solution.py"];
		const partial = reference.replace(...omissions[problem.id]);
		assert.notEqual(partial, reference);
		for (const source of [partial, reference]) {
			writeFileSync(path, source);
			for (const check of checks) {
				const result = run(cwd, check);
				assert.equal(result.status, 0, result.stderr);
			}
			const result = run(cwd, grade);
			assert.equal(result.status, source === reference ? 0 : 1, result.stderr);
		}
	});
}
