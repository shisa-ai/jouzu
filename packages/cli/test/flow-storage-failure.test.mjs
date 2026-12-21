import assert from "node:assert/strict";
import { chmod, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { isStoragePause, storagePause } from "../dist/flow-control/flow-pause.js";
import { flowPauseCode } from "../dist/flow-control/flow-status-extension.js";
import { isStorageFailure, storageFailureDetail } from "../dist/flow-control/storage-failure.js";
import { assembledSession, installedProducerExtensions } from "./fixtures/flow-assembly.mjs";

test("local storage failures are recognized through error codes, messages, and causes", () => {
	const full = Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
	assert.equal(isStorageFailure(full), true);
	assert.equal(storageFailureDetail(full), "ENOSPC: no space left on device, write");
	assert.equal(storageFailureDetail({ cause: new Error("disk quota exceeded") }), "disk quota exceeded");
	assert.equal(storageFailureDetail("write failed: ENOSPC"), "write failed: ENOSPC");
	assert.equal(storageFailureDetail(new Error("403 forbidden")), undefined);
	assert.equal(isStorageFailure(new Error("rate limited")), false);
});

test("a storage pause keeps a bounded detail, a stable code, and actionable text", () => {
	const reason = storagePause(`ENOSPC: no space left on device api_key=super-secret ${"x".repeat(4000)}`);
	assert.ok(isStoragePause(reason));
	assert.equal(flowPauseCode(reason), "storage");
	assert.doesNotMatch(reason, /super-secret/);
	assert.ok(reason.length <= 160, `reason is ${reason.length} characters`);
	assert.equal(flowPauseCode(storagePause("")), "storage");
});

test("a live journal write failure pauses work and recovers after storage is writable again", {
	skip: process.platform === "win32" || process.getuid?.() === 0,
}, async (t) => {
	const f = await assembledSession(t, {
		producerExtensions: await installedProducerExtensions(),
		script: [{ text: "First" }, { text: "Second" }],
	});
	await f.session.prompt("Do the first turn");
	await f.session.waitForIdle();
	f.errors.length = 0;
	const journals = (await readdir(f.root, { recursive: true })).filter((path) => String(path).endsWith(".jsonl"));
	assert.ok(journals.length >= 1, "the flow journal was materialized");
	const journal = join(f.root, String(journals.find((path) => String(path).includes("sessions")) ?? journals[0]));
	await chmod(journal, 0o400);
	try {
		await assert.rejects(f.session.prompt("Second turn"), /EACCES|permission denied/i);
		const pause = f.ingress.automatedPause() ?? "";
		assert.ok(isStoragePause(pause), `expected a storage pause, got ${pause}`);
		assert.match(pause, /EACCES|permission denied/i);
	} finally {
		await chmod(journal, 0o600);
	}
	f.errors.length = 0;
	await f.session.prompt("/flow clear");
	assert.equal(f.ingress.automatedPause(), undefined);
	await f.session.prompt("Third turn after repair");
	await f.session.waitForIdle();
	assert.equal(f.ingress.automatedPause(), undefined);
	assert.deepEqual(f.errors, []);
});
