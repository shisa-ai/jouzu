/**
 * Disk exhaustion against a filesystem that is really full, not an injected error. The outer test
 * mounts a small private tmpfs and runs this file again inside it; that run holds the cases.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { assistantToolCalls } from "../../../scripts/fixtures/pi-flow-session.mjs";
import { fillDisk, runOnTmpfs, tmpfsUnavailable } from "../../../scripts/fixtures/tmpfs.mjs";
import { storageFailureDetail } from "../dist/flow-control/storage-failure.js";
import { assembledSession, installedProducerExtensions } from "./fixtures/flow-assembly.mjs";
import { waitForFlow } from "./fixtures/flow-session-ingress.mjs";

const mounted = process.env.JOUZU_TEST_TMPFS;
if (mounted) defineCases(mounted);
else {
	test("a session recovers after its disk fills and space is freed", async (t) => {
		const directory = mkdtempSync(join(tmpdir(), "jouzu-disk-full-"));
		t.after(() => rmdirSync(directory));
		const unavailable = tmpfsUnavailable(directory);
		if (unavailable) return t.skip(unavailable);
		const env = { ...process.env, JOUZU_TEST_TMPFS: directory };
		// The nested process reports its own cases; without this it would write to the outer harness.
		delete env.NODE_TEST_CONTEXT;
		const command = [process.execPath, "--test-reporter=tap", fileURLToPath(import.meta.url)];
		const { code, signal, output } = await runOnTmpfs("32m", directory, command, { env });
		assert.equal(code, 0, `disk-full cases failed (${signal ?? `exit ${code}`}):\n${output}`);
		assert.match(output, /^# pass [1-9]/m, "the nested run executed its cases");
	});
}

async function send(session, text) {
	await session.prompt(text);
	await session.waitForIdle();
}

/** Every request a session sent after `from`, which must be exactly the one for `text`. */
function assertSentOnce(session, from, text) {
	const sent = session.bodies.slice(from).map((body) => JSON.stringify(body));
	assert.equal(sent.length, 1, `"${text}" sends one request and replays nothing`);
	assert.ok(sent[0].includes(text), `"${text}" reached the provider`);
	assert.ok(sent[0].includes("First turn"), "earlier history is retained");
}

async function assertHistoryIntact(path) {
	const text = await readFile(path, "utf8");
	assert.ok(text.endsWith("\n"), "history has no partial record");
	for (const line of text.trimEnd().split("\n"))
		assert.doesNotThrow(() => JSON.parse(line), "history has a torn record");
}

function defineCases(directory) {
	const failures = new Map();
	// Each reserve stops a different write: flow journal, session history, or neither.
	for (const when of ["before the message", "during the reply", "after a tool call"])
		for (const reserve of [0, 4096, 8192, 12_288, 16_384, 32_768, 65_536])
			for (const route of ["continue", "restart"])
				test(`disk fills ${when}, ${reserve} bytes left, then ${route}`, async (t) => {
					const root = join(directory, `${when}-${reserve}-${route}`.replaceAll(" ", "-"));
					const producerExtensions = await installedProducerExtensions();
					let release;
					const fill = () => {
						release = fillDisk(directory, reserve);
					};
					t.after(() => release?.());
					const f = await assembledSession(t, {
						root,
						persist: true,
						producerExtensions,
						script: (_body, index) => {
							if (index === 1 && when === "during the reply") fill();
							if (index === 1 && when === "after a tool call")
								return assistantToolCalls({ name: "bash", arguments: { command: "echo hi" } });
							if (index === 2 && when === "after a tool call") fill();
							return { text: `Reply ${index} ${"long text ".repeat(400)}` };
						},
					});
					await send(f.session, "First turn");
					const history = f.sessionManager.getSessionFile();
					if (when === "before the message") fill();
					try {
						await send(f.session, `Second turn ${"payload ".repeat(500)}`);
					} catch (error) {
						failures.set(when, (failures.get(when) ?? 0) + 1);
						const messages = [error, ...(error.errors ?? [])].map((item) => item.message).join("\n");
						assert.match(messages, /ENOSPC/);
						assert.match(f.ingress.automatedPause() ?? "", /^local storage failed/);
					}
					// Native idle can precede the final journal write. Finish that pass on the full disk
					// so its failure cannot be mistaken for a failure of the recovery turn.
					await waitForFlow(() => !f.ingress.scheduledRelease && !f.ingress.automaticReleaseRunning);
					for (const error of f.errors) assert.match(storageFailureDetail(error) ?? "", /ENOSPC/);
					await assertHistoryIntact(history);
					release();
					release = undefined;

					if (route === "continue") {
						f.errors.length = 0;
						await f.session.prompt("/flow clear");
						const from = f.bodies.length;
						await send(f.session, "Third turn");
						assertSentOnce(f, from, "Third turn");
						assert.equal(f.ingress.automatedPause(), undefined);
						assert.deepEqual(f.errors, []);
					}
					await f.shutdown("quit");
					await assertHistoryIntact(history);

					const reopened = await assembledSession(t, {
						root,
						sessionManager: SessionManager.open(history),
						producerExtensions,
						script: [{ text: "Reopened" }],
					});
					if (route === "restart") await reopened.session.prompt("/flow clear");
					await send(reopened.session, "Fourth turn");
					assertSentOnce(reopened, 0, "Fourth turn");
					assert.deepEqual(reopened.errors, []);
				});
	for (const reserve of [0, 4096])
		test(`an old-format session survives a full disk during its upgrade, ${reserve} bytes left`, async (t) => {
			const sessions = join(directory, `upgrade-${reserve}`);
			await mkdir(sessions);
			const path = join(sessions, "old.jsonl");
			// Version 1 entries have no ids, so the upgraded file is larger than the original.
			const timestamp = "2025-01-01T00:00:00.000Z";
			const entries = Array.from({ length: 400 }, (_, index) => ({
				type: "message",
				timestamp,
				message: { role: "user", content: `Message ${index}`, timestamp: index },
			}));
			const header = { type: "session", id: "old-session", timestamp, cwd: directory };
			const original = [header, ...entries].map((entry) => `${JSON.stringify(entry)}\n`).join("");
			await writeFile(path, original);
			let release = fillDisk(directory, reserve);
			t.after(() => release?.());
			assert.throws(() => SessionManager.open(path), { code: "ENOSPC" });
			assert.equal(await readFile(path, "utf8"), original, "the transcript is unchanged");
			assert.deepEqual(await readdir(sessions), ["old.jsonl"], "no temporary file remains");
			release();
			release = undefined;
			assert.equal(SessionManager.open(path).getEntries().length, entries.length);
			assert.equal(JSON.parse((await readFile(path, "utf8")).split("\n")[0]).version, 3);
			await assertHistoryIntact(path);
			assert.deepEqual(await readdir(sessions), ["old.jsonl"]);
		});
	test("the sweep made writes fail at every point", () => {
		assert.deepEqual([...failures.keys()].sort(), ["after a tool call", "before the message", "during the reply"]);
	});
}
