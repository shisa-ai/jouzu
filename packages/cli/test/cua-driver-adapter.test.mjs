import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createToolSearchExtension } from "@earendil-works/pi-coding-agent";
import { StdioTransport } from "@earendil-works/pi-mcp";
import {
	assistantToolCalls,
	createQualifiedFlowSession,
	pngImage,
} from "../../../scripts/fixtures/pi-flow-session.mjs";
import { defaultCatalog } from "../dist/cli-messages.js";
import { attachCuaDriver, CUA_TOOLS, cuaLaunchOptions, cuaPolicy, cuaRelay } from "../dist/cua-driver-adapter.js";
import { createDeferredMcpExtension } from "../dist/mcp.js";

const target = { bundle_id: "com.apple.TextEdit" };
function fixture(t, overrides = {}) {
	const stateDir = mkdtempSync(join(tmpdir(), "cua session "));
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));
	const events = {};
	const servers = new Map();
	let tool;
	const counts = { installs: 0, prompts: 0 };
	const pi = {
		on: (name, callback) => {
			events[name] = callback;
		},
		getAllTools: () => [{ name: "tool_search", reachesTools: () => "all" }],
		registerTool(definition) {
			tool = definition;
		},
		getMcpServers: () => [...servers].map(([name, config]) => ({ name, config })),
		registerMcpServer: (name, config) => servers.set(name, config),
		unregisterMcpServer: (name) => servers.delete(name),
	};
	const ctx = {
		mode: "tui",
		hasUI: true,
		isProjectTrusted: () => true,
		ui: {
			select: async (title, choices) => {
				counts.prompts++;
				assert.match(title, /com.apple.TextEdit/);
				assert.match(title, /provider/);
				return choices[1];
			},
		},
	};
	const transport = attachCuaDriver(
		pi,
		{
			stateDir,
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
	events.input({ source: "interactive", text: "test" }, ctx);
	events.before_agent_start({ messageType: "user", prompt: "test" }, ctx);
	const run = (args = target, signal) => tool.execute("id", args, signal, undefined, ctx);
	return { events, servers, counts, run, ctx, transport, stateDir, pi };
}
test("Cua coalesces approvals and registration, respects disable, and ends the grant on shutdown", async (t) => {
	const { events, servers, counts, run, ctx } = fixture(t);
	assert.equal(servers.size, 0);
	await Promise.all([run(), run()]);
	const config = servers.get("jouzu_cua");
	assert.equal(config.exposure, "hidden");
	assert.equal(config.toolExposure.get_window_state, "deferred");
	assert.equal(config.toolExposure.run_script, undefined);
	const result = await run();
	assert.match(result.content[0].text, /type_text.*pid.*element_token/);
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
test("no grant on cancellation, untrusted, automated and non-terminal input, collision or invalid bundle ID", async (t) => {
	for (const kind of ["cancel", "trust", "auto", "rpc", "collision", "invalid", "custom"]) {
		const { ctx, run, servers, counts, events } = fixture(t);
		if (kind === "cancel") ctx.ui.select = async () => undefined;
		if (kind === "trust") ctx.isProjectTrusted = () => false;
		if (kind === "auto") events.input({ source: "extension" }, ctx);
		if (kind === "rpc") ctx.mode = "rpc";
		if (kind === "collision") servers.set("jouzu-cua", {});
		if (kind === "custom") events.message_start({ message: { role: "custom", customType: "jouzu-flow" } });
		await assert.rejects(run(kind === "invalid" ? { bundle_id: "evil\napp" } : target));
		assert.equal(counts.installs, 0, kind);
		assert.equal(servers.has("jouzu_cua"), false);
		events.session_shutdown({}, ctx);
		assert.equal(servers.size, kind === "collision" ? 1 : 0);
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
	await assert.rejects(f.run({ bundle_id: "com.example.Other" }));
	f.events.session_shutdown();
	assert.throws(() => f.transport(entry));
});
test("Cua relay passes JSON over private pipes and closes on EOF", {
	skip: process.platform === "win32",
	timeout: 6000,
}, async (t) => {
	const { stateDir } = fixture(t);
	const transport = cuaRelay({
		...cuaLaunchOptions(stateDir, stateDir),
		command: "/bin/sh",
		args: ["-c", "/bin/cat <in >out"],
	});
	t.after(() => transport.close());
	const response = new Promise((resolve) => transport.onMessage(resolve));
	await transport.start();
	const request = { jsonrpc: "2.0", id: 1, method: "ping" };
	await transport.send(request);
	assert.deepEqual(await response, request);
	await transport.close();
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
	const options = cuaLaunchOptions("/private/a path", "/private/session");
	assert.equal(options.inheritEnv, false);
	assert.equal(options.command, "/usr/bin/open");
	assert.deepEqual(options.args.slice(-3), ["--args", "mcp", "--direct"]);
	assert.ok(options.args.includes("/private/a path/CuaDriver.app"));
	assert.equal(options.env.CUA_DRIVER_PERMISSION_MODE, "bounded");
	assert.equal(options.env.CUA_DRIVER_RS_TELEMETRY_ENABLED, "0");
	assert.equal(options.env.CUA_DRIVER_RS_UPDATE_CHECK, "false");
	assert.equal(options.env.OPENAI_API_KEY, undefined);
	const policy = JSON.parse(cuaPolicy(target.bundle_id));
	assert.deepEqual(policy.resources.apps, [{ ...target, launch: true, windows: "all" }]);
	assert.deepEqual(policy.allow.tools, CUA_TOOLS);
	assert.ok(
		!policy.allow.tools.some((n) => /script|steps|browser|record|install|clipboard|kill|config|desktop/.test(n)),
	);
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
			ui: { select: async (_, choices) => choices[1] },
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
