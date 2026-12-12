import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { applyInstalledVccGoals, applyVccGoals } from "./apply-vcc-goals.mjs";
import { transforms } from "./vcc-goals-transform.mjs";

const packageRoot = resolve("packages/cli/node_modules/@sting8k/pi-vcc");
async function load(t) {
	const temp = await mkdtemp(join(tmpdir(), "jouzu-vcc-goals-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const outfile = join(temp, "vcc.mjs");
	await build({
		stdin: {
			contents: `export { compile, compileRanked } from ${JSON.stringify(join(packageRoot, "src/core/summarize.ts"))}; export { normalize } from ${JSON.stringify(join(packageRoot, "src/core/normalize.ts"))}; export { filterNoise } from ${JSON.stringify(join(packageRoot, "src/core/filter-noise.ts"))}; export { extractGoals } from ${JSON.stringify(join(packageRoot, "src/core/jouzu-goals.ts"))}; export { normalizeToolParams, parseToolRequest } from ${JSON.stringify(join(packageRoot, "src/core/recall-request.ts"))}; export { openRecallView, runRecall } from ${JSON.stringify(join(packageRoot, "src/core/recall-run.ts"))};`,
			resolveDir: packageRoot,
		},
		bundle: true,
		platform: "node",
		format: "esm",
		outfile,
	});
	return import(pathToFileURL(outfile).href);
}
const user = (content, eligible = true) => ({ role: "user", content, jouzuGoalEligible: eligible });
const goalSection = (summary) => summary.match(/\[Session Goal\]\n([\s\S]*?)(?=\n\[|\n---|$)/)?.[1] ?? "";

test("long request recall boundary survives compiler merges and later scope corrections", async (t) => {
	const { compile } = await load(t);
	const request = Array.from({ length: 30 }, (_, i) => `${i}. ${"詳細な要件を保持してください。".repeat(30)}`).join(
		"\n",
	);
	let summary = compile({ messages: [user(request)], sourceIndices: [42] });
	for (let i = 0; i < 15; i++) {
		summary = compile({
			previousSummary: summary,
			messages: [user("Automated output\n".repeat(180), false)],
			sourceIndices: [50 + i],
		});
		assert.match(summary, /expand:\[42\]/);
		assert.equal(summary.split("[User request recall]").length, 2);
	}
	summary = compile({
		previousSummary: summary,
		messages: [user("変更: 最後の条件だけを取り消し、他の要件は維持してください。")],
		sourceIndices: [90],
	});
	assert.match(summary, /expand:\[42,90\]/);
	assert.match(summary, /Before continuing work/);
	assert.doesNotMatch(summary, /\[\/User request recall\]\n\n---\n\n---/);
});

test("ranked compaction retains image-only requests and references before noise filtering", async (t) => {
	const { compile, compileRanked } = await load(t);
	for (const compiler of [compile, compileRanked]) {
		const image = {
			role: "user",
			content: [{ type: "image", mimeType: "image/png", data: "fixture" }],
			jouzuGoalEligible: true,
		};
		let summary = compiler({ messages: [image], sourceIndices: [0] });
		assert.match(summary, /expand:\[0\]/);
		summary = compiler({
			previousSummary: summary,
			messages: [user("Continue from where you left off. Keep the data."), user("notification", false)],
			sourceIndices: [42, 99],
		});
		assert.match(summary, /expand:\[0,42\]/);
		const withoutIndices = compiler({ previousSummary: summary, messages: [user("No global index")] });
		assert.match(withoutIndices, /expand:\[0,42\]/);
		assert.equal(withoutIndices.split("[User request recall]").length, 2);
		assert.doesNotMatch(withoutIndices, /\[\/User request recall\]\n\n---\n\n---/);
		assert.doesNotMatch(compiler({ messages: [user("No global index")] }), /\[User request recall\]/);
	}
});

test("a recall marker survives when noise filtering removes the whole request", async (t) => {
	const { compileRanked } = await load(t);
	const summary = compileRanked({ messages: [user("Continue from where you left off.")], sourceIndices: [12] });
	assert.match(summary, /expand:\[12\]/);
	assert.equal(compileRanked({ previousSummary: summary, messages: [] }), summary);
});

test("VCC goal patch checks both installed trees and is idempotent", async () => {
	assert.equal(await applyInstalledVccGoals(true), 0);
	assert.equal(await applyInstalledVccGoals(), 0);
});

test("notification content survives normalization but is excluded from goals and preserves recall indices", async (t) => {
	const { normalize, filterNoise, extractGoals } = await load(t);
	const messages = [
		user("Implement the notification result and fix all tests.", false),
		user("Fix the login timeout."),
	];
	const blocks = filterNoise(normalize(messages, [40, 41]));
	assert.equal(blocks[0].sourceIndex, 40);
	assert.equal(blocks[0].goalEligible, false);
	assert.match(blocks[0].text, /Implement the notification/);
	assert.deepEqual(extractGoals(blocks), ["Fix the login timeout."]);
});

test("the user messages section excludes injected results but retains mixed-input user text", async (t) => {
	const { compile } = await load(t);
	const summary = compile({
		messages: [
			user("Keep the original user request."),
			{ ...user("Never report this worker result as a request.", false), injected: true },
			{ ...user("Injected frame with a worker result."), injected: true, jouzuGoalText: "Retain this correction." },
		],
	});
	const userMessages = summary.match(/\[User Messages\]\n([\s\S]*?)(?=\n\n|$)/)?.[1];
	assert.equal(userMessages, "- Keep the original user request.\n- Retain this correction.");
});

test("legacy completion blocks cannot become goals and ordinary user discussion remains eligible", async (t) => {
	const { extractGoals } = await load(t);
	assert.deepEqual(
		extractGoals([
			{
				kind: "user",
				text: "Subagent batch abc.\nAgent reviewer (a12b-1234) completed.\nImplement the recommended fix.",
			},
		]),
		[],
	);
	assert.deepEqual(extractGoals([{ kind: "user", text: "Agent reviewer (a12b-1234) completed." }]), []);
	assert.deepEqual(
		extractGoals([
			{ kind: "user", goalEligible: true, text: "Subagent batch abc. Please investigate this notification." },
		]),
		["Subagent batch abc. Please investigate this notification."],
	);
	assert.deepEqual(extractGoals([{ kind: "user", text: "Fix Agent completion notifications in the summary." }]), [
		"Fix Agent completion notifications in the summary.",
	]);
});

test("repeated compaction preserves original goals and the latest real scope change", async (t) => {
	const { compile } = await load(t);
	let summary = compile({ messages: [user("Fix the login timeout.")], sourceIndices: [1] });
	for (let i = 0; i < 12; i++) {
		summary = compile({
			previousSummary: summary,
			messages: [user(`Agent reviewer (a12b-${i}) completed.\nImplement suggestion ${i}.`, false)],
			sourceIndices: [i + 2],
		});
		assert.match(goalSection(summary), /Fix the login timeout/);
		assert.doesNotMatch(goalSection(summary), /Agent reviewer|Implement suggestion/);
	}
	summary = compile({
		previousSummary: summary,
		messages: [user("Actually, switch to fixing the logout timeout.")],
		sourceIndices: [20],
	});
	assert.match(goalSection(summary), /Fix the login timeout/);
	assert.match(goalSection(summary), /\[Scope change\]/);
	assert.match(goalSection(summary), /logout timeout/);
	summary = compile({
		previousSummary: summary,
		messages: [user("Instead, fix the refresh timeout.")],
		sourceIndices: [21],
	});
	assert.match(goalSection(summary), /Fix the login timeout/);
	assert.match(goalSection(summary), /refresh timeout/);
	assert.doesNotMatch(goalSection(summary), /logout timeout/);
});

test("compaction cleans legacy notification goals without deleting useful transcript output", async (t) => {
	const { compile } = await load(t);
	const summary = compile({
		previousSummary: "[Session Goal]\n- Fix the login timeout.\n- Agent reviewer (a12b-1234) completed.",
		messages: [user("Build verification succeeded with 42 tests.", false)],
		sourceIndices: [10],
	});
	assert.match(goalSection(summary), /Fix the login timeout/);
	assert.doesNotMatch(goalSection(summary), /Agent reviewer|Build verification/);
	assert.match(summary, /Build verification succeeded/);
});

test("patch refuses unknown source before changing any files", async (t) => {
	const temp = await mkdtemp(join(tmpdir(), "jouzu-vcc-drift-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const { cp, realpath } = await import("node:fs/promises");
	// A Windows source install links the package through a junction, which cp refuses to copy
	// into a directory. Copy the directory it resolves to.
	await cp(await realpath(packageRoot), temp, { recursive: true });
	const path = join(temp, "src/core/normalize.ts");
	const source = await readFile(path, "utf8");
	await writeFile(path, `${source}\n// unexpected change\n`);
	await assert.rejects(applyVccGoals(temp), /source hash differs/);
	assert.equal(await readFile(path, "utf8"), `${source}\n// unexpected change\n`);
	assert.throws(() => transforms["src/core/normalize.ts"]("unknown source"), /source anchor differs/);
});

test("status updates do not replace the latest scope change", async (t) => {
	const { compile } = await load(t);
	let summary = compile({ messages: [user("Fix the login timeout.")] });
	for (const text of [
		"Actually, fix the logout timeout.",
		"The regression suite is green.",
		"The build passed.",
		"The test passed.",
	]) {
		summary = compile({ previousSummary: summary, messages: [user(text)] });
	}
	summary = compile({ previousSummary: summary, messages: [user("Build verification succeeded.", false)] });
	assert.match(goalSection(summary), /Fix the login timeout/);
	assert.match(goalSection(summary), /fix the logout timeout/);
	assert.doesNotMatch(goalSection(summary), /suite is green|Build verification|The build passed|The test passed/);
	const sameWindow = compile({
		messages: [
			user("Fix the login timeout."),
			user("Actually, fix the logout timeout."),
			user("The build passed."),
			user("The test passed."),
		],
	});
	assert.match(goalSection(sameWindow), /fix the logout timeout/);
	assert.doesNotMatch(goalSection(sameWindow), /The build passed|The test passed/);
	summary = compile({ previousSummary: summary, messages: [user("Please build the recovery command.")] });
	assert.match(goalSection(summary), /Please build the recovery command/);
});

test("original requirements and all scope bullets survive their independent caps", async (t) => {
	const { compile } = await load(t);
	const original = Array.from({ length: 6 }, (_, i) => `Implement original requirement ${i}.`);
	const changes = [
		"Actually, fix the logout timeout.",
		"Preserve the session cookie.",
		"Keep the existing retry limit.",
	];
	let summary = compile({ messages: [user(original.join("\n")), user(changes.join("\n"))] });
	for (let i = 0; i < 4; i++) {
		summary = compile({ previousSummary: summary, messages: [user("Agent reviewer (a12b-1234) completed.", false)] });
		for (const line of [...original, ...changes]) assert.ok(goalSection(summary).includes(line), line);
	}
});

test("fresh wrapped scope instructions retain their complete qualification", async (t) => {
	const { compile } = await load(t);
	const change =
		"Actually, fix the logout timeout while preserving the existing authentication behavior for every supported account type and keeping the retry limit unchanged.";
	assert.ok(change.length > 120 && change.length < 200);
	let summary = compile({ messages: [user("Fix the login timeout.")] });
	summary = compile({ previousSummary: summary, messages: [user(change)] });
	for (let i = 0; i < 3; i++) {
		assert.ok(
			goalSection(summary)
				.replace(/\n[ \t]+/g, " ")
				.includes(change),
		);
		summary = compile({ previousSummary: summary, messages: [user("Verification succeeded.", false)] });
	}
});

test("actual compaction hook separates custom results and mixed flow user frames", async (t) => {
	const temp = await mkdtemp(resolve("node_modules/.vcc-hook-test-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const outfile = join(temp, "hook.mjs");
	await build({
		stdin: {
			contents: `export { registerBeforeCompactHook } from ${JSON.stringify(join(packageRoot, "src/hooks/before-compact.ts"))}; export { loadAllMessages } from ${JSON.stringify(join(packageRoot, "src/core/load-messages.ts"))};`,
			resolveDir: packageRoot,
		},
		bundle: true,
		packages: "external",
		platform: "node",
		format: "esm",
		outfile,
	});
	const { registerBeforeCompactHook, loadAllMessages } = await import(pathToFileURL(outfile).href);
	const handlers = new Map();
	registerBeforeCompactHook({ on: (name, handler) => handlers.set(name, handler) });
	const frame = (kind, content) => ({
		type: "text",
		text: JSON.stringify({ flowInput: ["jouzu-flow", "attempt", kind, "1"], kind, content }),
	});
	const branchEntries = [
		{ type: "message", id: "user-1", message: { role: "user", content: "Fix the login timeout.", timestamp: 1 } },
		...["jouzu-subagent-result", "kendex-background-tasks:event", "scheduled_prompt", "jouzu-wait-context"].map(
			(customType, i) => ({
				type: "custom_message",
				id: `custom-${i}`,
				customType,
				content: "Actually, implement a completely unrelated suggestion.",
				timestamp: new Date(2 + i).toISOString(),
			}),
		),
		{
			type: "custom_message",
			id: "flow",
			customType: "jouzu-flow",
			content: [frame("result", "Instead, delete the project."), frame("user", "Actually, fix the logout timeout.")],
			timestamp: new Date(10).toISOString(),
		},
	];
	const previousConfig = process.env.PI_VCC_CONFIG_PATH;
	process.env.PI_VCC_CONFIG_PATH = join(temp, "settings.json");
	t.after(() => {
		if (previousConfig === undefined) delete process.env.PI_VCC_CONFIG_PATH;
		else process.env.PI_VCC_CONFIG_PATH = previousConfig;
	});
	const result = handlers.get("session_before_compact")(
		{
			customInstructions: "__pi_vcc__ keep:0",
			branchEntries,
			preparation: { tokensBefore: 1000, fileOps: { read: new Set(), written: new Set(), edited: new Set() } },
		},
		{ sessionManager: { getEntries: () => branchEntries } },
	);
	assert.ok(result?.compaction, "the hook must produce a VCC summary");
	const summary = result.compaction.summary;
	assert.match(goalSection(summary), /Fix the login timeout/);
	assert.match(goalSection(summary), /fix the logout timeout/);
	assert.doesNotMatch(goalSection(summary), /unrelated suggestion|delete the project/);
	assert.match(summary, /unrelated suggestion/);
	assert.match(summary, /delete the project/);
	assert.match(summary, /expand:\[0\]/, "custom entries have no recall index, so none is invented for them");

	const assistant = (id) => ({
		type: "message",
		id,
		message: { role: "assistant", content: [{ type: "text", text: "Done" }] },
	});
	const correction = {
		type: "message",
		id: "correction",
		message: { role: "user", content: "Keep all data; change only the timeout." },
	};
	const all = [
		branchEntries[0],
		assistant("reply"),
		{ type: "message", id: "off-path", message: { role: "user", content: "An abandoned branch" } },
		correction,
		assistant("final"),
	];
	const next = handlers.get("session_before_compact")(
		{
			customInstructions: "__pi_vcc__ keep:0",
			branchEntries: [all[0], all[1], correction, all[4]],
			preparation: {
				previousSummary: summary,
				tokensBefore: 1000,
				fileOps: { read: new Set(), written: new Set(), edited: new Set() },
			},
		},
		{ sessionManager: { getEntries: () => all } },
	);
	assert.match(next.compaction.summary, /expand:\[0,3\]/, "references use global file order, not branch positions");
	const history = join(temp, "session.jsonl");
	await writeFile(history, `${all.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
	const recalled = loadAllMessages(history, true, new Set(["user-1", "reply", "correction", "final"]));
	assert.equal(recalled.rendered.find((entry) => entry.index === 0).summary, "Fix the login timeout.");
	assert.equal(recalled.rendered.find((entry) => entry.index === 3).summary, correction.message.content);
	assert.ok(!recalled.rendered.some((entry) => entry.index === 2), "recall respects the active lineage");
});

test("declarative user instructions become scope changes instead of being dropped", async (t) => {
	const { compile } = await load(t);
	let summary = compile({
		messages: [user("(we can use `hf` and `gh` to look at stuff if we don't have it locally)")],
		sourceIndices: [1],
	});
	summary = compile({
		previousSummary: summary,
		messages: [
			user(
				"i've created a new demo-service git repo - check out our other repos, we want to have our git hygiene and workflow stuff setup for this repo.",
			),
		],
		sourceIndices: [2],
	});
	assert.match(goalSection(summary), /\[Scope change\]/);
	assert.match(goalSection(summary), /demo-service git repo/);
	assert.match(goalSection(summary), /hf/);
	summary = compile({
		previousSummary: summary,
		messages: [user("our gpus are idle, why is this the case?")],
		sourceIndices: [3],
	});
	assert.match(goalSection(summary), /our gpus are idle/);
	assert.match(goalSection(summary), /hf/);
});

test("legacy batch results with trailing status text cannot become goals", async (t) => {
	const { extractGoals } = await load(t);
	assert.deepEqual(
		extractGoals([
			{
				kind: "user",
				text: "Subagent batch f2c63804-bb9f-4957-81b5-3990dc9256b1. Agents: 3 finished — completed 3, failed 0, cancelled 0,\ninterrupted 0.\nAgent reviewer (b396d007-39ed-455b-b617-c312f2c9a389) completed.",
			},
		]),
		[],
	);
	assert.deepEqual(
		extractGoals([{ kind: "user", text: "0 omitted; use subagent list for IDs and subagent read for output." }]),
		[],
	);
});

test("bare status sentences are not scope changes and do not hide a later instruction", async (t) => {
	const { compile } = await load(t);
	let summary = compile({ messages: [user("Fix the login timeout.")], sourceIndices: [1] });
	summary = compile({
		previousSummary: summary,
		messages: [user("The build passed.\nThe tests are green.")],
		sourceIndices: [2],
	});
	assert.doesNotMatch(goalSection(summary), /build passed|tests are green/);
	summary = compile({
		previousSummary: summary,
		messages: [user("our gpus are idle, why is this the case?")],
		sourceIndices: [3],
	});
	assert.match(goalSection(summary), /our gpus are idle/);
	assert.match(goalSection(summary), /Fix the login timeout/);
});

test("listed follow-up requirements survive within and across compaction windows", async (t) => {
	const { compile } = await load(t);
	const first = user("Fix the login timeout.");
	for (const followup of [
		"1. Fix the logout timeout.\n2. Preserve the session cookie.",
		"- Fix the logout timeout.\n- Preserve the session cookie.",
	]) {
		const sameWindow = compile({ messages: [first, user(followup)], sourceIndices: [1, 2] });
		const crossWindow = compile({
			previousSummary: compile({ messages: [first], sourceIndices: [1] }),
			messages: [user(followup)],
			sourceIndices: [2],
		});
		assert.equal(goalSection(sameWindow).trim(), goalSection(crossWindow).trim());
		for (const requirement of ["Fix the login timeout.", "Fix the logout timeout.", "Preserve the session cookie."])
			assert.ok(goalSection(sameWindow).includes(requirement), requirement);
	}
});

test("same-window instructions survive regardless of language or phrasing", async (t) => {
	const { compile } = await load(t);
	for (const instruction of [
		"please rerun the cache benchmark.",
		"请把缓存基准测试跑一遍，然后汇报结果。",
		"キャッシュのベンチマークを実行してください。",
		"캐시 벤치마크를 실행해 주세요.",
		"our gpus are idle, why is this the case?",
	]) {
		const summary = compile({ messages: [user("Fix the login timeout."), user(instruction)] });
		assert.match(goalSection(summary), /\[Scope change\]/, instruction);
		assert.ok(goalSection(summary).includes(instruction), instruction);
	}
});

test("recall reads a placeholder range as the omission it stands for", async (t) => {
	const { normalizeToolParams, parseToolRequest } = await load(t);
	const parse = (args) => parseToolRequest(normalizeToolParams(args));
	// What a provider that requires every declared property makes the model send.
	const filled = { expand: [], mode: "hybrid", page: 1, query: "", range: [0, 0], scope: "lineage" };
	for (const range of [[0, 0], [], null]) {
		const search = parse({ ...filled, query: "login timeout", range });
		assert.deepEqual(search.action, { kind: "search", query: "login timeout", page: 1 }, JSON.stringify(range));
		assert.equal(search.ignored, undefined);
		assert.equal(search.dropped, undefined);
		const expand = parse({ ...filled, expand: [4], range });
		assert.deepEqual(expand.action, { kind: "expand", indices: [4] });
		assert.equal(expand.ignored, undefined);
		assert.equal(parse({ ...filled, mode: "touched", range }).action.kind, "touched");
	}
	const declined = { query: null, range: null, expand: null, page: null, scope: null, mode: null };
	assert.deepEqual(parse({ ...declined, query: "x" }), parse({ query: "x" }));
	assert.equal(parse(declined).action.kind, "recent");
	// Entry #0 stays reachable, and a real range still runs alone.
	assert.deepEqual(parse(filled).action, { kind: "range", range: [0, 0], page: 1 });
	assert.deepEqual(parse({ ...filled, range: [0, 5] }).action.range, [0, 5]);
});

/** A session with a system entry at #0, as Pi writes it, and user requests at #1 and #3. */
async function recallSession(t, { systemEntry = true, firstRequest = "Fix the login timeout" } = {}) {
	const api = await load(t);
	const temp = await mkdtemp(join(tmpdir(), "jouzu-vcc-recall-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const entries = [
		...(systemEntry ? [{ role: "system", content: "Instructions" }] : []),
		{ role: "user", content: firstRequest },
		{ role: "assistant", content: [{ type: "text", text: "Login fixed" }] },
		{ role: "user", content: "Now fix logout" },
		{ role: "assistant", content: [{ type: "text", text: "Logout fixed" }] },
	].map((message, index) => ({ type: "message", id: `entry-${index}`, message }));
	const history = join(temp, "session.jsonl");
	await writeFile(history, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
	const hints = { outOfRange: () => "Use another page.", nextPage: () => "" };
	const manager = { getBranch: () => [] };
	return (args) => {
		const request = api.parseToolRequest(api.normalizeToolParams(args));
		return api.runRecall(request, api.openRecallView(history, "all", manager), hints);
	};
}

test("recall answers every combination of selectors", async (t) => {
	const recall = await recallSession(t);
	const values = {
		query: [undefined, null, "", "login", "[user]", "#1:app.ts"],
		range: [undefined, null, [], [0, 0], [-1, -1], [1, 1], [1, 3], [900, 901]],
		expand: [undefined, null, [], [1], [1, 3], [900]],
		mode: [undefined, "hybrid", "touched"],
		page: [undefined, 1, 2],
	};
	let combinations = [{}];
	for (const [name, options] of Object.entries(values))
		combinations = combinations.flatMap((args) =>
			options.map((value) => (value === undefined ? args : { ...args, [name]: value })),
		);
	assert.equal(combinations.length, 6 * 8 * 6 * 3 * 3);
	for (const args of combinations) {
		const text = recall(args);
		assert.ok(typeof text === "string" && text.length > 0, JSON.stringify(args));
	}
});

test("a query runs whenever the entries named beside it do not exist", async (t) => {
	const recall = await recallSession(t);
	const filled = { mode: "hybrid", page: 1, scope: "lineage" };
	// Values a model sends for an argument it has no way to leave out.
	for (const placeholder of [
		{ range: [0, 0], expand: [] },
		{ range: [-1, -1], expand: [] },
		{ range: [0, -1], expand: [] },
		{ range: [900, 901], expand: [] },
		{ range: [999999, 999999], expand: [] },
		{ range: [0, 0], expand: [0] },
		{ range: [0, 0], expand: [900] },
		{ range: [900, 900], expand: [900] },
	]) {
		const text = recall({ ...filled, ...placeholder, query: "login" });
		assert.match(text, /matches .*for "login"/, JSON.stringify(placeholder));
		assert.match(text, /Fix the login timeout/);
	}
	assert.match(
		recall({ ...filled, range: [900, 901], expand: [], query: "login" }),
		/^#900\.\.#901 .*searched for the query/,
	);
	assert.doesNotMatch(
		recall({ ...filled, range: [0, 0], expand: [], query: "login" }),
		/searched for the query|Ignored/,
	);
});

test("recall caps expanded requests by UTF-8 bytes without splitting a character", async (t) => {
	const recall = await recallSession(t, { firstRequest: "際".repeat(22_000) });
	const response = recall({ expand: [1], query: "login" });
	const clipped = response.match(
		/^Warning: output clipped at (\d+) of \d+ bytes[^\n]*\n\n([\s\S]*)\n\.\.\.\[clipped at 50 KB\]$/,
	);
	assert.ok(clipped);
	assert.equal(Buffer.byteLength(clipped[2], "utf8"), Number(clipped[1]));
	assert.ok(Number(clipped[1]) <= 50 * 1024);
	assert.doesNotMatch(response, /\uFFFD/);
});

test("entries that exist are returned even when another selector is filled in", async (t) => {
	const recall = await recallSession(t);
	const filled = { mode: "hybrid", page: 1, scope: "lineage", query: "", expand: [], range: [0, 0] };
	// The read a compaction summary asks for, with the other arguments filled in various ways.
	for (const extra of [
		{},
		{ range: [1, 3] },
		{ range: [1, 1] },
		{ query: "[user]" },
		{ query: "login", range: [2, 2] },
	])
		assert.match(recall({ ...filled, expand: [1, 3], ...extra }), /Expanded #1, #3/, JSON.stringify(extra));
	assert.doesNotMatch(
		recall({ ...filled, expand: [1, 3], range: [1, 3] }),
		/Ignored/,
		"the range names the same entries",
	);
	assert.match(recall({ ...filled, range: [1, 3], query: "login" }), /Range #1\.\.#3/);
});

test("a call with every argument at its default shows recent entries", async (t) => {
	const recall = await recallSession(t);
	const filled = { mode: "hybrid", page: 1, scope: "lineage", query: "", expand: [], range: [0, 0] };
	assert.equal(recall(filled).replace("Scope: all\n\n", ""), recall({}).replace("Scope: all\n\n", ""));
	assert.match(recall({ ...filled, range: [-1, -1] }), /Logout fixed/);
	const older = await recallSession(t, { systemEntry: false });
	assert.match(older({ ...filled }), /#0 \[user\] Fix the login timeout/, "entry #0 stays reachable where it exists");
});

test("an ignored recall parameter names the call that would use it", async (t) => {
	const recall = await recallSession(t);
	assert.match(recall({ query: "login", range: [1, 1] }), /^Ignored: query .*range:\[0, 0\]/);
	assert.match(recall({ query: "login", expand: [1] }), /^Ignored: query .*expand:\[\]/);
	assert.match(recall({ query: "login", mode: "touched" }), /^Ignored: query .*mode:'hybrid'/);
	assert.match(recall({ expand: [1], page: 2 }), /^Ignored: page \(page applies to/);
	for (const args of [
		{ query: "login", range: [1, 1] },
		{ expand: [1], page: 2 },
	])
		assert.doesNotMatch(recall(args), /separate call/);
});

test("extension results remain searchable without becoming user requests or shifting indices", async (t) => {
	const { parseToolRequest, openRecallView, runRecall } = await load(t);
	const temp = await mkdtemp(join(tmpdir(), "jouzu-vcc-extension-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const history = join(temp, "session.jsonl");
	const entries = [
		{ type: "message", id: "a", message: { role: "user", content: "Start build" } },
		{ type: "custom_message", id: "b", parentId: "a", customType: "job", content: "Build finished" },
		{ type: "message", id: "c", parentId: "b", message: { role: "user", content: "Review build" } },
	];
	await writeFile(history, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
	const hints = { outOfRange: () => "", nextPage: () => "" };
	const recall = (query, skip = []) =>
		runRecall(parseToolRequest({ query }), openRecallView(history, "all", { getBranch: () => entries }, skip), hints);
	assert.match(recall("finished"), /#0 \[ext:job\] Build finished/);
	assert.doesNotMatch(recall("finished", ["job"]), /Build finished/);
	assert.match(recall("[user]"), /#1 \[user\] Review build/);
	assert.doesNotMatch(recall("[user]"), /Build finished/);
});

test("a search for the user label lists the user's requests", async (t) => {
	const { parseToolRequest, openRecallView, runRecall } = await load(t);
	const temp = await mkdtemp(join(tmpdir(), "jouzu-vcc-recall-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const entries = Array.from({ length: 50 }, (_, i) => ({
		type: "message",
		id: `entry-${i}`,
		message:
			i % 2
				? { role: "assistant", content: [{ type: "text", text: `Reply ${i}` }] }
				: { role: "user", content: `Request ${i}` },
	}));
	const history = join(temp, "session.jsonl");
	await writeFile(history, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
	const hints = { outOfRange: () => "", nextPage: (_query, _scope, page) => `next ${page}` };
	const run = (args) =>
		runRecall(parseToolRequest(args), openRecallView(history, "all", { getBranch: () => [] }), hints);
	for (const query of ["[user]", "\\[user\\]", " [User] "]) {
		const first = run({ query, scope: "all" });
		assert.match(first, /Page 1\/2 \(25 user requests, scope: all\)/, query);
		assert.match(first, /#0 \[user\] Request 0/);
		assert.match(first, /next 2/);
		assert.doesNotMatch(first, /Reply/);
	}
	assert.match(run({ query: "[user]", page: 2, scope: "all" }), /Request 48/);
	assert.match(run({ query: "[user]", page: 3, scope: "all" }), /outside the available range 1-2/);
	assert.match(run({ query: "Reply 7", scope: "all" }), /Reply 7/);
});
