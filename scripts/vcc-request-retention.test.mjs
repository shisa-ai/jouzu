import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const contents = await readFile(new URL("../upstream/vcc-goals/runtime.ts", import.meta.url), "utf8");
const { outputFiles } = await build({
	stdin: {
		contents,
		loader: "ts",
		resolveDir: fileURLToPath(new URL("../packages/cli/node_modules/@sting8k/pi-vcc/src/core/", import.meta.url)),
	},
	bundle: true,
	platform: "node",
	format: "esm",
	write: false,
});
const { retainRequestRefs, stripRequestRefs, branchRequestIndices, goalMetadata } = await import(
	`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`
);
const user = (content) => ({ role: "user", content, ...goalMetadata({ role: "user", content }) });
const legacy = (range) =>
	`[User request recall]\nBefore continuing work, use vcc_recall range:[${range}] and read the user requests and later corrections in order. Follow pagination and expand truncated requests.\n[/User request recall]`;

test("long contracts and later corrections keep exact recall references", () => {
	const contract = Array.from(
		{ length: 30 },
		(_, i) => `Requirement ${i}: ${"exact contract detail ".repeat(20)}`,
	).join("\n");
	let summary = retainRequestRefs("", [user(contract)], [42]);
	for (let i = 0; i < 20; i++) {
		summary = retainRequestRefs(summary, [{ role: "user", jouzuGoalEligible: false }], [100 + i]);
		assert.match(summary, /expand:\[42\]/);
	}
	summary = retainRequestRefs(summary, [user("Correct the last requirement.")], [150]);
	assert.match(summary, /expand:\[42,150\]/, "entries between two requests are not part of the reference");
	assert.match(summary, /in order/);
	assert.match(summary, /later corrections/);
	assert.equal(stripRequestRefs(`${summary}\n[Session Goal]\n- retained`), "[Session Goal]\n- retained");
	assert.equal(stripRequestRefs(`${summary}\n\n---\n\n[Session Goal]\n- retained`), "[Session Goal]\n- retained");
});

test("the instruction is bounded: one read, and a named place for goal objectives", () => {
	const summary = retainRequestRefs("", [user("Request")], [3]);
	assert.match(summary, /once/);
	assert.match(summary, /\/goal/);
	assert.doesNotMatch(summary, /range:\[/);
});

test("non-English and image-only requests are eligible without inventing missing indices", () => {
	assert.match(
		retainRequestRefs("", [user("以前の条件を変更します。データを削除しないでください。")], [0]),
		/expand:\[0\]/,
	);
	assert.match(
		retainRequestRefs("", [user([{ type: "image", mimeType: "image/png", data: "fixture" }])], [5]),
		/expand:\[5\]/,
	);
	assert.equal(retainRequestRefs("", [user("Request without global index")]), "");
	assert.equal(retainRequestRefs("", [{ role: "user", jouzuGoalEligible: false }], [1]), "");
	for (const index of [undefined, -1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])
		assert.equal(retainRequestRefs("", [user("Request")], [index]), "");
});

test("a summary from an earlier version keeps its known requests and regains the rest from the branch", () => {
	assert.match(retainRequestRefs(legacy("1,1137"), []), /expand:\[1,1137\]/);
	const indices = new Map([
		["a", 1],
		["b", 40],
		["c", 1137],
		["d", 1140],
	]);
	const entry = (id, role = "user") => ({ type: "message", id, message: { role, content: "text" } });
	const branch = [entry("a"), entry("b"), entry("x", "assistant"), entry("c"), entry("d"), entry("unindexed")];
	assert.deepEqual(branchRequestIndices(branch, indices, "d"), [1, 40, 1137], "kept entries are still in context");
	assert.deepEqual(branchRequestIndices(branch, indices, undefined), [1, 40, 1137, 1140]);
	assert.deepEqual(branchRequestIndices(branch, undefined, undefined), []);
	assert.match(
		retainRequestRefs(legacy("1,1137"), [], [], branchRequestIndices(branch, indices, "d")),
		/expand:\[1,40,1137\]/,
	);
});

test("a long session lists the first and latest requests and says how many it left out", () => {
	const all = Array.from({ length: 100 }, (_, i) => i * 10);
	const summary = retainRequestRefs("", [], [], all);
	const listed = summary
		.match(/expand:\[([\d,]+)\]/)[1]
		.split(",")
		.map(Number);
	assert.equal(listed.length, 40);
	assert.deepEqual(listed.slice(0, 5), [0, 10, 20, 30, 40]);
	assert.equal(listed.at(-1), 990);
	assert.match(summary, /60 .*not listed/);
	assert.doesNotMatch(retainRequestRefs("", [], [], all.slice(0, 40)), /not listed/);
});

test("malformed prior references are ignored and nested transcript markers remain data", () => {
	for (const range of ["9,1", "9007199254740992,9007199254740993"])
		assert.equal(
			retainRequestRefs(`[User request recall]\nBefore continuing work, use vcc_recall range:[${range}]`, []),
			"",
		);
	const marker = retainRequestRefs("", [user("Request")], [5]);
	assert.equal(retainRequestRefs(marker, []), marker, "references survive a compaction with no new request");
	const transcript = `[Session Goal]\n- retained\n\n---\n\n[user]\n${marker}`;
	assert.equal(stripRequestRefs(transcript), transcript);
	assert.equal(retainRequestRefs(transcript, []), "");
});
