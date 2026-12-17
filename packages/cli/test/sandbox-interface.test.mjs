import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { resolveCatalog } from "../dist/locale-catalog.js";
import { resolveJouzuPaths } from "../dist/paths.js";
import { createApprovalDialog, quietMs } from "../dist/sandbox/approval-dialog.js";
import { announceMs, createSandboxInterface, createSandboxRules } from "../dist/sandbox/extension.js";
import { newGrant, SANDBOX_STATUS, savedAccess } from "../dist/sandbox/saved.js";
import { Sandbox } from "../dist/sandbox/session.js";
import { limitsCommands } from "../dist/sandbox/shell.js";
import { terminalTextWidth } from "../dist/terminal-layout.js";

const theme = { fg: (_role, text) => text, bold: (text) => text };
const up = "\x1b[A",
	down = "\x1b[B",
	left = "\x1b[D",
	right = "\x1b[C",
	enter = "\r",
	esc = "\x1b",
	pageDown = "\x1b[6~";

function dialog(request = {}, { locale = "en", rows = 40, draft } = {}) {
	const clock = { now: 0 };
	const answers = [];
	const component = createApprovalDialog({
		request: {
			access: "write",
			kind: "outside",
			path: "/other/app/notes",
			folders: ["/other/app", "/other"],
			...request,
		},
		folder: (typed) => (typed.startsWith("/") ? typed : undefined),
		draft,
		theme,
		keybindings: new KeybindingsManager(TUI_KEYBINDINGS),
		catalog: resolveCatalog(locale).bundle,
		rows: () => rows,
		done: (answer) => answers.push(answer),
		now: () => clock.now,
	});
	return {
		answers,
		clock,
		component,
		ready: () => {
			clock.now += quietMs;
		},
		press: (...keys) => {
			for (const key of keys) component.handleInput(key);
		},
		text: (width = 100) => component.render(width).join("\n"),
		/** Move to the row that starts with a label, as a person reading the screen would. */
		choose(label) {
			for (let step = 0; step < 12; step++) {
				if (component.render(200).some((line) => line.startsWith(`> ${label}`))) return;
				component.handleInput(down);
			}
			assert.fail(`no choice starts with: ${label}`);
		},
	};
}

test("approval dialog: each choice gives the answer it describes", () => {
	const folder = "/other/app";
	for (const [label, answer] of [
		["Allow once", { allow: "once" }],
		["Allow this folder until", { allow: "session", folder }],
		["Always allow this folder in this project", { allow: "project", folder }],
		["Allow everything until", { allow: "everything" }],
		["Deny", { deny: undefined }],
	]) {
		const view = dialog();
		view.ready();
		view.choose(label);
		view.press(enter);
		assert.deepEqual(view.answers, [answer], label);
	}
	assert.match(dialog().text(), /^> Allow once$/m, "the answer that allows least comes first");
	assert.doesNotMatch(dialog({ kind: "secret", access: "read" }).text(), /another folder/);
});

test("approval dialog: another folder can be typed", () => {
	const view = dialog();
	view.ready();
	view.choose("Allow another folder");
	view.press(enter);
	for (let i = 0; i < 20; i++) view.press("\x7f");
	view.press(..."nope", enter);
	assert.deepEqual(view.answers, []);
	assert.match(view.text(), /Enter a full path/);
	for (let i = 0; i < 4; i++) view.press("\x7f");
	view.press(..."/other", enter);
	assert.deepEqual(view.answers, [{ allow: "session", folder: "/other" }]);
});

test("approval dialog: the folder choice widens to a parent and back", () => {
	const view = dialog();
	view.ready();
	view.press(left);
	view.choose("Always allow this folder");
	view.press(left, left);
	assert.match(view.text(), /^\/other$/m);
	view.press(right);
	assert.match(view.text(), /^\/other\/app$/m);
	view.press(left, enter);
	assert.deepEqual(view.answers, [{ allow: "project", folder: "/other" }]);
});

test("approval dialog: deny, and deny with a note", () => {
	for (const keys of [[esc], ["\x03"]]) {
		const view = dialog();
		view.press(...keys, enter);
		assert.deepEqual(view.answers, [{ deny: undefined }], "only the first answer counts");
	}
	const view = dialog();
	view.ready();
	view.press(up, enter);
	view.press(..."draft", esc);
	assert.deepEqual(view.answers, [], "Esc leaves the note without answering");
	view.press(enter, ..." use docs", enter);
	assert.deepEqual(view.answers, [{ deny: "draft use docs" }]);
	const long = dialog();
	long.ready();
	long.press(up, enter, `\x1b[200~${"あ".repeat(600)}\x1b[201~`, enter);
	assert.equal([...long.answers[0].deny].length, 500);
});

test("approval dialog: keys typed for something else never approve", () => {
	const early = dialog();
	for (let i = 0; i < 20; i++) {
		early.clock.now += quietMs - 1;
		early.press(enter);
	}
	assert.deepEqual(early.answers, []);
	early.ready();
	early.press(enter);
	assert.deepEqual(early.answers, [{ allow: "once" }]);

	const message = dialog();
	message.press(..."please als");
	message.ready();
	message.press("o", enter);
	message.ready();
	message.press(enter);
	assert.deepEqual(message.answers, []);
	assert.match(message.text(), /You were typing/);
	message.press(down, up, enter);
	assert.deepEqual(message.answers, [{ allow: "once" }]);

	const draft = dialog({}, { draft: true });
	draft.ready();
	draft.press(enter);
	assert.deepEqual(draft.answers, [], "Enter may have been meant for the unsent message");
	assert.match(draft.text(), /You were typing/);
	draft.press(down, up, enter);
	assert.deepEqual(draft.answers, [{ allow: "once" }]);
});

test("approval dialog: long diffs scroll, hidden characters show, and every line fits", () => {
	const after = Array.from({ length: 60 }, (_, index) => `line ${index}`).join("\n");
	const tall = dialog({ access: "write", changes: [{ before: null, after }] }, { rows: 24 });
	tall.ready();
	assert.match(tall.text(), /\+ line 0\n/);
	assert.doesNotMatch(tall.text(), /line 59/);
	for (let i = 0; i < 30; i++) tall.press(pageDown);
	assert.match(tall.text(), /\+ line 59/);
	assert.ok(tall.component.render(100).length <= 24);
	for (const locale of ["en", "ja", "zh-Hans", "zh-Hant"])
		for (const width of [24, 38, 80]) {
			const view = dialog(
				{ path: "/other/日本語/\u202enotes", changes: [{ before: "old", after: "new \x1b[2J\u202e\u200b" }] },
				{ locale },
			);
			const text = view.text(width);
			for (const hidden of ["\x1b", "\u202e", "\u200b"]) assert.equal(text.includes(hidden), false);
			assert.match(text.replaceAll("\n", ""), /\\u\{202e\}/);
			assert.doesNotMatch(text, /jouzu[.-]cli/, "every message has a translation");
			for (const line of text.split("\n")) assert.ok(terminalTextWidth(line) <= width, line);
		}
});

test("approval dialog: the question, the selected answer and how to deny stay on screen", () => {
	const path = `/home/someone/${"projects/".repeat(9)}repository`;
	const after = "line\n".repeat(80);
	for (const locale of ["en", "ja", "zh-Hans", "zh-Hant"])
		for (const [width, rows] of [
			[40, 16],
			[40, 24],
			[60, 20],
			[80, 24],
			[120, 40],
		])
			for (const request of [
				{ access: "read" },
				{ changes: [{ before: null, after }] },
				{ access: "read", kind: "secret", path, reason: "Deploy needs it." },
			])
				for (const draft of [false, true]) {
					const view = dialog(
						{ path: `${path}/notes`, folders: [path, "/home/someone"], ...request },
						{ locale, rows, draft },
					);
					view.ready();
					for (let step = 0; step < 9; step++) {
						const lines = view.component.render(width);
						const where = `${locale} ${width}x${rows} ${request.kind} ${step}\n${lines.join("\n")}`;
						assert.ok(lines.length <= rows, where);
						if (rows >= 24 && width >= 80) assert.ok(lines.length <= rows - 6, where);
						assert.equal(lines.filter((line) => line.startsWith("> ")).length, 1, where);
						assert.ok(lines.join("").includes("Ctrl+C"), where);
						assert.match(lines.join(""), /notes|repository/, where);
						if (request.changes) assert.ok(lines.includes("+ line"), where);
						view.press(down);
					}
				}
});

/** A session with the sandbox on, and a fake interface that answers its questions. */
function host(t, { mode = "tui", before } = {}) {
	const base = realpathSync(mkdtempSync(join(homedir(), ".jouzu-sandbox-ui-")));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const root = join(base, "app");
	const other = join(base, "other");
	mkdirSync(root);
	mkdirSync(other);
	const file = join(other, "notes");
	writeFileSync(file, "first");
	const paths = resolveJouzuPaths({ homeOverride: join(base, "state") });
	before?.({ root, other, paths });
	const sandbox = Sandbox.open(root, paths);
	const handlers = new Map();
	const commands = new Map();
	const tools = new Map();
	const notices = [];
	const status = new Map();
	const ui = {
		notify: (message, level) => notices.push([level, stripVTControlCharacters(message)]),
		setStatus: (key, value) => status.set(key, value),
		theme,
		getEditorText: () => "",
		select: async () => undefined,
		confirm: async () => true,
		async custom(factory, options) {
			assert.equal(options.blocked.kind, "permission");
			return new Promise((done) => {
				ui.opened = factory(
					{ terminal: { rows: 40 }, requestRender() {} },
					theme,
					new KeybindingsManager(TUI_KEYBINDINGS),
					done,
				);
				ui.answer?.(done);
			});
		},
	};
	const ctx = { cwd: root, mode, ui };
	const pi = {
		registerTool: (tool) => tools.set(tool.name, tool),
		registerCommand: (name, command) => commands.set(name, command),
		on: (name, handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
	};
	createSandboxRules(sandbox, (path, cwd) => resolve(cwd, path)).factory(pi);
	createSandboxInterface(sandbox, paths, resolveCatalog("en").bundle).factory(pi);
	const emit = async (name, event, context = ctx) => {
		for (const handler of handlers.get(name) ?? []) {
			const result = await handler(event, context);
			if (result) return result;
		}
	};
	const call = (toolName, input, signal) => emit("tool_call", { toolName, input }, { ...ctx, signal });
	return { base, root, other, file, paths, sandbox, commands, tools, notices, status, ui, ctx, emit, call };
}

test("sandbox interface: file tools ask, commands are limited, and modes switch", async (t) => {
	const h = host(t);
	await h.emit("session_start", { reason: "startup" });
	assert.equal(h.status.get(SANDBOX_STATUS), "ask");
	assert.equal(await h.call("read", { path: h.file }), undefined);
	assert.equal(await h.call("write", { path: "AGENTS.md", content: "x" }), undefined);
	assert.equal(await h.call("workflow_status", {}), undefined, "tools without a path are left alone");
	h.ui.answer = (done) => done({ deny: "use docs" });
	const edit = { path: h.file, edits: [{ oldText: "first", newText: "second" }] };
	assert.match((await h.call("edit", edit)).reason, /said no.*use docs/);
	assert.match(h.ui.opened.render(100).join("\n"), /- first\n\+ second/, "the question shows the change");
	const bash = { command: "echo hi" };
	await h.call("bash", bash);
	if (limitsCommands) assert.match(bash.command, /'echo hi'$/);
	h.ui.answer = (done) => done({ allow: "everything" });
	assert.equal(await h.call("edit", edit), undefined);
	assert.equal(h.status.get(SANDBOX_STATUS), "auto");
	const open = { command: "echo hi" };
	await h.call("bash", open);
	assert.equal(open.command, "echo hi");

	await h.commands.get("mode").handler("deny", h.ctx);
	assert.equal(h.sandbox.mode, "deny");
	assert.match(h.notices.at(-1)[1], /Saved for this project/);
	await h.commands.get("mode").handler("nonsense", h.ctx);
	assert.equal(h.sandbox.mode, "deny");
	assert.equal(h.notices.at(-1)[0], "warning");
});

test("sandbox interface: oversized changes distinguish creation from replacement", async (t) => {
	const h = host(t);
	await h.emit("session_start", { reason: "startup" });
	h.ui.answer = (done) => done({ deny: undefined });
	const preview = async (path, content) => {
		await h.call("write", { path, content });
		return h.ui.opened.render(100).join("\n");
	};
	const large = "a".repeat(1 << 20);
	assert.match(await preview(join(h.other, "new"), large), /Creating a file.*Too large/);
	assert.match(await preview(h.file, large), /existing file.*too large/);
	writeFileSync(h.file, large);
	assert.match(await preview(h.file, "x"), /Replacing an existing file.*No preview/);
});

test("sandbox interface: request_access asks with the agent's reason", async (t) => {
	const h = host(t);
	await h.emit("session_start", { reason: "startup" });
	const ask = (path, access = "write") =>
		h.tools
			.get("request_access")
			.execute("id", { path, access, command: "npm install", reason: "Install it." }, undefined, undefined, h.ctx);
	h.ui.answer = (done) => done({ allow: "project", folder: h.other });
	assert.match((await ask(h.other)).content[0].text, /^Allowed/);
	assert.match(h.ui.opened.render(100).join("\n"), /The agent says: Install it\./);
	assert.match(h.ui.opened.render(100).join("\n"), /\$ npm install/);
	h.ui.answer = (done) => done({ deny: undefined });
	await assert.rejects(ask(join(h.base, "third")), /said no/);
	if (limitsCommands) {
		h.ui.answer = (done) => done({ allow: "once" });
		const third = join(h.base, "third");
		await ask(third);
		await h.emit("agent_end", {});
		const retry = { command: "npm install" };
		await h.call("bash", retry);
		assert.ok(!retry.command.includes(third));
	}

	h.ui.select = async (_title, labels) => {
		assert.match(labels[0], /other in this project$/);
		h.ui.select = async () => undefined;
		return labels[0];
	};
	await h.commands.get("permissions").handler("", h.ctx);
	assert.equal(h.sandbox.grants().length, 0);
});

test("sandbox interface: a failure the limits caused says how to ask", async (t) => {
	const h = host(t);
	const result = (text, isError = true) =>
		h.emit("tool_result", { toolName: "bash", isError, content: [{ type: "text", text }] });
	if (limitsCommands) {
		const failure = "touch: Read-only file system";
		assert.match((await result(failure)).content[1].text, /No additional access/);
		await h.emit("session_start", { reason: "startup" });
		assert.match((await result(failure)).content[1].text, /request_access/);
		assert.equal(await result("Permission denied (publickey)."), undefined);
		h.sandbox.setMode("deny");
		assert.doesNotMatch((await result(failure)).content[1].text, /request_access/);
	}
	assert.equal(await result("assertion failed"), undefined);
	assert.equal(await result("grep: x: Permission denied", false), undefined);
});

test("sandbox interface: stopping the turn closes the question", async (t) => {
	const h = host(t);
	await h.emit("session_start", { reason: "startup" });
	const stop = new AbortController();
	const waiting = h.call("write", { path: h.file, content: "x" }, stop.signal);
	while (!h.ui.opened) await new Promise((done) => setImmediate(done));
	stop.abort();
	assert.match((await waiting).reason, /without an answer/);
	await h.emit("session_shutdown", {});
	assert.match((await h.call("write", { path: h.file, content: "x" })).reason, /nobody can answer/);
	assert.equal(readFileSync(h.file, "utf8"), "first");
});

test("sandbox interface: a session says what it restored, once", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const fresh = host(t);
	await fresh.emit("session_start", { reason: "startup" });
	t.mock.timers.tick(announceMs);
	const restored = (list) => list.filter(([level]) => level === "info");
	assert.deepEqual(restored(fresh.notices), []);
	const h = host(t, {
		before: ({ root, other, paths }) =>
			savedAccess(paths.stateDir, root).save({ mode: "ask", folders: [newGrant(other, "write")] }),
	});
	await h.emit("session_start", { reason: "startup" });
	t.mock.timers.tick(announceMs);
	const [[, text]] = restored(h.notices);
	assert.match(text, /Sandbox mode ask, saved for this project.*\nExtra access saved for this project: 1\./);
	const before = h.notices.length;
	await h.emit("session_start", { reason: "reload" });
	t.mock.timers.tick(announceMs);
	assert.equal(h.notices.length, before);
});
