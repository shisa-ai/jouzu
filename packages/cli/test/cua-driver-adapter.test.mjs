import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createToolSearchExtension } from "@earendil-works/pi-coding-agent";
import { StdioTransport } from "@earendil-works/pi-mcp";
import { Text, visibleWidth } from "@earendil-works/pi-tui";
import {
	assistantToolCalls,
	createQualifiedFlowSession,
	pngImage,
} from "../../../scripts/fixtures/pi-flow-session.mjs";
import { defaultCatalog } from "../dist/cli-messages.js";
import {
	attachCuaDriver,
	CUA_TOOLS,
	cuaAvailable,
	cuaLaunchOptions,
	cuaPolicy,
	cuaRelay,
	resolveCuaApp,
} from "../dist/cua-driver-adapter.js";
import { loadCatalog } from "../dist/locale-catalog.js";
import { createDeferredMcpExtension } from "../dist/mcp.js";

const target = { app: "com.apple.TextEdit" };
function fixture(t, overrides = {}) {
	const stateDir = mkdtempSync(join(tmpdir(), "cua session "));
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));
	const events = {};
	const servers = new Map();
	const commands = new Map();
	const statuses = [];
	const notes = [];
	let tool, permissions;
	const counts = { installs: 0, prompts: 0 };
	const pi = {
		on: (name, callback) => {
			events[name] = callback;
		},
		getAllTools: () => [{ name: "tool_search", reachesTools: () => "all" }],
		registerCommand(name, command) {
			commands.set(name, command);
			if (name === "cua-permissions") permissions = command.handler;
		},
		registerTool(definition) {
			tool = definition;
		},
		getMcpServers: () => [...servers].map(([name, config]) => ({ name, config })),
		registerMcpServer: (name, config) => servers.set(name, config),
		unregisterMcpServer: (name) => servers.delete(name),
	};
	const ctx = {
		sessionManager: { getSessionId: () => "current" },
		mode: overrides.mode ?? "tui",
		hasUI: true,
		isProjectTrusted: () => true,
		ui: {
			select: async (title, choices) => {
				if (title.includes("CuaDriver.app")) return choices.at(-1);
				counts.prompts++;
				if (!overrides.platform) assert.match(title, /com.apple.TextEdit/);
				assert.match(title, /provider/);
				return choices[1];
			},
			setStatus: (key, text) => statuses.push({ key, text }),
			notify: (message, type) => notes.push([message, type]),
		},
	};
	const transport = attachCuaDriver(
		pi,
		{
			stateDir,
			platform: "darwin",
			catalog: defaultCatalog(),
			install: async () => {
				counts.installs++;
				return stateDir;
			},
			...overrides,
		},
		() => overrides.configured ?? [],
	);
	events.session_start({}, ctx);
	events.input({ source: ctx.mode === "rpc" ? "rpc" : "interactive", text: "test" }, ctx);
	events.before_agent_start({ messageType: "user", prompt: "test" }, ctx);
	const run = (args = target, signal) => tool.execute("id", args, signal, undefined, ctx);
	const status = () => {
		const latest = statuses.findLast((item) => item.key === "jouzu-cua");
		return latest ? JSON.parse(latest.text) : undefined;
	};
	return {
		events,
		servers,
		commands,
		statuses,
		notes,
		counts,
		run,
		ctx,
		transport,
		stateDir,
		pi,
		status,
		permissions: () => permissions("", ctx),
	};
}
test("Cua coalesces approvals and registration, respects disable, and ends the grant on shutdown", async (t) => {
	const { events, servers, counts, run, ctx } = fixture(t);
	assert.equal(servers.size, 0);
	await Promise.all([run(), run()]);
	const config = servers.get("jouzu_cua");
	assert.equal(config.command, "Cua Driver 0.76.3 · com.apple.TextEdit");
	assert.equal(config.args, undefined);
	assert.equal(config.cwd, "/dev/null");
	assert.equal(config.env.PATH, "/dev/null");
	assert.equal(config.exposure, "hidden");
	assert.equal(config.toolExposure.get_window_state, "deferred");
	assert.equal(config.toolExposure.run_script, undefined);
	const result = await run();
	assert.match(result.content[0].text, /pid in every call.*cua-permissions/);
	assert.deepEqual(counts, { installs: 1, prompts: 1 });
	assert.equal(servers.get("jouzu_cua"), config);
	const call = { toolName: "mcp__jouzu_cua__click", input: {} };
	assert.equal(events.tool_call(call, ctx), undefined);
	assert.ok(events.tool_call({ ...call, parentToolCallId: "nested" }, ctx).block);
	assert.ok(events.tool_call({ ...call, toolName: "mcp__jouzu_cua__run_script" }, ctx).block);
	events.agent_end({}, ctx);
	assert.ok(events.tool_call(call, ctx).block);
	events.input({ source: "extension" }, ctx);
	events.before_agent_start({ messageType: "user" }, ctx);
	assert.ok(events.tool_call(call, ctx).block);
	events.session_shutdown({}, ctx);
	assert.equal(servers.size, 0);
});
test("RPC host opt-in grants desktop control and publishes structured status", async (t) => {
	const f = fixture(t, { mode: "rpc", rpcUserInput: true });
	assert.equal(f.status().state, "available");
	await f.run();
	const active = f.status();
	assert.equal(active.state, "active");
	assert.equal(active.grant.app, target.app);
	assert.equal(active.grant.driverVersion, "0.76.3");
	assert.equal(Date.parse(active.grant.expiresAt) - Date.parse(active.grant.grantedAt), 8 * 60 * 60 * 1000);
	assert.equal(Date.parse(active.grant.idleExpiresAt) - Date.parse(active.grant.grantedAt), 30 * 60 * 1000);
	const entry = { scope: "extension", name: "jouzu_cua", config: f.servers.get("jouzu_cua") };
	f.events.tool_result(
		{
			toolName: "mcp__jouzu_cua__click",
			content: [],
			structuredContent: { structuredContent: { effect: "partial", route: "accessibility" } },
			isError: false,
		},
		f.ctx,
	);
	assert.equal(f.status().activity.tool, "click");
	assert.equal(f.status().activity.effect, "partial");
	f.events.tool_result(
		{
			toolName: "mcp__jouzu_cua__check_permissions",
			content: [],
			structuredContent: { structuredContent: { accessibility: true, screen_recording: false } },
			isError: false,
		},
		f.ctx,
	);
	assert.equal(f.status().permissions.accessibility, true);
	assert.equal(f.status().permissions.screenRecording, false);
	assert.equal(typeof f.status().permissions.checkedAt, "string");
	await f.commands.get("cua-pause").handler("", f.ctx);
	assert.equal(f.servers.size, 0);
	assert.equal(f.status().state, "paused");
	await assert.rejects(f.run(), /paused/);
	assert.throws(() => f.transport(entry), /paused/);
	await f.commands.get("cua-resume").handler("", f.ctx);
	assert.equal(f.servers.size, 1);
	assert.equal(f.status().state, "active");
	await f.run();
	await f.commands.get("cua-stop").handler("", f.ctx);
	assert.equal(f.servers.size, 0);
	assert.equal(f.status().state, "stopped");
	await assert.rejects(f.run(), /stopped/);
	assert.throws(() => f.transport(entry), /stopped/);
	assert.ok(f.notes.some(([message]) => /stopped/.test(message)));
});
test("CUA idle expiry disconnects the server and requires fresh consent", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
	const f = fixture(t, { mode: "rpc", rpcUserInput: true });
	await f.run();
	const idle = 30 * 60_000;
	t.mock.timers.tick(idle - 1);
	const call = { toolName: "mcp__jouzu_cua__click" };
	assert.equal(f.events.tool_call(call, f.ctx), undefined);
	t.mock.timers.tick(1);
	assert.equal(f.status().state, "active");
	t.mock.timers.tick(idle - 1);
	assert.equal(f.status().state, "available");
	assert.equal(f.servers.size, 0);
	assert.equal(f.events.tool_call(call, f.ctx).block, true);
	await f.run();
	assert.equal(f.counts.prompts, 2);
});

test("CUA checks deadlines before resume, reconnect and tool calls even when timers are late", async (t) => {
	t.mock.timers.enable({ apis: ["Date"] });
	for (const action of ["resume", "connect", "call", "absolute"]) {
		const f = fixture(t, { mode: "rpc", rpcUserInput: true, launch: () => true });
		await f.run();
		const entry = { scope: "extension", name: "jouzu_cua", config: f.servers.get("jouzu_cua") };
		const call = { toolName: "mcp__jouzu_cua__click" };
		if (action === "resume") await f.commands.get("cua-pause").handler("", f.ctx);
		if (action === "absolute") {
			for (let i = 1; i < 24; i++) {
				t.mock.timers.tick(20 * 60_000);
				assert.equal(f.events.tool_call(call, f.ctx), undefined);
			}
		}
		t.mock.timers.tick((action === "absolute" ? 20 : 30) * 60_000);
		if (action === "resume") await f.commands.get("cua-resume").handler("", f.ctx);
		else if (action === "connect") assert.throws(() => f.transport(entry));
		else assert.equal(f.events.tool_call(call, f.ctx).block, true);
		assert.equal(f.status().state, "available");
		assert.equal(f.servers.size, 0);
		assert.throws(() => f.transport(entry));
	}
});

test("CUA stop survives tree navigation and reload but not a new session", async (t) => {
	const f = fixture(t, { mode: "rpc", rpcUserInput: true });
	await f.run();
	await f.commands.get("cua-stop").handler("", f.ctx);
	for (const event of ["session_tree", "session_start"]) {
		f.events[event]({ reason: "reload" }, f.ctx);
		f.events.input({ source: "rpc", text: "again" });
		f.events.before_agent_start({ messageType: "user", prompt: "again" });
		await assert.rejects(f.run(), /stopped/);
		assert.equal(f.status().state, "stopped");
	}
	f.ctx.sessionManager.getSessionId = () => "new";
	f.events.session_start({ reason: "new" }, f.ctx);
	assert.equal(f.status().state, "available");
});

test("RPC host opt-in still refuses automated input", async (t) => {
	const f = fixture(t, { mode: "rpc", rpcUserInput: true });
	f.events.agent_end();
	f.events.input({ source: "extension", text: "automated" });
	f.events.before_agent_start({ messageType: "user", prompt: "automated" });
	await assert.rejects(f.run());
	assert.equal(f.counts.prompts, 0);
	f.events.input({ source: "extension", text: "same" });
	f.events.input({ source: "rpc", text: "same" });
	f.events.before_agent_start({ messageType: "user", prompt: "same" });
	await assert.rejects(f.run());
	assert.equal(f.counts.prompts, 0);
	const g = fixture(t, { mode: "rpc", rpcUserInput: true });
	g.events.message_start({ message: { role: "custom", customType: "jouzu-flow" } });
	await assert.rejects(g.run());
	assert.equal(g.counts.prompts, 0);
});
test("RPC host without the user-input opt-in refuses desktop control", async (t) => {
	const f = fixture(t, { mode: "rpc" });
	await assert.rejects(f.run(), /trusted session started by the user/);
	assert.equal(f.counts.prompts, 0);
	assert.equal(f.servers.size, 0);
});
test("no grant on cancellation, untrusted, automated and non-terminal input, collision or invalid bundle ID", async (t) => {
	for (const kind of ["cancel", "trust", "auto", "rpc", "collision", "invalid", "custom"]) {
		const { ctx, run, servers, counts, events } = fixture(t);
		if (kind === "cancel") ctx.ui.select = async () => undefined;
		if (kind === "trust") ctx.isProjectTrusted = () => false;
		if (kind === "auto") events.input({ source: "extension" }, ctx);
		if (kind === "rpc") ctx.mode = "rpc";
		if (kind === "collision") servers.set("jouzu-cua", {});
		if (kind === "custom") events.message_start({ message: { role: "custom", customType: "jouzu-flow" } });
		await assert.rejects(run(kind === "invalid" ? { app: "evil\napp" } : target));
		assert.equal(counts.installs, 0, kind);
		assert.equal(servers.has("jouzu_cua"), false);
		events.session_shutdown({}, ctx);
		assert.equal(servers.size, kind === "collision" ? 1 : 0);
	}
});
test("a skill command reaches consent; expansion cannot pass automated input off as the user's", async (t) => {
	const command = "/skill:jouzu-cua Use TextEdit";
	const expanded = '<skill name="jouzu-cua">\nbody\n</skill>\n\nUse TextEdit';
	const start = (f, inputs, prompt) => {
		f.events.agent_end();
		for (const [source, text] of inputs) f.events.input({ source, text });
		f.events.before_agent_start({ messageType: "user", prompt });
	};
	const allowed = fixture(t);
	start(allowed, [["interactive", command]], expanded);
	await allowed.run();
	assert.equal(allowed.counts.prompts, 1);
	for (const inputs of [
		[
			["extension", "automated"],
			["interactive", command],
		],
		[
			["interactive", command],
			["extension", "automated"],
		],
	]) {
		const f = fixture(t);
		start(f, inputs, "automated");
		await assert.rejects(f.run());
		assert.equal(f.counts.prompts, 0);
	}
});
test("Cua fails closed on disabled configuration, missing search, offline install and late collisions", async (t) => {
	for (const mode of ["config", "offline", "missing", "late"]) {
		const f = fixture(t, { configured: mode === "config" ? ["jouzu-cua"] : [], offline: mode === "offline" });
		if (mode === "missing") f.pi.getAllTools = () => [];
		if (mode === "late")
			f.ctx.ui.select = async (_, choices) => {
				f.servers.set("jouzu_cua", {});
				return choices[1];
			};
		await assert.rejects(f.run());
		assert.equal(f.counts.installs, 0);
	}
});
test("Cua rechecks each connection and refuses expired registrations without taking over other servers", async (t) => {
	let launches = 0;
	const f = fixture(t, { launch: () => ++launches });
	await f.run();
	const entry = { scope: "extension", name: "jouzu_cua", config: f.servers.get("jouzu_cua") };
	assert.equal(f.transport({ ...entry, scope: "global" }), undefined);
	assert.equal(f.transport(entry), 1);
	assert.equal(f.transport(entry), 2);
	await assert.rejects(f.run({ app: "com.example.Other" }));
	f.events.session_shutdown();
	assert.throws(() => f.transport(entry));
});
test("reload, resume and tree navigation invalidate old grants and require new consent", async (t) => {
	const f = fixture(t, { inspect: () => ({ status: "ready" }), launch: () => true });
	for (const action of ["reload", "resume", "tree"]) {
		await f.run();
		const old = { scope: "extension", name: "jouzu_cua", config: f.servers.get("jouzu_cua") };
		if (action === "tree") f.events.session_tree();
		else {
			f.events.session_shutdown({ reason: action });
			f.events.session_start({ reason: action });
		}
		assert.equal(f.servers.size, 0);
		assert.throws(() => f.transport(old));
		await assert.rejects(f.run());
		f.events.input({ source: "interactive", text: "test" });
		f.events.before_agent_start({ messageType: "user", prompt: "test" });
		await f.run();
		assert.throws(() => f.transport(old));
	}
	assert.equal(f.counts.prompts, 4);
});
test("permission help before installation only explains how to start", async (t) => {
	const f = fixture(t, { inspect: () => ({ status: "absent" }) });
	let note;
	f.ctx.ui.notify = (value) => (note = value);
	await f.permissions();
	assert.match(note, /download/);
	assert.deepEqual(f.counts, { installs: 0, prompts: 0 });
});
test("Cua relay passes JSON over private pipes and closes on EOF", {
	skip: process.platform === "win32",
	timeout: 6000,
}, async (t) => {
	const { stateDir } = fixture(t);
	const transport = cuaRelay(
		{
			...cuaLaunchOptions(stateDir, stateDir, "darwin"),
			command: "/bin/sh",
			args: ["-c", "/bin/cat <in >out"],
		},
		"darwin",
	);
	t.after(() => transport.close());
	const response = new Promise((resolve) => transport.onMessage(resolve));
	await transport.start();
	const request = { jsonrpc: "2.0", id: 1, method: "ping" };
	await transport.send(request);
	assert.deepEqual(await response, request);
	await transport.close();
});
test("first installation offers both privacy panes before registration and cancellation leaves no grant", async (t) => {
	const opened = [];
	const f = fixture(t, { openSettings: (_root, pane) => opened.push(pane) });
	const choices = [1, 1, 2, undefined];
	f.ctx.ui.select = async (_title, items) => {
		assert.equal(items[0], "Cancel");
		assert.equal(f.servers.size, 0);
		return items[choices.shift()];
	};
	await assert.rejects(f.run());
	assert.equal(f.counts.installs, 1);
	assert.deepEqual(opened, ["Privacy_Accessibility", "Privacy_ScreenCapture"]);
	assert.equal(f.servers.size, 0);
});
test("macOS permission setup works over RPC with the opt-in", async (t) => {
	const opened = [];
	const f = fixture(t, {
		mode: "rpc",
		rpcUserInput: true,
		inspect: () => ({ status: "ready" }),
		openSettings: (_root, pane) => opened.push(pane),
	});
	let dialogs = 0;
	f.ctx.ui.select = async (title, items) => {
		dialogs++;
		assert.match(title, /CuaDriver.app/);
		return items[1];
	};
	await f.permissions();
	assert.equal(dialogs, 1);
	assert.deepEqual(opened, ["Privacy_Accessibility"]);
});
test("permission help opens no driver, handles errors and respects terminal and session boundaries", async (t) => {
	const f = fixture(t, {
		inspect: () => ({ status: "ready" }),
		openSettings: () => {
			throw Error("private error");
		},
	});
	const notes = [];
	f.ctx.ui.notify = (...n) => notes.push(n);
	let dialogs = 0;
	f.ctx.ui.select = async (title, items) => {
		dialogs++;
		assert.match(title, /CuaDriver.app/);
		assert.equal(items.length, 3);
		return items[1];
	};
	f.ctx.mode = "rpc";
	await f.permissions();
	assert.equal(dialogs, 0);
	f.ctx.mode = "tui";
	await f.permissions();
	assert.equal(notes[0][1], "error");
	assert.doesNotMatch(notes[0][0], /private error/);
	assert.equal(f.counts.installs, 0);
	assert.equal(f.servers.size, 0);
	f.ctx.ui.select = async (_, items) => {
		f.events.session_shutdown();
		return items[1];
	};
	await f.permissions();
	assert.equal(notes.length, 1);
});
test("permission setup labels and wrapped instructions fit 48 columns in each catalog", async (t) => {
	for (const locale of ["en", "ja", "zh-Hans", "zh-Hant"]) {
		const f = fixture(t, { catalog: loadCatalog(locale), inspect: () => ({ status: "ready" }) });
		let seen = false;
		f.ctx.ui.select = async (title, items) => {
			seen = true;
			assert.match(title, /CuaDriver.app/);
			assert.ok(new Text(title, 1, 0).render(48).every((line) => visibleWidth(line) <= 48));
			assert.ok(items.every((item) => visibleWidth(item) <= 42));
		};
		await f.permissions();
		assert.ok(seen);
	}
});
test("Cua cannot register after cancellation while a download finishes", async (t) => {
	let resolve;
	const done = new Promise((r) => {
		resolve = r;
	});
	const { run, servers, events } = fixture(t, { install: () => done });
	const task = run();
	await new Promise((r) => setImmediate(r));
	events.session_shutdown();
	resolve("/unused");
	await assert.rejects(task);
	assert.equal(servers.size, 0);
});
test("Cua launches a private, bounded app with no inherited credentials, daemon, profile grants or updates", () => {
	const options = cuaLaunchOptions("/private/a path", "/private/session", "darwin");
	assert.equal(options.inheritEnv, false);
	assert.equal(options.command, "/usr/bin/open");
	assert.deepEqual(options.args.slice(-3), ["--args", "mcp", "--direct"]);
	assert.ok(options.args.includes(join("/private/a path", "CuaDriver.app")));
	assert.equal(options.env.CUA_DRIVER_PERMISSION_MODE, "bounded");
	assert.equal(options.env.CUA_DRIVER_RS_TELEMETRY_ENABLED, "0");
	assert.equal(options.env.CUA_DRIVER_RS_UPDATE_CHECK, "false");
	assert.equal(options.env.OPENAI_API_KEY, undefined);
	const policy = JSON.parse(cuaPolicy(target.app, "darwin"));
	assert.deepEqual(policy.resources.apps, [{ bundle_id: target.app, launch: true, windows: "all" }]);
	assert.deepEqual(policy.allow.tools, CUA_TOOLS);
	assert.ok(
		!policy.allow.tools.some((n) =>
			/script|steps|browser|record|install|clipboard|kill|config|desktop|list_apps/.test(n),
		),
	);
});
test("desktop control is offered only with a driver build and a desktop", () => {
	assert.ok(cuaAvailable("darwin", "arm64", "22.0.0", {}));
	assert.ok(!cuaAvailable("darwin", "arm64", "21.6.0", {}));
	assert.ok(cuaAvailable("win32", "x64", "10.0.26100", {}));
	assert.ok(cuaAvailable("linux", "x64", "6.1.0", { DISPLAY: ":0" }));
	assert.ok(cuaAvailable("linux", "arm64", "6.1.0", { WAYLAND_DISPLAY: "wayland-0" }));
	assert.ok(!cuaAvailable("linux", "x64", "6.1.0", {}));
	assert.ok(!cuaAvailable("freebsd", "x64", "14.0", { DISPLAY: ":0" }));
});
test("Linux and Windows drivers get the desktop environment without credentials", () => {
	const source = {
		HOME: "/home/user",
		DISPLAY: ":0",
		WAYLAND_DISPLAY: "wayland-0",
		XMODIFIERS: "@im=fcitx",
		OPENAI_API_KEY: "secret",
		SystemRoot: "C:\\Windows",
		USERPROFILE: "C:\\Users\\user",
	};
	const linux = cuaLaunchOptions("/state/driver", "/state/session", "linux", source);
	assert.equal(linux.inheritEnv, false);
	assert.deepEqual(linux.args, ["mcp", "--direct"]);
	assert.ok(linux.command.endsWith("cua-driver"));
	// Apps the driver starts inherit this environment, so they need the real home directory.
	assert.equal(linux.env.HOME, "/home/user");
	assert.equal(linux.env.XMODIFIERS, "@im=fcitx");
	assert.equal(linux.env.CUA_DRIVER_RS_HOME, "/state/session");
	assert.equal(linux.env.CUA_DRIVER_RS_ENABLE_WAYLAND, "1");
	const x11 = cuaLaunchOptions("/d", "/s", "linux", { HOME: "/home/user", DISPLAY: ":0" });
	assert.equal(x11.env.CUA_DRIVER_RS_ENABLE_WAYLAND, undefined);
	const windows = cuaLaunchOptions("C:\\d", "C:\\s", "win32", source);
	assert.ok(windows.command.endsWith("cua-driver.exe"));
	assert.equal(windows.env.USERPROFILE, "C:\\Users\\user");
	assert.equal(windows.env.PATH, "C:\\Windows\\System32;C:\\Windows");
	for (const { env, cwd } of [linux, x11, windows]) {
		assert.equal(env.OPENAI_API_KEY, undefined);
		assert.equal(env.CUA_DRIVER_PERMISSION_MODE, "bounded");
		assert.notEqual(cwd, "/state/session");
	}
	assert.deepEqual(JSON.parse(cuaPolicy("/usr/bin/editor", "linux")).resources.apps, [
		{ executable: "/usr/bin/editor", launch: true, windows: "all" },
	]);
	// The Linux driver splits launch paths at spaces and would start /opt/My.
	assert.equal(JSON.parse(cuaPolicy("/opt/My App/app", "linux")).resources.apps[0].launch, false);
	assert.equal(JSON.parse(cuaPolicy("C:\\My App\\app.exe", "win32")).resources.apps[0].launch, true);
});
test("Linux approval names the resolved program and refuses scripts and relative paths", {
	skip: process.platform !== "linux",
}, async (t) => {
	const f = fixture(t, { platform: "linux", inspect: () => ({ status: "ready" }) });
	const program = realpathSync(process.execPath);
	const link = join(f.stateDir, "editor");
	symlinkSync(program, link);
	const script = join(f.stateDir, "launcher");
	writeFileSync(script, "#!/bin/sh\n");
	chmodSync(script, 0o755);
	const plain = join(f.stateDir, "not-executable");
	writeFileSync(plain, "\x7fELF");
	chmodSync(plain, 0o644);
	assert.equal(resolveCuaApp(link, "linux"), program);
	for (const app of [script, plain, f.stateDir, "editor", "com.apple.TextEdit", "/missing", ""])
		assert.equal(resolveCuaApp(app, "linux"), undefined, app);
	await assert.rejects(f.run({ app: script }), /launcher script/);
	assert.equal(f.counts.prompts, 0);
	let title;
	f.ctx.ui.select = async (text, choices) => {
		title = text;
		return choices[1];
	};
	const result = await f.run({ app: link });
	assert.ok(title.includes(program) && !title.includes(link));
	assert.ok(f.servers.get("jouzu_cua").command.endsWith(program));
	assert.doesNotMatch(result.content[0].text, /cua-permissions/);
	await f.run({ app: program });
});
test("first Linux installation needs no macOS permission step", { skip: process.platform !== "linux" }, async (t) => {
	const f = fixture(t, { platform: "linux", inspect: () => ({ status: "absent" }) });
	await f.run({ app: process.execPath });
	assert.deepEqual(f.counts, { installs: 1, prompts: 1 });
	assert.equal(f.servers.size, 1);
});
test("closing the Linux driver keeps apps it started", {
	skip: process.platform !== "linux",
	timeout: 10000,
}, async (t) => {
	const { stateDir } = fixture(t);
	const pids = join(stateDir, "pids");
	const transport = cuaRelay(
		{
			...cuaLaunchOptions(stateDir, stateDir, "linux"),
			command: "/bin/sh",
			// Stands in for the driver: start an app, report both process IDs, then serve until EOF.
			args: ["-c", `sleep 30 </dev/null >/dev/null 2>&1 & echo "$$ $!" >"${pids}"; exec cat`],
		},
		"linux",
	);
	const response = new Promise((resolve) => transport.onMessage(resolve));
	await transport.start();
	const request = { jsonrpc: "2.0", id: 1, method: "ping" };
	await transport.send(request);
	assert.deepEqual(await response, request);
	const [driver, app] = readFileSync(pids, "utf8").trim().split(" ").map(Number);
	t.after(() => process.kill(app, "SIGKILL"));
	await transport.close();
	assert.throws(() => process.kill(driver, 0));
	process.kill(app, 0);
});
test("a Linux driver that ignores EOF still ends on close", {
	skip: process.platform !== "linux",
	timeout: 10000,
}, async (t) => {
	const { stateDir } = fixture(t);
	const pid = join(stateDir, "pid");
	const transport = cuaRelay(
		{
			...cuaLaunchOptions(stateDir, stateDir, "linux"),
			command: "/bin/sh",
			args: ["-c", `echo $$ >"${pid}"; echo '{"jsonrpc":"2.0","method":"ready"}'; exec sleep 30`],
		},
		"linux",
	);
	const ready = new Promise((resolve) => transport.onMessage(resolve));
	await transport.start();
	await ready;
	await transport.close();
	assert.throws(() => process.kill(Number(readFileSync(pid, "utf8")), 0));
});
const fixtureServer = `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
const {method,id}=JSON.parse(line);if(id===undefined)return;
const result=method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:method==='tools/list'?{tools:['get_window_state','run_script'].map(name=>({name,description:'window image fixture',inputSchema:{type:'object',properties:{}}}))}:method==='tools/call'?{content:[${JSON.stringify(pngImage)}]}:{};
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n');});`;
test("MCP bootstrap activates discovery and delivers an image in the same prompt, without saved configuration", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "cua-provider-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(root, { recursive: true, force: true });
	});
	const builtin = createDeferredMcpExtension((pi, config) => {
		const ui = (ctx) => ({
			...ctx,
			mode: "tui",
			hasUI: true,
			isProjectTrusted: () => true,
			ui: { select: async (_, choices) => (choices.length === 4 ? choices[3] : choices[1]) },
		});
		const adapted = {
			...pi,
			on: (event, handler) => pi.on(event, (ev, ctx) => handler(ev, ui(ctx))),
			registerTool: (tool) =>
				pi.registerTool({ ...tool, execute: (id, p, s, u, ctx) => tool.execute(id, p, s, u, ui(ctx)) }),
		};
		return attachCuaDriver(
			adapted,
			{
				stateDir: root,
				platform: "darwin",
				catalog: defaultCatalog(),
				install: async () => root,
				launch: () => new StdioTransport({ command: process.execPath, args: ["-e", fixtureServer], inheritEnv: false }),
			},
			config,
		);
	});
	const name = "mcp__jouzu_cua__get_window_state";
	const script = ["computer_use", "tool_search", name];
	const { session, bodies, shutdown } = await createQualifiedFlowSession(t, {
		extensions: [{ ...builtin, builtin: false }, createToolSearchExtension()],
		script: [
			...script.map((n, i) =>
				assistantToolCalls({
					name: n,
					id: `call-${i}`,
					arguments: i === 0 ? target : i === 1 ? { query: "window image" } : {},
				}),
			),
			{ text: "done" },
		],
	});
	assert.ok(!session.getActiveToolNames().includes("tool_search"));
	await session.prompt("test");
	const results = session.messages.filter((m) => m.role === "toolResult");
	assert.deepEqual(
		results.map((r) => [r.toolName, r.isError]),
		script.map((n) => [n, false]),
		JSON.stringify(results),
	);
	assert.ok(bodies[1].tools.some((t) => t.function.name === "tool_search"));
	assert.ok(bodies[2].tools.some((t) => t.function.name === name));
	assert.ok(!JSON.stringify(bodies).includes("mcp__jouzu_cua__run_script"));
	assert.ok(JSON.stringify(bodies[3].messages).includes(`data:image/png;base64,${pngImage.data}`));
	assert.equal(existsSync(join(root, "mcp.json")), false);
	await shutdown();
});
