import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createFlowSession } from "../../../scripts/fixtures/pi-flow-session.mjs";
import { bashLimits, createBashJobs } from "../dist/bash-jobs.js";

test("Bash limits default to a soft handoff with one quiet reminder", () => {
	assert.deepEqual(bashLimits({}), { foreground: 120, quiet: 600, hard: 0 });
	assert.deepEqual(
		bashLimits({ JOUZU_BASH_FOREGROUND_SECONDS: "0", JOUZU_BASH_QUIET_SECONDS: "0", JOUZU_BASH_MAX_SECONDS: "300" }),
		{ foreground: 0, quiet: 0, hard: 300 },
	);
	assert.throws(() => bashLimits({ JOUZU_BASH_MAX_SECONDS: "-1" }), /JOUZU_BASH_MAX_SECONDS/);
});

async function fixture(t, limits) {
	const notices = [];
	const extension = createBashJobs(limits);
	const { session } = await createFlowSession(t, {
		tools: ["bash", "bash_job"],
		shutdownExtensions: true,
		extensions: [
			{
				...extension,
				factory(pi) {
					return extension.factory({
						...pi,
						sendMessage(message) {
							notices.push(message.content);
						},
					});
				},
			},
		],
	});
	await session.bindExtensions({
		onError(e) {
			throw Error(JSON.stringify(e));
		},
	});
	const run = (name, args, signal) =>
		session.agent.state.tools.find((tool) => tool.name === name).execute("call", args, signal);
	const shutdown = () => session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
	return { run, notices, root: session.sessionManager.getCwd(), shutdown };
}

test("the same Bash process continues, reminds once and can be stopped", async (t) => {
	const { run, notices, root } = await fixture(t, { foreground: 0.1, quiet: 0.2, hard: 5 });
	const result = await run("bash", { command: "echo once >> count; echo started; sleep 10" });
	const id = result.details.jobId;
	assert.ok(id);
	await delay(600);
	assert.equal(notices.length, 1);
	assert.match(notices[0], /no output/i);
	assert.match((await run("bash_job", { id, action: "log" })).content[0].text, /started/);
	await run("bash_job", { id, action: "stop" });
	assert.equal(notices.length, 2);
	assert.match(notices[1], /aborted/i);
	assert.equal((await readFile(join(root, "count"), "utf8")).trim(), "once");
});

test("completion reaches the session after the foreground call returns", async (t) => {
	const { session, requests } = await createFlowSession(t, {
		tools: ["+bash"],
		shutdownExtensions: true,
		extensions: [createBashJobs({ foreground: 0.05, quiet: 0, hard: 5 })],
	});
	await session.bindExtensions({ onError: (error) => assert.fail(JSON.stringify(error)) });
	assert.ok(session.getActiveToolNames().includes("bash_job"));
	const bash = session.agent.state.tools.find((tool) => tool.name === "bash");
	const result = await bash.execute("call", { command: "sleep 0.3; echo completed" });
	assert.ok(result.details.jobId);
	await delay(900);
	await session.agent.waitForIdle();
	assert.match(JSON.stringify(requests), /completed/);
});

test("shutdown stops detached commands without sending stale notifications", async (t) => {
	const { run, notices, shutdown } = await fixture(t, { foreground: 0.05, quiet: 0.5, hard: 5 });
	const controller = new AbortController();
	const result = await run("bash", { command: "sleep 10" }, controller.signal);
	controller.abort();
	await delay(100);
	assert.ok((await run("bash_job", { action: "list" })).content[0].text.includes(result.details.jobId));
	await shutdown();
	assert.deepEqual(notices, []);
});

test("hard deadline still applies after handoff", async (t) => {
	const { run, notices } = await fixture(t, { foreground: 0.05, quiet: 0, hard: 0.3 });
	const result = await run("bash", { command: "sleep 10" });
	assert.ok(result.details.jobId);
	await delay(700);
	assert.equal(notices.length, 1);
	assert.match(notices[0], /timed out after 0.3/);
});

test("foreground results, cancellation and the shorter hard limit survive", async (t) => {
	const { run, notices } = await fixture(t, { foreground: 0, quiet: 0, hard: 2 });
	assert.match((await run("bash", { command: "echo ok" })).content[0].text, /ok/);
	await assert.rejects(run("bash", { command: "sleep 10", timeout: 0.1 }), /timed out after 0.1/);
	await assert.rejects(run("bash", { command: "sleep 10", timeout: 8 }), /timed out after 2/);
	const controller = new AbortController();
	const pending = run("bash", { command: "sleep 10" }, controller.signal);
	controller.abort();
	await assert.rejects(pending, /aborted/i);
	assert.deepEqual(notices, []);
});
