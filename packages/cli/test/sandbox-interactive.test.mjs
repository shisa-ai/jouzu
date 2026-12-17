import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { resolveCatalog } from "../dist/locale-catalog.js";
import { resolveJouzuPaths } from "../dist/paths.js";
import { createApprovalDialog, quietMs } from "../dist/sandbox/approval-dialog.js";
import {
	createSandboxExtension,
	refusedSandboxFlag,
	SANDBOX_STATUS,
	sandboxExtensions,
	sandboxPiArguments,
} from "../dist/sandbox/extension.js";
import { permissions } from "../dist/sandbox/permissions.js";
import { openProject } from "../dist/sandbox/project.js";
import { terminalTextWidth } from "../dist/terminal-layout.js";

const supported = ["linux", "win32", "darwin"].includes(process.platform);
const theme = { fg: (_role, text) => text, bold: (text) => text };
const up = "\x1b[A",
	down = "\x1b[B",
	left = "\x1b[D",
	right = "\x1b[C",
	enter = "\r",
	esc = "\x1b",
	pageDown = "\x1b[6~";

function dialog(request = {}, { locale = "en", rows = 40, mode = "ask" } = {}) {
	const clock = { now: 0 };
	const answers = [];
	const component = createApprovalDialog({
		request: { action: "read", path: "/other/app/notes", root: "/work", folders: ["/other/app", "/other"], ...request },
		mode,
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
			for (let step = 0; step < 10; step++) {
				if (component.render(200).some((line) => line.startsWith(`> ${label}`))) return;
				component.handleInput(down);
			}
			assert.fail(`no choice starts with: ${label}`);
		},
	};
}

test("approval dialog: each choice gives the decision it describes", () => {
	const cases = [
		[{}, "Allow once", "once"],
		[{}, "Allow reading this file", { kind: "file", path: "/other/app/notes", scope: "project" }],
		[{}, "Allow reading /other/app in this", { kind: "folder", path: "/other/app", scope: "project" }],
		[{}, "Allow reading /other/app in every", { kind: "folder", path: "/other/app", scope: "global" }],
		[{}, "Switch to auto-read", { mode: "auto-read" }],
		[{}, "Switch to auto until", { mode: "auto" }],
		[
			{ action: "write", before: null, after: "x" },
			"Allow reading and changing /other/app",
			{ kind: "folder", path: "/other/app", scope: "project" },
		],
	];
	for (const [request, label, allow] of cases) {
		const view = dialog(request);
		view.ready();
		view.choose(label);
		view.press(enter);
		assert.deepEqual(view.answers, [{ allow }], label);
	}
	const writing = dialog({ action: "edit", before: "a", after: "b" }).text();
	assert.doesNotMatch(writing, /every project|auto-read/);
	assert.doesNotMatch(dialog({}, { mode: "auto-read" }).text(), /Switch to auto-read/);
	assert.doesNotMatch(dialog({ action: "list", path: "/other/app" }).text(), /this file/);
	assert.doesNotMatch(dialog({ folders: [] }).text(), /in every project|Allow reading \//);
});

test("approval dialog: the folder choice widens to a parent and back", () => {
	const view = dialog();
	view.ready();
	view.press(left);
	view.choose("Allow reading /other/app in this");
	view.press(left, left);
	assert.match(view.text(), /> Allow reading \/other in this project/);
	view.press(right);
	assert.match(view.text(), /> Allow reading \/other\/app in this project/);
	view.press(left, enter);
	assert.deepEqual(view.answers, [{ allow: { kind: "folder", path: "/other", scope: "project" } }]);
});

test("approval dialog: deny, and deny with a note", () => {
	for (const keys of [[esc], ["\x03"]]) {
		const view = dialog();
		view.ready();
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
});

test("approval dialog: long diffs scroll, hidden characters show, and every line fits", () => {
	const after = Array.from({ length: 60 }, (_, index) => `line ${index}`).join("\n");
	const tall = dialog({ action: "write", before: null, after }, { rows: 24 });
	tall.ready();
	assert.match(tall.text(), /\+ line 0\n/);
	assert.doesNotMatch(tall.text(), /line 59/);
	for (let i = 0; i < 30; i++) tall.press(pageDown);
	assert.match(tall.text(), /\+ line 59/);
	assert.ok(tall.component.render(100).length <= 24);
	for (const locale of ["en", "ja", "zh-Hans", "zh-Hant"])
		for (const width of [24, 38, 80]) {
			const view = dialog(
				{ action: "edit", path: "/other/日本語/\u202enotes", before: "old", after: "new \x1b[2J\u202e\u200b" },
				{ locale },
			);
			const text = view.text(width);
			for (const hidden of ["\x1b", "\u202e", "\u200b"]) assert.equal(text.includes(hidden), false);
			assert.match(text.replaceAll("\n", ""), /\\u\{202e\}/);
			assert.doesNotMatch(text, /jouzu[.-]cli/, "every message has a translation");
			for (const line of text.split("\n")) assert.ok(terminalTextWidth(line) <= width, line);
		}
});

async function host(t, { tools, cwd, mode = "tui" } = {}) {
	const base = realpathSync(mkdtempSync(join(process.platform === "win32" ? homedir() : tmpdir(), "jouzu-host-")));
	const root = join(base, "app"),
		other = join(base, "other");
	mkdirSync(root);
	mkdirSync(other);
	const file = join(other, "notes");
	writeFileSync(file, "first");
	const paths = resolveJouzuPaths({ homeOverride: join(base, "state") });
	const view = await openProject(root, paths);
	const access = permissions(view, paths, Date.now, "off");
	t.after(async () => {
		await view.close();
		rmSync(base, { recursive: true, force: true });
	});
	const handlers = new Map(),
		commands = new Map(),
		registered = [],
		notices = [],
		status = new Map();
	let shutdown = 0;
	const ui = {
		notify: (message, level) => notices.push([level, message]),
		setStatus: (key, value) => status.set(key, value),
		answer: undefined,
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
	const ctx = { cwd: cwd ?? root, mode, ui, shutdown: () => shutdown++ };
	const pi = {
		registerTool: (tool) => registered.push(tool),
		registerCommand: (name, command) => commands.set(name, command),
		on: (name, handler) => handlers.set(name, handler),
		getAllTools: () => [...registered, ...(tools ?? [])].map((tool) => ({ exposure: "direct", ...tool })),
	};
	createSandboxExtension(view, paths, access, resolveCatalog("en").bundle).factory(pi);
	const call = async (name, input, signal) => {
		const refused = await handlers.get("tool_call")({ toolName: name, input }, ctx);
		if (refused?.block) throw new Error(refused.reason);
		const tool = registered.find((entry) => entry.name === name);
		return (await tool.execute("id", input, signal, undefined, ctx)).content[0].text;
	};
	return {
		...{ base, root, other, file, access, handlers, commands, notices, status, ui, ctx, call },
		start: () => handlers.get("session_start")({}, ctx),
		stopped: () => shutdown,
	};
}

test("sandbox interface: prompts, modes and commands work in a session", { skip: !supported }, async (t) => {
	const { start, stopped, ui, call, file, access, status, commands, notices, ctx, handlers } = await host(t);
	await start();
	assert.equal(stopped(), 0);
	assert.equal(status.get(SANDBOX_STATUS), "auto-read");
	assert.equal(await call("inspect_read", { path: file }), "first");
	ui.answer = (done) => done({ deny: "use the copy in docs" });
	await assert.rejects(
		call("workspace_write", { path: file, content: "no" }),
		/SANDBOX_APPROVAL_DECLINED: use the copy in docs/,
	);
	ui.answer = (done) => done({ allow: { mode: "auto" } });
	await call("workspace_write", { path: file, content: "second" });
	assert.equal(status.get(SANDBOX_STATUS), "auto");

	await commands.get("mode").handler("ask", ctx);
	assert.equal(access.mode(), "ask");
	assert.equal(status.get(SANDBOX_STATUS), "ask");
	assert.match(notices.at(-1)[1], /Saved for this project/);
	await commands.get("mode").handler("auto", ctx);
	assert.match(notices.at(-1)[1], /until you close Jouzu/);
	await commands.get("mode").handler("ask", ctx);
	await commands.get("mode").handler("everything", ctx);
	assert.equal(access.mode(), "ask");
	assert.equal(notices.at(-1)[0], "warning");
	assert.deepEqual(
		commands
			.get("mode")
			.getArgumentCompletions("auto")
			.map((item) => item.value),
		["auto-read", "auto"],
	);

	ui.answer = (done) => done({ allow: { kind: "file", path: file, scope: "project" } });
	await call("inspect_read", { path: file });
	assert.equal(access.access().length, 1);
	ui.select = async (_title, labels) => labels[0];
	await commands.get("permissions").handler("", ctx);
	assert.equal(access.access().length, 0);

	ui.answer = undefined;
	const stop = new AbortController();
	const waiting = call("inspect_read", { path: file }, stop.signal);
	const refused = assert.rejects(waiting, /SANDBOX_CANCELLED/);
	while (!ui.opened) await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setTimeout(resolve, 50));
	stop.abort();
	await refused;

	await handlers.get("session_shutdown")({}, ctx);
	await assert.rejects(call("inspect_read", { path: file }), /SANDBOX_APPROVAL_REQUIRED/);
});

test("sandbox interface: host shortcuts and other folders are refused", { skip: !supported }, async (t) => {
	const { start, base, root, other, handlers, ctx } = await host(t);
	await start();
	const shell = handlers.get("user_bash")({ command: "id" }, ctx);
	assert.equal(shell.result.exitCode, 1);
	assert.match(shell.result.output, /outside the sandbox/);
	const session = (name, cwd) => {
		const path = join(base, `${name}.jsonl`);
		writeFileSync(path, `${typeof cwd === "string" ? JSON.stringify({ type: "session", cwd }) : "broken"}\n`);
		return path;
	};
	const before = handlers.get("session_before_switch");
	assert.equal(before({ reason: "new" }, ctx), undefined);
	assert.equal(before({ targetSessionFile: session("same", root) }, ctx), undefined);
	for (const path of [
		session("other", other),
		session("gone", join(base, "gone")),
		session("broken"),
		join(base, "no"),
	])
		assert.deepEqual(before({ targetSessionFile: path }, ctx), { cancel: true });
});

test("sandbox interface: an unexpected tool or folder stops the session", { skip: !supported }, async (t) => {
	for (const options of [{ tools: [{ name: "bash" }] }, { cwd: homedir() }]) {
		const { start, stopped, call, notices } = await host(t, options);
		await start();
		assert.equal(stopped(), 1);
		assert.equal(notices.at(-1)[0], "error");
		await assert.rejects(call("inspect_list", { path: "." }));
	}
	const { start, call } = await host(t);
	await start();
	await assert.rejects(call("bash", { command: "id" }), /SANDBOX_TOOL_MISMATCH/);
});

test("sandbox interface: launch options cannot add code or tools", () => {
	for (const args of [["-e", "x"], ["--tools=bash"], ["--model", "a/b", "--skill", "x"], ["--approve"]])
		assert.ok(refusedSandboxFlag(args), args.join(" "));
	assert.equal(refusedSandboxFlag(["--model", "a/b", "--continue"]), undefined);
	assert.equal(refusedSandboxFlag(["--", "--tools"]), undefined);
	const args = sandboxPiArguments(["--continue"], ["inspect_read", "workspace_write"]);
	assert.deepEqual(args.slice(0, 2), ["--tools", "inspect_read,workspace_write"]);
	for (const flag of ["--no-extensions", "--no-skills", "--no-mcp", "--no-approve"]) assert.ok(args.includes(flag));
	const kept = sandboxExtensions(
		[{ name: "jouzu-workflow" }, { name: "llama.cpp", builtin: true }, () => {}, { name: "jouzu" }],
		{ name: SANDBOX_STATUS },
	);
	assert.deepEqual(
		kept.map((extension) => extension.name),
		["llama.cpp", "jouzu", SANDBOX_STATUS],
	);
	assert.equal(kept[0].builtin, false);
});
