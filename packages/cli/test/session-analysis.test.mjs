import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadCatalog } from "../dist/locale-catalog.js";
import { createAnalysisExtension } from "../dist/session-analysis.js";
import { assembledSession, capturedNotices } from "./fixtures/flow-assembly.mjs";

test("session commands snapshot real messages without adding analysis turns", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "analysis-command-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const f = await assembledSession(t, {
		producerExtensions: [createAnalysisExtension(root, loadCatalog("en"), () => [])],
	});
	const notices = capturedNotices(f.session);
	await f.session.prompt("Check the parser");
	await f.session.prompt("/analyze --json");
	const report = JSON.parse(notices.at(-1).text);
	assert.equal(report.prompts, 1);
	assert.equal(report.turns, 1);
	assert.equal(f.bodies.length, 1);
	await f.session.prompt("/analyze");
	assert.equal(f.bodies.length, 2);
	assert.doesNotMatch(notices.at(-1).text, /Model review unavailable/);
	await f.session.prompt("/analyze --json");
	assert.equal(JSON.parse(notices.at(-1).text).turns, 1);
});

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "analysis-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const entries = [];
	function add(entry) {
		entries.push({ id: `e${entries.length}`, timestamp: new Date(entries.length * 1000).toISOString(), ...entry });
	}
	const message = (role, fields) => add({ type: "message", message: { role, ...fields } });
	add({ type: "custom", customType: "jouzu-persistent", data: { enabled: true } });
	message("user", { content: "Fix the parser" });
	const usage = {
		input: 10,
		cacheRead: 80,
		cacheWrite: 10,
		output: 20,
		reasoning: 5,
		cost: { total: 0.2, totalFromProvider: true },
	};
	message("assistant", {
		provider: "p",
		model: "m",
		thinkingLevel: "high",
		timestamp: 1000,
		durationMs: 1000,
		usage,
		content: [{ type: "toolCall", name: "TaskUpdate", id: "c", arguments: { status: "completed", private: "secret" } }],
	});
	message("toolResult", { toolName: "TaskUpdate", toolCallId: "c", durationMs: 500, isError: true, content: "secret" });
	add({
		type: "custom_message",
		customType: "jouzu-flow",
		content: JSON.stringify({ flowInput: ["jouzu-flow"], kind: "work", content: "secret" }),
	});
	add({ type: "compaction", usage });
	add({
		type: "custom",
		customType: "multiloop-run-summary",
		data: { kind: "goal", mode: "dev", outcome: "paused", steps: 3, goal: "secret" },
	});
	message("assistant", {
		model: "other",
		provider: "p",
		content: [{ type: "text", text: "Tests passed" }],
		stopReason: "stop",
	});
	const runs = ["e2", "abandoned"].map((parentEntryId) => ({
		parentEntryId,
		parentSessionId: "../test",
		id: parentEntryId,
		role: { id: "review" },
		model: { id: "child", provider: "p" },
		status: "completed",
		usage,
	}));
	const notifications = [];
	let command, tool;
	createAnalysisExtension(root, loadCatalog("en"), () => runs).factory({
		registerCommand(name, value) {
			assert.equal(name, "analyze");
			command = value;
		},
		registerTool(value) {
			tool = value;
		},
	});
	const ctx = {
		sessionManager: { getSessionId: () => "../test", getBranch: () => entries, getHeader: () => undefined },
		cwd: root,
		getContextUsage: () => undefined,
		scopedModels: [],
		isIdle: () => true,
		ui: { notify: (text) => notifications.push(text) },
		model: { id: "m", provider: "p" },
		modelRegistry: {
			streamSimple() {
				throw Error("unexpected request");
			},
		},
	};
	return { root, ctx, entries, tool, notifications, run: (args) => command.handler(args, ctx) };
}

test("analysis freezes active branch accounting, separates workflows and never exports transcript text", async (t) => {
	const f = fixture(t);
	await f.run("--json");
	const report = JSON.parse(f.notifications.at(-1));
	assert.equal(report.usage.inputTokens, 200);
	assert.equal(report.usage.outputTokens, 40);
	assert.equal(report.usage.unknownMessageCount, 1);
	assert.equal(report.models[0].output, 20);
	assert.equal(report.models[0].thinking, "high");
	assert.equal(report.models[0].reasoning, 5);
	assert.equal(report.modelMs, 1000);
	assert.equal(report.toolMs, 500);
	assert.equal(report.outputPerSecond, 20);
	assert.equal(report.slowest[0].turn, 1);
	assert.equal(report.phases[0].errors, 1);
	assert.equal(report.actions["TaskUpdate.completed"], 1);
	assert.equal(report.usage.cost, 0.4);
	assert.deepEqual(JSON.parse(readFileSync(report.path, "utf8")), report);
	assert.equal(report.persistentTurns, 2);
	assert.equal(report.tools[0].errors, 1);
	assert.equal(report.prompts, 1);
	assert.equal(report.children.length, 1);
	assert.equal(report.loops[0].outcome, "paused");
	assert.equal(report.flow.work, 1);
	assert.doesNotMatch(JSON.stringify(report), /secret|Fix the parser|Tests passed/);
	const result = await f.tool.execute("id", {}, undefined, undefined, f.ctx);
	assert.equal(JSON.parse(result.content[0].text).turns, 2);
	await f.run("--stats");
	await f.run("--stats");
	const files = readdirSync(join(f.root, "analyses"));
	assert.equal(files.length, 3);
	assert.equal(files.filter((file) => file.endsWith(".md")).length, 2);
	assert.match(f.notifications.at(-1), /TaskUpdate/);
	assert.doesNotMatch(f.notifications.at(-1), /secret/);
});

test("focused analysis sends bounded evidence without tool payloads and saves the interpretation", async (t) => {
	const f = fixture(t);
	let request;
	f.ctx.modelRegistry.streamSimple = (_model, input) => {
		request = input.messages.find((message) => message.role === "user").content;
		return {
			result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "Verification is incomplete." }] }),
		};
	};
	await f.run("Did the parser pass?");
	assert.match(request, /Did the parser pass/);
	assert.match(request, /Tests passed/);
	assert.doesNotMatch(request, /secret/);
	const dir = join(f.root, "analyses");
	const saved = readFileSync(join(dir, readdirSync(dir)[0]), "utf8");
	assert.match(saved, /Verification is incomplete/);
	assert.match(saved, /TaskUpdate/);
	assert.match(f.notifications.at(-1), /Verification is incomplete/);
});

test("provider failure preserves local statistics; invalid flags make no request or report", async (t) => {
	const f = fixture(t);
	let requests = 0;
	f.ctx.modelRegistry.streamSimple = () => {
		requests++;
		throw Error("private failure");
	};
	await f.run("--stats --json");
	assert.equal(requests, 0);
	assert.deepEqual(readdirSync(f.root), []);
	await f.run("");
	assert.equal(requests, 1);
	assert.match(f.notifications.at(-1), /Model review unavailable/);
	assert.doesNotMatch(f.notifications.at(-1), /private failure/);
	assert.equal(readdirSync(join(f.root, "analyses")).length, 1);
});
