import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SubagentManager } from "../dist/subagents/manager.js";
import { defaultAgentConfig } from "../dist/subagents/roles.js";
import { codexKey, codexMessage } from "./fixtures/codex-transport.mjs";

test("a Codex child uses the parent's resolved access token without a login store", { timeout: 30_000 }, async () => {
	const cwd = await mkdtemp(join(tmpdir(), "jouzu-child-codex-"));
	const requests = [];
	const server = createServer((req, res) => {
		req.resume();
		requests.push(req.headers);
		const item = codexMessage("msg_1", "READY");
		const events = [
			{ type: "response.output_item.done", output_index: 0, item },
			{ type: "response.completed", response: { id: "resp_1", status: "completed", output: [item] } },
		];
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
	});
	// Force the real Codex transport to use its HTTP fallback on loopback.
	server.on("upgrade", (_req, socket) => socket.destroy());
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const { promise, resolve } = Promise.withResolvers();
	const paths = { configDir: join(cwd, "config"), stateDir: join(cwd, "state") };
	const manager = new SubagentManager(paths, "codex-parent", 1, undefined, resolve);
	try {
		manager.launch({
			cwd,
			role: { ...defaultAgentConfig().roles[1], thinking: "off" },
			task: "Reply READY.",
			auth: {
				apiKey: codexKey,
				baseUrl: `http://127.0.0.1:${server.address().port}`,
				headers: { "x-fixture": "parent" },
			},
			model: {
				provider: "openai-codex",
				id: "gpt-5.4",
				name: "Codex fixture",
				api: "openai-codex-responses",
				baseUrl: "http://127.0.0.1:1",
				headers: { "x-fixture": "model" },
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128000,
				maxTokens: 512,
			},
		});
		const run = await promise;
		assert.equal(run.status, "completed", run.result);
		assert.equal(run.result, "READY");
		assert.equal(requests.length, 1);
		assert.equal(requests[0].authorization, `Bearer ${codexKey}`);
		assert.equal(requests[0]["x-fixture"], "parent");
		assert.ok(!JSON.stringify(run).includes(codexKey));
		assert.ok(!(await readFile(run.sessionFile, "utf8")).includes(codexKey));
	} finally {
		await manager.dispose();
		server.closeAllConnections();
		server.close();
		await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
	}
});
