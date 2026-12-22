import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { PiFlowSessionService } from "../dist/flow-control/pi-session-service.js";
import { FlowLedgerError } from "../dist/flow-control/receipt-ledger.js";
import { BACKGROUND_CONTEXT, setValue, value } from "../dist/flow-control/scalar-storage.js";
import { assembledSession, capturedNotices } from "./fixtures/flow-assembly.mjs";
import { declareIngressWait, fixture, ingressWaitClock, waitForFlow } from "./fixtures/flow-session-ingress.mjs";

test("/flow reset confirm leaves submission inspection usable after reopen", async (t) => {
	const f = await assembledSession(t, { persist: true });
	const notices = capturedNotices(f.session);
	await f.session.prompt("First request");
	await f.session.prompt("/flow reset confirm");
	assert.match(notices.at(-1).text, /Flow reset completed/);
	const { submissions, nativeRequests } = f.ingress.branch().attachment;
	assert.deepEqual(await submissions.snapshot(), []);
	assert.deepEqual(await nativeRequests.snapshot(), []);
	await f.ingress.dispose();
	const next = await assembledSession(t, {
		root: f.root,
		sessionManager: SessionManager.open(f.sessionManager.getSessionFile()),
	});
	assert.deepEqual(await next.ingress.branch().attachment.submissionViews(), []);
});

test("reopen retires only requests from the discarded submission generation", async (t) => {
	const f = await fixture(t, { provider: true, admit: null });
	await f.session.prompt("before reset");
	const { submissions, nativeRequests } = f.ingress.branch().attachment;
	const [old] = await nativeRequests.snapshot();
	// Recreate the saved state of a reset that cleared submissions but kept request receipts.
	const reset = submissions.reset.bind(submissions);
	t.mock.method(submissions, "reset", () => reset());
	await f.ingress.resetFlow();
	await f.session.prompt("after reset");
	const [, current] = await nativeRequests.snapshot();
	assert.ok(current);
	await assert.rejects(f.ingress.branch().attachment.submissionViews(), { code: "identity" });
	await f.ingress.dispose();
	const next = await fixture(t, {
		root: f.root,
		provider: true,
		admit: null,
		manager: SessionManager.open(f.session.sessionManager.getSessionFile()),
	});
	const attachment = next.ingress.branch().attachment;
	assert.deepEqual(await attachment.nativeRequests.snapshot(), [current]);
	assert.equal((await attachment.submissionViews()).length, 1);
	await assert.rejects(attachment.nativeRequests.begin(old), { code: "stale" });
	await next.session.prompt("continue");
	assert.equal(next.sent.length, 1);
});

test("a failed reset commit cannot separate requests from submissions", async (t) => {
	const f = await fixture(t, { provider: true, admit: null });
	await f.session.prompt("before reset");
	const attachment = f.ingress.branch().attachment;
	const views = await attachment.submissionViews();
	const session = attachment.submissions.session;
	const mutate = session.mutate.bind(session);
	const fault = t.mock.method(session, "mutate", (run, context) =>
		mutate((writer, ctx) => {
			const commit = writer.commit.bind(writer);
			writer.commit = (writes, options) => {
				if (writes.some((write) => write.namespace === "jouzu.flow.submissions")) {
					assert.ok(writes.some((write) => write.namespace === "jouzu.flow.native-requests"));
					throw new Error("reset write failed");
				}
				return commit(writes, options);
			};
			return run(writer, ctx);
		}, context),
	);
	await assert.rejects(f.ingress.resetFlow(), /reset write failed/);
	fault.mock.restore();
	assert.deepEqual(await attachment.submissionViews(), views);
	await f.ingress.resetFlow();
	assert.deepEqual(await attachment.submissionViews(), []);
});

test("legacy repair cannot release an unknown provider outcome", async (t) => {
	const f = await fixture(t, { provider: true, admit: null });
	await f.session.prompt("before reset");
	const { submissions, nativeRequests, waits } = f.ingress.branch().attachment;
	const [request] = await nativeRequests.snapshot();
	delete request.outcome;
	await nativeRequests.session.mutate(async (writer, context) => {
		await writer.commit([setValue(value("jouzu.flow.native-request", request.id), request)], context);
	}, BACKGROUND_CONTEXT);
	await waits.reset();
	await submissions.reset();
	await f.ingress.dispose();
	const next = await fixture(t, {
		root: f.root,
		provider: true,
		admit: null,
		manager: SessionManager.open(f.session.sessionManager.getSessionFile()),
	});
	const attachment = next.ingress.branch().attachment;
	assert.equal(attachment.nativeRequests.recoveryBlocked, true);
	assert.deepEqual(await attachment.nativeRequests.snapshot(), [request]);
	assert.equal((await next.ingress.resetFlow()).releasedRequests, 1);
	assert.equal(attachment.nativeRequests.recoveryBlocked, false);
	assert.deepEqual(await attachment.submissionViews(), []);
});

test("storage failure during maintenance still stops the release pass", async (t) => {
	const errors = [];
	const f = await fixture(t, {
		provider: true,
		admit: null,
		autoRelease: { clock: ingressWaitClock(), retireHistory: true, onError: (error) => errors.push(error) },
	});
	await f.session.prompt("start the job");
	await waitForFlow(() => !f.ingress.scheduledRelease && !f.ingress.automaticReleaseRunning);
	const failure = Object.assign(new Error("storage full"), { code: "ENOSPC" });
	const fault = t.mock.method(PiFlowSessionService.prototype, "retireWaitHistory", async () => {
		throw failure;
	});
	const branch = f.ingress.branch();
	const wait = await declareIngressWait(branch);
	await branch.attachment.waits.reconcile(
		"wait",
		wait.observations.map((item) => ({ ...item, state: "satisfied" })),
		20,
	);
	await waitForFlow(() => errors.length && !f.ingress.scheduledRelease && !f.ingress.automaticReleaseRunning);
	assert.ok(errors.every((error) => error === failure));
	assert.equal(f.sent.length, 1);
	assert.equal((await branch.attachment.waits.snapshot())[0].state, "resolved");
	fault.mock.restore();
	f.ingress.requestRelease();
	await waitForFlow(() => f.sent.length === 2);
	await f.session.waitForIdle();
	assert.match(JSON.stringify(f.sent[1]), /resolved/);
});

for (const action of ["none", "clear", "reset"]) {
	test(`completed prompt receipts remain joinable after ${action}`, async (t) => {
		const f = await fixture(t, { provider: true, admit: null });
		await f.session.prompt("first request");
		const attachment = f.ingress.branch().attachment;
		assert.equal((await attachment.submissionViews()).length, 1);
		if (action === "clear") await f.ingress.clearFlow();
		if (action === "reset") await f.ingress.resetFlow();
		assert.equal((await attachment.submissionViews()).length, action === "reset" ? 0 : 1);
	});
}

for (const [action, retireHistory] of [
	["none", true],
	["clear", true],
	["reset", false],
	["reset", true],
	["maintenance fault", true],
]) {
	test(`resolved wait after ${action}, retirement ${retireHistory}`, async (t) => {
		const errors = [];
		const f = await fixture(t, {
			provider: true,
			admit: null,
			autoRelease: { clock: ingressWaitClock(), retireHistory, onError: (error) => errors.push(error) },
		});
		await f.session.prompt("first request");
		if (action === "clear") await f.ingress.clearFlow();
		if (action === "reset") await f.ingress.resetFlow();
		await f.session.prompt("start the job");
		assert.equal(f.sent.length, 2);
		const branch = f.ingress.branch();
		// Isolate the scheduler from reset semantics. Only maintenance fails; stored receipts are intact.
		if (action === "maintenance fault") {
			assert.equal((await branch.attachment.submissionViews()).length, 2);
			t.mock.method(PiFlowSessionService.prototype, "retireWaitHistory", async () => {
				throw new FlowLedgerError("identity", "Injected wait retirement failure");
			});
		}
		// Drain the prompt's pending wake before resolving the new dependency.
		await waitForFlow(() => !f.ingress.scheduledRelease && !f.ingress.automaticReleaseRunning);
		const wait = await declareIngressWait(branch);
		await branch.attachment.waits.reconcile(
			"wait",
			wait.observations.map((item) => ({ ...item, state: "satisfied" })),
			20,
		);
		await waitForFlow(() => f.sent.length === 3);
		await f.session.waitForIdle();
		f.ingress.requestRelease();
		await waitForFlow(() => !f.ingress.scheduledRelease && !f.ingress.automaticReleaseRunning);
		if (action === "maintenance fault") {
			assert.ok(errors.length > 0);
			for (const error of errors) assert.equal(error.message, "Injected wait retirement failure");
		} else assert.deepEqual(errors, []);
		assert.equal(f.sent.length, 3);
		assert.match(JSON.stringify(f.sent[2]), /resolved/);
	});
}
