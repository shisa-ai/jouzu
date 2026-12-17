import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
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

function dialog(request = {}, { locale = "en", rows = 40, mode = "ask", draft } = {}) {
	const clock = { now: 0 };
	const answers = [];
	const component = createApprovalDialog({
		request: { action: "read", path: "/other/app/notes", root: "/work", folders: ["/other/app", "/other"], ...request },
		mode,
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

test("approval dialog: each choice gives the decision it describes", () => {
	const cases = [
		[{}, "Allow once", "once"],
		[{}, "Allow this folder until", { kind: "folder", path: "/other/app", scope: "session" }],
		[{}, "Always allow this file", { kind: "file", path: "/other/app/notes", scope: "project" }],
		[{}, "Always allow this folder", { kind: "folder", path: "/other/app", scope: "project" }],
		[{}, "Always allow this folder everywhere", { kind: "folder", path: "/other/app", scope: "global" }],
		[{}, "Switch to auto-read", { mode: "auto-read" }],
		[{}, "Switch to auto until", { mode: "auto" }],
		[
			{ action: "write", before: null, after: "x" },
			"Always allow this folder",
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
	assert.match(writing, /^> Allow once$/m, "the answer that allows least comes first");
	assert.doesNotMatch(writing, /everywhere|auto-read/);
	assert.doesNotMatch(dialog({}, { mode: "auto-read" }).text(), /Switch to auto-read/);
	assert.doesNotMatch(dialog({ action: "list", path: "/other/app" }).text(), /this file$/m);
	assert.doesNotMatch(dialog({ folders: [] }).text(), /this folder/);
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
	assert.deepEqual(view.answers, [{ allow: { kind: "folder", path: "/other", scope: "project" } }]);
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
			for (const request of [{}, { action: "write", before: null, after }, { action: "list", path }])
				for (const draft of [false, true]) {
					const view = dialog(
						{ path: `${path}/notes`, folders: [path, "/home/someone"], ...request },
						{ locale, rows, draft },
					);
					view.ready();
					for (let step = 0; step < 9; step++) {
						const lines = view.component.render(width);
						const where = `${locale} ${width}x${rows} ${request.action} ${step}\n${lines.join("\n")}`;
						assert.ok(lines.length <= rows, where);
						if (rows >= 24 && width >= 80) assert.ok(lines.length <= rows - 6, where);
						assert.equal(lines.filter((line) => line.startsWith("> ")).length, 1, where);
						assert.ok(lines.join("").includes("Ctrl+C"), where);
						assert.match(lines.join(""), /notes|repository/, where);
						if (request.after) assert.ok(lines.includes("+ line"), where);
						view.press(down);
					}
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
		theme,
		draft: "",
		getEditorText: () => ui.draft,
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
		...{ paths, view },
		start: (reason = "startup") => handlers.get("session_start")({ reason }, ctx),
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
	ui.select = async (title, labels) => {
		assert.match(title, /ask, saved for this project/);
		return labels[0];
	};
	await commands.get("permissions").handler("", ctx);
	assert.equal(access.access().length, 0);
	assert.match(notices.at(-2)[1], /Removed\. Jouzu will ask before the agent reads there/);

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

test("sandbox interface: a session says which mode and access it restored", { skip: !supported }, async (t) => {
	const { start, notices, file, other, access, paths, view, commands, ctx, ui } = await host(t);
	await start();
	assert.deepEqual(notices, [], "nothing was saved yet");
	await access.setMode("ask");
	access.setApproval(async () => ({ kind: "folder", path: other, scope: "project" }));
	await access.change(file, "second");
	access.setApproval(async () => ({ kind: "file", path: file, scope: "project" }));

	const again = async (reason, env) => {
		const seen = [];
		if (env) process.env.JOUZU_SANDBOX_APPROVAL = env;
		try {
			const next = permissions(view, paths, Date.now, "off");
			const handlers = new Map();
			createSandboxExtension(view, paths, next, resolveCatalog("en").bundle).factory({
				registerTool() {},
				registerCommand() {},
				on: (name, handler) => handlers.set(name, handler),
				getAllTools: () => next.tools.map((name) => ({ name, exposure: "direct" })),
			});
			await handlers.get("session_start")(
				{ reason },
				{ ...ctx, ui: { ...ui, notify: (message) => seen.push(message), setStatus() {} } },
			);
			await handlers.get("session_shutdown")({}, ctx);
		} finally {
			delete process.env.JOUZU_SANDBOX_APPROVAL;
		}
		return stripVTControlCharacters(seen.join("\n"));
	};
	assert.match(await again("startup"), /Restored \/mode ask .*\nRestored saved access for this project: 1\./);
	assert.equal(await again("reload"), "");
	assert.doesNotMatch(await again("startup", "auto-read"), /\/mode/, "the environment chose this mode");
	await access.setMode("deny");
	assert.match(
		await again("startup"),
		/^Restored \/mode deny [^\n]*$/,
		"deny refuses saved access, so none is in effect",
	);

	await access.setMode("ask");
	const answers = [];
	ui.select = async (_title, labels) => {
		answers.push(labels);
		return answers.length === 1 ? labels[0] : undefined;
	};
	await access.setMode("auto");
	await commands.get("permissions").handler("", ctx);
	assert.match(answers[0][0], /Read and change .* in this project$/);
	assert.ok(notices.some(([level, message]) => level === "warning" && /mode auto still allows it/.test(message)));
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
