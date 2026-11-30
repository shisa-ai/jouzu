import assert from "node:assert/strict";
import { test } from "node:test";
import { isRpcPiStartup, usesMachineReadableStdout } from "../dist/interactive-startup.js";

test("detects Pi protocol and event modes in both argument forms", () => {
	assert.equal(usesMachineReadableStdout(["--mode", "rpc"]), true);
	assert.equal(usesMachineReadableStdout(["--mode", "json"]), true);
	assert.equal(usesMachineReadableStdout(["--mode=rpc"]), true);
	assert.equal(usesMachineReadableStdout(["--mode=json"]), true);
	assert.equal(usesMachineReadableStdout(["--model", "gpt-5", "--mode", "rpc", "--no-themes"]), true);
});

test("leaves human-readable modes and unrelated arguments alone", () => {
	assert.equal(usesMachineReadableStdout([]), false);
	assert.equal(usesMachineReadableStdout(["--mode", "text"]), false);
	assert.equal(usesMachineReadableStdout(["--mode", "print"]), false);
	assert.equal(usesMachineReadableStdout(["--mode=text"]), false);
	assert.equal(usesMachineReadableStdout(["--print"]), false);
	assert.equal(usesMachineReadableStdout(["--session", "01a02007-8a6e-753c-b232-babb4ba4f3d5"]), false);
	assert.equal(usesMachineReadableStdout(["--mode"]), false);
	assert.equal(usesMachineReadableStdout(["--mode="]), false);
});

test("detects an RPC start in both argument forms", () => {
	assert.equal(isRpcPiStartup(["--mode", "rpc"]), true);
	assert.equal(isRpcPiStartup(["--mode=rpc"]), true);
	assert.equal(isRpcPiStartup(["--model", "gpt-5", "--mode", "rpc", "--no-session"]), true);
});

test("does not treat other modes or a model named rpc as an RPC start", () => {
	assert.equal(isRpcPiStartup([]), false);
	assert.equal(isRpcPiStartup(["--mode", "json"]), false);
	assert.equal(isRpcPiStartup(["--mode=print"]), false);
	assert.equal(isRpcPiStartup(["--print"]), false);
	assert.equal(isRpcPiStartup(["--model", "rpc"]), false);
	assert.equal(isRpcPiStartup(["--mode"]), false);
});
