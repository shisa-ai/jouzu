import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { assistantToolCalls, sseFor } from "../../../scripts/fixtures/pi-flow-session.mjs";
import { lastStatus, launchRpc, response, rpcHome } from "./fixtures/rpc-runtime.mjs";

const cuaEnv = {
	JOUZU_CUA: "1",
	JOUZU_CUA_RPC_USER_INPUT: "1",
	DISPLAY: process.env.DISPLAY ?? ":99",
};

test("RPC host opt-in loads desktop control and exposes its commands and status", async (t) => {
	const home = await rpcHome(t, 9);
	const f = launchRpc(t, home, ["--approve"], { noExtensions: false, noTools: false, env: cuaEnv });
	await f.waitFor(() => lastStatus(f.frames, "jouzu-cua"), "desktop-control status");
	assert.equal(lastStatus(f.frames, "jouzu-cua").state, "available");
	f.send({ id: "commands", type: "get_commands" });
	await f.waitFor(() => response(f.frames, "commands"), "commands response");
	const names = response(f.frames, "commands").data.commands.map((command) => command.name);
	for (const name of ["cua-pause", "cua-resume", "cua-stop"]) assert.ok(names.includes(name), name);
	for (const [command, state] of [
		["/cua-pause", "paused"],
		["/cua-resume", "available"],
		["/cua-stop", "stopped"],
	]) {
		const id = command.slice(1);
		f.send({ id, type: "prompt", message: command });
		await f.waitFor(() => response(f.frames, id), `${command} response`);
		assert.equal(response(f.frames, id).success, true);
		await f.waitFor(() => lastStatus(f.frames, "jouzu-cua")?.state === state, `${command} status`);
	}
});

test("RPC approval, interruption, MCP discovery and driver results reach the host", async (t) => {
	const app = "com.example.Editor";
	const bodies = [];
	const script = [];
	const server = createServer(async (request, res) => {
		let raw = "";
		for await (const chunk of request) raw += chunk;
		bodies.push(JSON.parse(raw));
		const call = script.shift();
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(sseFor(call ? assistantToolCalls({ id: `call-${bodies.length}`, ...call }) : { text: "done" }));
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	const home = await rpcHome(t, server.address().port);
	const preload = new URL("./fixtures/cua-rpc-driver.mjs", import.meta.url);
	const f = launchRpc(t, home, ["--approve"], {
		noExtensions: false,
		noTools: false,
		env: { ...cuaEnv, NODE_OPTIONS: `--import=${preload}` },
	});
	const status = () => lastStatus(f.frames, "jouzu-cua");
	const control = async (message, state) => {
		const id = `control-${f.frames.length}`;
		f.send({ id, type: "prompt", message });
		const ack = await f.waitFor(() => response(f.frames, id), message);
		assert.equal(ack.data?.disposition, "handled", JSON.stringify(ack));
		await f.waitFor(() => status()?.state === state, state);
	};
	// Automation started by the agent must not count as this host's person-started input.
	const probe = f.frames.length;
	script.push({
		name: "bash",
		arguments: { command: 'echo "cua=$JOUZU_CUA input=${JOUZU_CUA_RPC_USER_INPUT-unset}"' },
	});
	f.send({ id: "environment", type: "prompt", message: "Print the environment" });
	await f.waitFor(() => f.frames.slice(probe).some((frame) => frame.type === "agent_settled"), "environment");
	const printed = f.frames.slice(probe).find((frame) => frame.type === "tool_execution_end");
	assert.match(JSON.stringify(printed?.result), /cua=1 input=unset/);
	for (const action of ["deny", "cancel", "pause", "approve"]) {
		const start = f.frames.length;
		const since = (predicate) => f.frames.slice(start).find(predicate);
		script.push({ name: "computer_use", arguments: { app } });
		f.send({ id: action, type: "prompt", message: `Use desktop control for ${app}: ${action}` });
		const dialog = await f.waitFor(
			() => since((frame) => frame.method === "select" || frame.type === "agent_settled"),
			"approval",
		);
		assert.equal(dialog.method, "select", JSON.stringify(bodies.at(-1)?.messages.at(-1)));
		assert.ok(dialog.title.includes(app));
		assert.ok(dialog.title.includes("/cua-stop"), dialog.title);
		await f.waitFor(() => status()?.pendingApp === app, "pending app");
		if (action === "approve") {
			script.push(
				{ name: "tool_search", arguments: { query: "fixture desktop" } },
				{ name: "mcp__jouzu_cua__check_permissions" },
				{ name: "mcp__jouzu_cua__click" },
			);
		}
		if (action === "pause") await control("/cua-pause", "paused");
		f.send({
			type: "extension_ui_response",
			id: dialog.id,
			...(action === "cancel" ? { cancelled: true } : { value: dialog.options[action === "deny" ? 0 : 1] }),
		});
		await f.waitFor(() => since((frame) => frame.type === "agent_settled"), "turn settled");
		if (action === "pause") await control("/cua-resume", "available");
		if (action !== "approve") {
			assert.equal(status().state, "available");
			assert.equal(status().grant, undefined);
		}
	}
	assert.ok(bodies.some((body) => body.tools?.some((tool) => tool.function.name === "mcp__jouzu_cua__click")));
	assert.equal(status().grant.app, app);
	assert.equal(status().permissions?.screenRecording, false, JSON.stringify(status()));
	assert.equal(status().activity.effect, "partial");
	await control("/cua-pause", "paused");
	const grantedAt = status().grant.grantedAt;
	await control("/cua-resume", "active");
	const restart = f.frames.length;
	script.push(
		{ name: "tool_search", arguments: { query: "fixture desktop" } },
		{ name: "mcp__jouzu_cua__check_permissions" },
	);
	f.send({ id: "reconnect", type: "prompt", message: "Check desktop permissions again" });
	await f.waitFor(() => f.frames.slice(restart).some((frame) => frame.type === "agent_settled"), "reconnect");
	assert.equal(status().grant.grantedAt, grantedAt);
	assert.ok(
		f.frames
			.slice(restart)
			.some(
				(frame) =>
					frame.type === "tool_execution_end" &&
					frame.toolName === "mcp__jouzu_cua__check_permissions" &&
					!frame.isError,
			),
	);
	await control("/cua-stop", "stopped");
	assert.equal(status().grant, undefined);
});

test("RPC mode does not load desktop control without the user-input opt-in", async (t) => {
	const home = await rpcHome(t, 9);
	const f = launchRpc(t, home, [], {
		noExtensions: false,
		noTools: false,
		env: { JOUZU_CUA: "1", DISPLAY: process.env.DISPLAY ?? ":99" },
	});
	f.send({ id: "state", type: "get_state" });
	await f.waitFor(() => response(f.frames, "state"), "state response");
	assert.equal(lastStatus(f.frames, "jouzu-cua"), undefined);
	f.send({ id: "commands", type: "get_commands" });
	await f.waitFor(() => response(f.frames, "commands"), "commands response");
	assert.ok(!response(f.frames, "commands").data.commands.some((command) => command.name === "cua-stop"));
});
