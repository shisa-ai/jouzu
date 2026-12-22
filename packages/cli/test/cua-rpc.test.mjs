import assert from "node:assert/strict";
import { test } from "node:test";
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
