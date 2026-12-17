import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { loadCatalog } from "../dist/locale-catalog.js";
import { createAnalysisExtension } from "../dist/session-analysis.js";
import { composeReport } from "../dist/session-report.js";
import { checkReport, crowdedCells, fillPhases, fitMessages, quoteRequests } from "../dist/session-review.js";
import { selectTurns, timeline, traceSession } from "../dist/session-trace.js";
import { assembledSession, capturedNotices } from "./fixtures/flow-assembly.mjs";

const USAGE = {
	input: 10,
	cacheRead: 80,
	cacheWrite: 10,
	output: 20,
	totalTokens: 120,
	reasoning: 5,
	cost: { input: 0, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.2, totalFromProvider: true },
};

/** Answer each model request with the next reply: tool calls, text, or a provider error. */
function scriptedModel(replies) {
	const requests = [];
	return {
		requests,
		streamSimple(_model, context, options) {
			requests.push({ context: structuredClone({ messages: context.messages, systemPrompt: context.systemPrompt }) });
			const reply = replies[Math.min(requests.length, replies.length) - 1];
			const content = reply.calls
				? reply.calls.map(([name, args], index) => ({
						type: "toolCall",
						id: `call-${requests.length}-${index}`,
						name,
						arguments: args,
					}))
				: [{ type: "text", text: reply.text ?? "" }];
			const message = {
				role: "assistant",
				api: "test",
				provider: "p",
				model: "m",
				timestamp: 0,
				usage: USAGE,
				content,
				stopReason: reply.error ? "error" : reply.calls ? "toolUse" : "stop",
				...(reply.error ? { errorMessage: reply.error } : {}),
			};
			const stream = createAssistantMessageEventStream();
			const finish = () => {
				stream.push(
					reply.error
						? { type: "error", reason: "error", error: message }
						: { type: "done", reason: message.stopReason, message },
				);
				stream.end();
			};
			stream.push({ type: "start", partial: message });
			if (reply.until) {
				options.signal.addEventListener("abort", () => {
					stream.push({ type: "error", reason: "aborted", error: { ...message, stopReason: "aborted" } });
					stream.end();
				});
				reply.until();
			} else finish();
			return stream;
		},
	};
}

const HARNESS = { jouzu: "1.2.3", pi: "4.5.6", profile: "core" };
const REPORT = "# Parser repaired\n\nThe fix at T2 is unverified.\n\n## Next time\n\n1. Run the tests.";

test("session commands snapshot real messages without adding analysis turns", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "analysis-command-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const f = await assembledSession(t, {
		producerExtensions: [createAnalysisExtension(root, loadCatalog("en"), { runs: () => [], harness: () => HARNESS })],
	});
	const notices = capturedNotices(f.session);
	f.session.extensionRunner.setUIContext(f.session.extensionRunner.getUIContext(), "rpc");
	await f.session.prompt("Check the parser");
	await f.session.prompt("/analyze --json");
	const report = JSON.parse(notices.at(-1).text);
	assert.equal(report.prompts, 1);
	assert.equal(report.turns, 1);
	assert.equal(f.bodies.length, 1);
	// The scripted provider never submits a report, so the review asks again and then falls back.
	await f.session.prompt("/analyze");
	assert.equal(f.bodies.length, 4);
	assert.match(notices.map(({ text }) => text).join("\n"), /stopped before finishing/);
	await f.session.prompt("/analyze --json");
	const after = JSON.parse(notices.at(-1).text);
	assert.equal(after.turns, 1);
	assert.deepEqual(after.usage, report.usage);
});

/** Times in seconds. Two requests: a parser fix whose test fails, then an unrelated question. */
function sampleBranch() {
	const entries = [];
	const add = (at, entry) =>
		entries.push({ id: `e${entries.length}`, timestamp: new Date(at * 1000).toISOString(), ...entry });
	const message = (at, role, fields) => add(at, { type: "message", message: { role, ...fields } });
	const reply = (at, fields) =>
		message(at, "assistant", { provider: "p", model: "m", thinkingLevel: "high", usage: USAGE, ...fields });
	add(0, { type: "custom", customType: "jouzu-persistent", data: { enabled: true } });
	message(1, "user", { content: "Fix the parser" });
	reply(3, {
		durationMs: 2000,
		content: [
			{ type: "toolCall", name: "bash", id: "a", arguments: { command: "cd /work && npm test" } },
			{ type: "toolCall", name: "TaskUpdate", id: "b", arguments: { status: "completed", note: "private-note" } },
		],
		stopReason: "toolUse",
	});
	message(63, "toolResult", {
		toolName: "bash",
		toolCallId: "a",
		durationMs: 60_000,
		isError: true,
		content: [{ type: "text", text: "1 test failed: private-output" }],
	});
	message(63, "toolResult", { toolName: "TaskUpdate", toolCallId: "b", durationMs: 500, content: [] });
	reply(65, { durationMs: 2000, content: [{ type: "text", text: "The parser is fixed" }], stopReason: "stop" });
	add(66, {
		type: "custom",
		customType: "multiloop-run-summary",
		data: { kind: "goal", mode: "dev", outcome: "paused", steps: 3, goal: "private-goal" },
	});
	message(165, "user", { content: "What is the weather?" });
	reply(167, { durationMs: 2000, content: [{ type: "text", text: "Sunny" }], stopReason: "stop" });
	return entries;
}

function fixture(t, { mode = "rpc", replies = [], filter } = {}) {
	const root = mkdtempSync(join(tmpdir(), "analysis-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const cwd = join(root, "work");
	mkdirSync(cwd);
	const entries = sampleBranch();
	const runs = ["e2", "abandoned"].map((parentEntryId) => ({
		parentEntryId,
		parentSessionId: "../test",
		id: parentEntryId,
		role: { id: "review" },
		model: { id: "child", provider: "p" },
		status: "completed",
		usage: USAGE,
	}));
	const notifications = [];
	const appended = [];
	const usage = [];
	const widgets = [];
	let command, tool, shutdown, renderer;
	createAnalysisExtension(root, loadCatalog("en"), {
		runs: () => runs,
		harness: () => HARNESS,
		language: () => "Reply in Japanese.",
		filterContext: filter,
	}).factory({
		registerCommand: (_name, value) => {
			command = value;
		},
		registerTool: (value) => {
			tool = value;
		},
		registerEntryRenderer: (_type, value) => {
			renderer = value;
		},
		appendEntry: (type, data) => appended.push({ type, data }),
		appendUsage: (entry) => usage.push(entry),
		on: (event, handler) => {
			if (event === "session_shutdown") shutdown = handler;
		},
	});
	const model = scriptedModel(replies);
	const ctx = {
		mode,
		cwd,
		thinkingLevel: "high",
		sessionManager: { getSessionId: () => "../test", getBranch: () => entries, getHeader: () => undefined },
		ui: {
			notify: (text, level) => notifications.push({ text, level }),
			setWidget: (_key, value) => widgets.push(value),
		},
		model: { id: "m", provider: "p", api: "test", contextWindow: 100_000 },
		modelRegistry: model,
	};
	const reports = () => {
		const directory = join(root, "analyses");
		return readdirSync(directory).map((file) => readFileSync(join(directory, file), "utf8"));
	};
	const toolText = (message) => message.content.map((part) => part.text).join("");
	return {
		root,
		cwd,
		ctx,
		entries,
		tool,
		appended,
		usage,
		widgets,
		reports,
		toolText,
		notifications,
		renderer,
		requests: model.requests,
		shutdown: () => shutdown(),
		run: (args) => command.handler(args, ctx),
	};
}

test("turn ranges include, exclude and stay within the session", () => {
	const trace = traceSession(sampleBranch());
	assert.equal(trace.turns, 3);
	const turns = (include, exclude) => {
		const selection = selectTurns(trace, include, exclude);
		return [...new Set(trace.entries.filter((item) => selection.includes(item)).map(({ turn }) => turn))];
	};
	assert.deepEqual(turns(), [1, 2, 3]);
	assert.deepEqual(turns("1-2"), [1, 2]);
	assert.deepEqual(turns("T2-"), [2, 3]);
	assert.deepEqual(turns("1,3"), [1, 3]);
	assert.deepEqual(turns(null, "2"), [1, 3]);
	assert.deepEqual(turns("1-3", "3"), [1, 2]);
	assert.throws(() => turns("4"), /outside/);
	assert.throws(() => turns("1-999"), /outside/);
	assert.throws(() => turns(null, "2-4"), /outside/);
	assert.throws(() => turns("later"), /Invalid turn range/);
	assert.throws(() => turns("2", "1-3"), /leaves no turns/);
});

test("elapsed time is divided by cause and omits intervals that cross an excluded turn", () => {
	const trace = traceSession(sampleBranch());
	const budget = (include, exclude) => {
		const total = {};
		for (const { category, ms } of timeline(trace, selectTurns(trace, include, exclude)))
			total[category] = (total[category] ?? 0) + ms;
		return total;
	};
	// Parallel calls are recorded in request order; the slowest one explains the wait.
	assert.deepEqual(budget(), { model: 6000, tool: 60_000, user: 100_000 });
	assert.deepEqual(budget("1-2"), { model: 4000, tool: 60_000 });
	assert.deepEqual(budget("2"), { model: 2000 });
	assert.deepEqual(budget("2-3"), { model: 4000, user: 100_000 });
	assert.deepEqual(budget(null, "2"), { model: 4000, tool: 60_000 });
});

test("scope boundaries keep measured work, not prior delays, even after failure", () => {
	const branch = sampleBranch();
	const reply = branch[5].message;
	reply.stopReason = "error";
	reply.durationMs = 1500;
	const trace = traceSession(branch);
	const gaps = (scope) => timeline(trace, selectTurns(trace, scope));
	assert.deepEqual(
		gaps("2").map((g) => [g.category, g.start, g.ms]),
		[["model", 63500, 1500]],
	);
	assert.equal(gaps().find((g) => g.category === "other").ms, 500);
	assert.equal(gaps().find((g) => g.category === "user").ms, 100_000);
	delete reply.durationMs;
	reply.timestamp = 64_000;
	assert.equal(gaps("2")[0].ms, 1000);
});

test("phase rows cover selected turns once, without counting user waits or summing parallel tools", () => {
	const trace = traceSession(sampleBranch());
	const fill = (ranges, exclude) =>
		fillPhases(
			ranges.map((range) => `| {{phase:${range}}} | work | result |`).join("\n"),
			trace,
			selectTurns(trace, null, exclude),
		);
	assert.equal(fill(["1", "2-3"]), "| T1 | 1m 2s | work | result |\n| T2-T3 | 4.0s | work | result |");
	assert.match(fill(["1", "3"], "2"), /T3 \| 2.0s/);
	for (const ranges of [["1", "3"], ["1-2", "2-3"], ["2", "1", "3"], ["1-2"], ["1-4"]])
		assert.throws(() => fill(ranges), /phase/i);
	assert.throws(() => fill(["1-3"], "2"), /phase/i);
	assert.equal(
		fillPhases("| T1-T3 | 10m 5s | Fix | Done |", trace, selectTurns(trace)),
		"| T1-T3 | 1m 6s | Fix | Done |",
	);
});

test("the phase preview and submitted report agree on scope and timing", async (t) => {
	const report = `${REPORT}\n\n## Phases\n\n| Turns | Took | Work | Result |\n| --- | --- | --- | --- |\n| {{phase:1}} | Tested | Failed |\n| {{phase:2}} | Reported | Unverified |`;
	const f = fixture(t, {
		replies: [{ calls: [["session_report", { report, turns: "1-2", scopeNote: "Parser only." }]] }],
	});
	const preview = await f.tool.execute("id", { turns: "1-2", phases: "1,2" }, undefined, undefined, f.ctx);
	const rows = JSON.parse(preview.content[0].text);
	assert.deepEqual(
		rows.map((r) => [r.turns, r.workingMs, r.calls, r.output]),
		[
			["T1", 62000, 2, 20],
			["T2", 2000, 0, 20],
		],
	);
	await f.run("Parser only");
	const [saved] = f.reports();
	assert.match(saved, /T1 \| 1m 2s \| Tested/);
	assert.match(saved, /T2 \| 2.0s \| Reported/);
	assert.doesNotMatch(saved, /\{\{phase/);
});

test("a compaction that runs when the user returns does not absorb the wait", () => {
	const branch = sampleBranch();
	const compactionAt = (seconds) => {
		const entries = [...branch];
		const entry = { type: "compaction", id: "compact", timestamp: new Date(seconds * 1000).toISOString(), summary: "" };
		entries.splice(
			entries.findIndex((item) => item.message?.content === "What is the weather?"),
			0,
			entry,
		);
		for (const item of entries.slice(entries.indexOf(entry) + 1))
			entries[entries.indexOf(item)] = {
				...item,
				timestamp: new Date(Date.parse(item.timestamp) + 900_000).toISOString(),
			};
		const trace = traceSession(entries);
		return timeline(trace, selectTurns(trace)).filter(
			({ category }) => category === "user" || category === "compaction",
		);
	};
	assert.deepEqual(
		compactionAt(1060).map(({ category, ms }) => [category, ms]),
		[["user", 1_000_000]],
	);
	assert.deepEqual(
		compactionAt(67).map(({ category, ms }) => [category, ms]),
		[
			["compaction", 2000],
			["user", 998_000],
		],
	);
});

test("local statistics measure the branch without a model request or transcript text", async (t) => {
	const f = fixture(t);
	await f.run("--json");
	const report = JSON.parse(f.notifications.at(-1).text);
	assert.equal(report.turns, 3);
	assert.equal(report.prompts, 2);
	assert.equal(report.usage.inputTokens, 300);
	assert.equal(report.usage.outputTokens, 60);
	assert.equal(report.models[0].thinking, "high");
	assert.equal(report.modelMs, 6000);
	assert.equal(report.toolMs, 60_500);
	assert.equal(report.wallMs, 166_000);
	assert.equal(report.timeBudget.user, 100_000);
	assert.equal(report.phases[0].errors, 1);
	assert.equal(report.actions["TaskUpdate.completed"], 1);
	assert.equal(report.persistentTurns, 3);
	assert.equal(report.children.length, 1);
	assert.equal(report.loops[0].outcome, "paused");
	assert.deepEqual(report.harness, HARNESS);
	assert.deepEqual(JSON.parse(readFileSync(report.path, "utf8")), report);
	await f.run("--stats");
	assert.match(
		f.notifications.at(-1).text,
		/Waiting for the user \| 1m 40s \| 60\.2% \| {2}\|\n\| Working \| 1m 6s \| 39\.8% \| 100\.0%/,
	);
	for (const saved of f.reports()) assert.doesNotMatch(saved, /private|Fix the parser|is fixed/);
	assert.equal(f.reports().length, 2);
	assert.equal(f.requests.length, 0);
	await f.run("--stats --json");
	assert.match(f.notifications.at(-1).text, /Use \/analyze/);
	assert.equal(f.reports().length, 2);
});

test("a review works in its own context, measures only its scope and adds nothing to the conversation", async (t) => {
	const f = fixture(t, {
		replies: [
			{
				calls: [
					["session_stats", { turns: "1-2" }],
					["session_stats", { view: "turns", turns: "1-2" }],
				],
			},
			{ calls: [["session_report", { report: REPORT, turns: "1-2" }]] },
			{ calls: [["session_report", { report: `${REPORT} {{cause}}`, turns: "1-2", scopeNote: "x" }]] },
			{ calls: [["session_report", { report: REPORT, turns: "1-2", scopeNote: "Leaves out the weather question." }]] },
		],
	});
	const before = structuredClone(f.entries);
	await f.run("only the parser work");
	const [first, second, third, fourth] = f.requests.map(({ context }) => context.messages);
	assert.equal(f.requests.length, 4);
	const system = JSON.stringify(first.find(({ role }) => role === "system") ?? f.requests[0].context.systemPrompt);
	assert.match(system, /Choose which turns to review/);
	for (const name of ["jouzu-clear-writing", "jouzu-anti-slop", "jouzu-analysis"])
		assert.match(system, new RegExp(`skill name=.{0,2}${name}`));
	assert.match(system, /Reply in Japanese/);
	const opening = JSON.stringify(first.find(({ role }) => role === "user"));
	assert.match(opening, /only the parser work/);
	assert.match(opening, /Fix the parser/);
	assert.match(opening, /1 test failed/);
	const [brief, log] = second.filter(({ role }) => role === "toolResult").map(f.toolText);
	assert.match(brief, /selected 1-2/);
	assert.doesNotMatch(brief, /weather/);
	assert.match(log, /cd \/work && npm test/);
	assert.match(f.toolText(third.at(-1)), /scopeNote/);
	assert.match(f.toolText(fourth.at(-1)), /\{\{cause\}\}/);
	const [saved] = f.reports();
	assert.match(saved, /^# Parser repaired/);
	assert.match(saved, /Turns 1-2 of 3/);
	assert.match(saved, /Leaves out the weather question/);
	// The reader gets the outcome, then the setup and figures, then the explanation.
	assert.match(
		saved,
		/is unverified\.\n\n- \*\*Harness:\*\* Jouzu 1\.2\.3 · Pi 4\.5\.6 · core profile[\s\S]*\*\*Model:\*\* p\/m\n- \*\*Effort:\*\* high\n[\s\S]*\| Total \| 1m 4s \| 100\.0% \|\n[\s\S]*## Next time[\s\S]*## Measurements/,
	);
	assert.match(saved, /\| Tool execution \| 1m 0s \| 9\d\.\d% \|/);
	assert.match(saved, /\n\| 1 \| 2 \| 0 \| 2\.0s \| 2\.0s \| 10 \| 0 \| \d \|\n/);
	assert.match(saved, /\n\| 200 \| 160 \| 80\.0% \| 40 \| 40 \| 10 \| 100 \|\n/);
	assert.doesNotMatch(saved, new RegExp(f.root));
	assert.match(
		saved,
		/\| Cost breakdown \| Tokens \| Price per 1M[\s\S]*\| Output \| 40 \| \$10000\.00 \| \$0\.40 \| 100\.0% \|/,
	);
	assert.match(brief, /Report header[\s\S]*Harness/);
	assert.match(f.notifications.at(-1).text, /\| Total \| 1m 4s \|/);
	assert.match(saved, /Reviewed by p\/m · high/);
	assert.match(f.notifications.at(-1).text, /^# Parser repaired[\s\S]*Full tables:/);
	assert.deepEqual(f.entries, before);
	assert.equal(f.usage.length, 1);
	assert.equal(f.usage[0].kind, "session_review");
	assert.equal(f.usage[0].usage.output, 80);
});

test("a terminal review runs in the background, shows Markdown outside model context and can be canceled", async (t) => {
	let started;
	const waiting = new Promise((resolve) => {
		started = resolve;
	});
	const f = fixture(t, { mode: "tui", replies: [{ until: started }] });
	await f.run("focus on the parser");
	const theme = { fg: (_color, text) => text, bold: (text) => text };
	const view = f.widgets[0]({ requestRender() {} }, theme);
	t.after(() => view.dispose());
	assert.match(view.render(100).join("\n"), /Reviewing session · 0s[\s\S]*Reading the session/);
	const show = (index) => f.renderer(f.appended[index], {}, theme).render(100).join("\n");
	assert.match(show(0), /Session review started[\s\S]*focus on the parser[\s\S]*nothing is added to this conversation/);
	await waiting;
	await f.run("again");
	assert.match(f.notifications.at(-1).text, /already running/);
	await f.run("--stop");
	await t.waitFor(() => assert.equal(f.appended.length, 2));
	assert.match(show(1), /Session review canceled[\s\S]*No report was saved/);
	assert.equal(f.widgets.at(-1), undefined);
	assert.deepEqual(readdirSync(f.root), ["work"]);

	const done = fixture(t, { mode: "tui", replies: [{ calls: [["session_report", { report: REPORT }]] }] });
	await done.run("");
	await t.waitFor(() => assert.equal(done.appended.length, 2));
	assert.equal(done.appended[1].type, "jouzu-analysis-report");
	assert.match(done.appended[1].data.markdown, /^# Parser repaired/);
	assert.match(done.appended[1].data.markdown, /Turns 1-3 of 3/);
	assert.match(done.appended[1].data.detail, /Finished in/);
	assert.equal(done.renderer({}), undefined);
});

test("resuming renders Markdown-only reviews and skips unknown review notices", (t) => {
	initTheme("dark");
	const f = fixture(t, { mode: "tui" });
	const theme = { fg: (_color, text) => text, bold: (text) => text };
	const restore = (data) => f.renderer({ data }, {}, theme);
	const entry = { markdown: "# Saved result" };
	const review = restore(entry);
	assert.match(review.render(100).join("\n"), /Session review[\s\S]*Saved result/);
	review.invalidate();
	assert.match(review.render(42).join("\n"), /Saved result/);
	assert.deepEqual(entry, { markdown: "# Saved result" });
	for (const data of [{}, { state: "future" }, { state: "constructor" }, { markdown: 1 }, null])
		assert.equal(restore(data), undefined);
	assert.match(restore({ state: "complete", detail: {}, model: 1 }).render(80).join("\n"), /Session review/);
});

test("the review reads ordinary workspace files only", async (t) => {
	const f = fixture(t, {
		replies: [
			{
				calls: [
					["read", { path: "notes.md" }],
					["read", { path: ".env" }],
					["read", { path: "../outside.txt" }],
					["read", { path: "missing.md" }],
				],
			},
			{ calls: [["session_report", { report: REPORT }]] },
		],
	});
	writeFileSync(join(f.cwd, "notes.md"), "visible notes");
	writeFileSync(join(f.cwd, ".env"), "hidden value");
	writeFileSync(join(f.root, "outside.txt"), "outside value");
	await f.run("");
	const results = f.requests[1].context.messages.filter(({ role }) => role === "toolResult").map(f.toolText);
	assert.match(results[0], /visible notes/);
	for (const result of results.slice(1)) assert.match(result, /Only non-hidden files|does not exist/);
});

test("session content checks apply to review evidence", async (t) => {
	const sessions = new Set();
	const f = fixture(t, {
		replies: [{ calls: [["session_report", { report: REPORT }]] }],
		filter: async (sessionId, messages) => {
			sessions.add(sessionId);
			return messages.map((message) =>
				message.role === "toolResult" && message.toolName === "bash"
					? { ...message, content: [{ type: "text", text: "Content withheld" }] }
					: message,
			);
		},
	});
	await f.run("");
	assert.deepEqual([...sessions], ["../test"]);
	const opening = JSON.stringify(f.requests[0].context.messages);
	assert.match(opening, /Content withheld/);
	assert.doesNotMatch(opening, /private-output/);
	const result = await f.tool.execute("id", {}, undefined, undefined, f.ctx);
	assert.match(result.content[0].text, /Content withheld/);
	assert.doesNotMatch(result.content[0].text, /private-output/);
});

test("a temporary provider error is retried and a permanent one keeps the measurements", async (t) => {
	const retried = fixture(t, {
		replies: [{ error: "503 service unavailable" }, { calls: [["session_report", { report: REPORT }]] }],
	});
	await retried.run("");
	assert.equal(retried.requests.length, 2);
	assert.match(retried.notifications.at(-1).text, /^# Parser repaired/);

	const failed = fixture(t, { replies: [{ error: "401 invalid key" }] });
	await failed.run("");
	assert.equal(failed.requests.length, 1);
	assert.match(failed.notifications.at(-2).text, /did not finish · 401 invalid key · Showing/);
	assert.match(failed.notifications.at(-1).text, /## Measurements/);
	assert.equal(failed.reports().length, 1);
});

test("the review sees only acknowledged task changes through the selected handover", async (t) => {
	const f = fixture(t);
	const brief = async (turns) => (await f.tool.execute("id", { turns }, undefined, undefined, f.ctx)).content[0].text;
	assert.doesNotMatch(await brief("1-2"), /Last recorded task changes|task undefined completed/);
	const first = f.entries[2].message.content[1];
	Object.assign(first, { name: "TaskCreateMany", arguments: { tasks: [{ subject: "Test" }, { subject: "Build" }] } });
	Object.assign(f.entries[4].message, {
		toolName: "TaskCreateMany",
		content: "Created 2 tasks:\n  #1 Test\n  #2 Build",
	});
	const update = (turn, id, status, result) => {
		const entry = f.entries.find((e) => e.id === `e${turn}`);
		entry.message.content.push({ type: "toolCall", name: "TaskUpdate", id, arguments: { taskId: id, status } });
		f.entries.splice(f.entries.indexOf(entry) + 1, 0, {
			type: "message",
			id: `result-${id}`,
			timestamp: entry.timestamp,
			message: { role: "toolResult", toolName: "TaskUpdate", toolCallId: id, content: result },
		});
	};
	update(5, "1", "completed", "Task #1 not found");
	update(8, "2", "completed", "Updated task #2 status");
	const before = await brief("1-2");
	assert.match(before, /#1 pending/);
	assert.match(before, /#2 pending/);
	assert.doesNotMatch(before, /#2 completed/);
	assert.match(await brief("1-3"), /#2 completed/);
});

test("search finds messages, commands and output within the selected turns", async (t) => {
	const f = fixture(t);
	const search = async (query, turns) =>
		(await f.tool.execute("id", { view: "search", query, turns }, undefined, undefined, f.ctx)).content[0].text;
	assert.match(await search("PARSER"), /in 2 records across 2 turns[\s\S]*T1 .* user[\s\S]*T2 .* assistant/);
	assert.match(await search("npm test"), /T1 .* bash input/);
	assert.match(await search("1 test failed"), /T1 .* bash FAILED/);
	assert.match(await search("weather", "1-2"), /No match/);
	await assert.rejects(search(""), /query/);
});

test("the overview of a very long session stays small and samples all of it", async (t) => {
	const f = fixture(t);
	f.entries.length = 0;
	for (let index = 0; index < 1500; index++) {
		const at = (seconds) => new Date((index * 10 + seconds) * 1000).toISOString();
		const call = { type: "toolCall", name: "bash", id: `c${index}`, arguments: { command: `run step-${index}` } };
		const messages = [
			{ role: "user", content: `request-${index} ${"detail ".repeat(100)}` },
			{ role: "assistant", provider: "p", model: "m", content: [call], stopReason: "toolUse", usage: USAGE },
			{
				role: "toolResult",
				toolName: "bash",
				toolCallId: call.id,
				isError: true,
				content: [{ type: "text", text: "failed" }],
			},
		];
		for (const [offset, message] of messages.entries())
			f.entries.push({ type: "message", id: `${index}-${offset}`, timestamp: at(offset), message });
	}
	const brief = (await f.tool.execute("id", {}, undefined, undefined, f.ctx)).content[0].text;
	assert.ok(brief.length < 80_000, `${brief.length} characters`);
	for (const text of ["request-0 ", "request-1499 ", "step-0 ", "step-1499 ", "Showing 30 of 1500"])
		assert.ok(brief.includes(text), text);
});

test("the report header goes before the first section and never inside an example", () => {
	const example = "# Done\n\n```markdown\n## Not a section\n```";
	assert.equal(composeReport(`${example}\n\n## Cause\n\nText`, "HEADER"), `${example}\n\nHEADER\n\n## Cause\n\nText`);
	assert.equal(composeReport("# Done\n\nNothing else.", "HEADER"), "# Done\n\nNothing else.\n\nHEADER");
});

test("a table cell holds one figure; references, names and quotes do not count", () => {
	const cells = (...rows) => ["| A | B |", "| --- | ---: |", ...rows].join("\n");
	const clear = cells(
		"| Tests passed | 48 of 51 |",
		"| SGP4 with UTF-8 input | 3h 37m |",
		"| T12-T40 | `a 1 2` |",
		'| "from 1 to 2" | ~$4.50 |',
		"| 7-day run | 5,200 |",
	);
	assert.deepEqual(crowdedCells(`${clear}\n\nProse may mention 3 of 4 and 5.`), []);
	assert.deepEqual(crowdedCells(cells("| Rows | 5,200 / 140 |", "| 41 events in 215.6 s (T9) | 1 |")), [
		"5,200 / 140",
		"41 events in 215.6 s (T9)",
	]);
});

test("a report quotes a request exactly where its mark is", () => {
	const trace = traceSession([
		{ type: "message", id: "a", message: { role: "user", content: "Build it.\n\nUse {{name}} at T999." } },
	]);
	assert.equal(
		quoteRequests("## Steering\n\n{{prompt:P1}}\n\nEnd", trace),
		"## Steering\n\n> Build it.\n>\n> Use {{name}} at T999.\n\nEnd",
	);
	assert.throws(() => quoteRequests("{{prompt:P2}}", trace), /does not match/);
});

test("report checks reject unusable drafts without judging their wording", () => {
	checkReport("# Done\n\nSee T3 and `{{template}}`.", 3);
	assert.throws(() => checkReport("Done", 3), /heading/);
	assert.throws(() => checkReport("# Done\n\n{{Outcome}}", 3), /placeholder/);
	assert.throws(() => checkReport("# Done\n\nSee T4.", 3), /T4/);
});

test("a long review drops its oldest excerpts first", () => {
	const result = (text) => ({
		role: "toolResult",
		toolCallId: "x",
		toolName: "session_stats",
		content: [{ type: "text", text }],
	});
	const messages = [
		{ role: "user", content: "overview" },
		...["a", "b", "c", "d", "e", "f"].map((letter) => result(letter.repeat(1000))),
	];
	assert.equal(fitMessages(messages, 10_000), messages);
	const fitted = fitMessages(messages, 2400).map(({ content }) =>
		typeof content === "string" ? content : content[0].text,
	);
	assert.equal(fitted[0], "overview");
	assert.match(fitted[1], /Removed to save space/);
	assert.match(fitted[2], /Removed to save space/);
	assert.equal(fitted[6], "f".repeat(1000));
});
