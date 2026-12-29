import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { automaticWorkId } from "../dist/flow-control/automatic-work.js";
import { multiloopWorkBinding } from "../dist/flow-control/multiloop-producer.js";
import { PiFlowAttachment } from "../dist/flow-control/pi-attachment.js";
import {
	createSubagentWaitExtension,
	fleetBinding,
	SUBAGENT_WAIT_SOURCE,
} from "../dist/flow-control/subagent-waits.js";
import { taskWorkBinding } from "../dist/flow-control/task-producer.js";

const scope = { sessionId: "session", branchId: "branch" };
const lane = { lane: "goal", runTag: "campaign" };
async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), "fleet-waits-"));
	const events = createEventBus();
	const listeners = new Set(),
		errors = [];
	const run = { id: "child", parentSessionId: scope.sessionId, status: "running" };
	const task = { taskId: "1", key: "a".repeat(64), revision: "b".repeat(64), state: "active" };
	const state = { enabled: true, attachment: await PiFlowAttachment.open(root, scope) };
	events.on(SUBAGENT_WAIT_SOURCE, (request) =>
		request.accept({
			get: () => run,
			subscribe(changed) {
				listeners.add(changed);
				return () => listeners.delete(changed);
			},
		}),
	);
	const extension = createSubagentWaitExtension({
		ingress: () => ({
			branch: () => ({ attachment: state.attachment, workContext: { current: () => state.current } }),
			automatedPause: () => state.pause,
		}),
		enabled: () => state.enabled,
		tasks: () => [task],
		onError: (error) => errors.push(error),
	});
	extension.factory({ events, on() {} });
	const attach = () => extension.attach(state.attachment, { getSessionId: () => scope.sessionId });
	attach();
	t.after(async () => {
		await extension.detach();
		await state.attachment.close();
		await rm(root, { recursive: true, force: true });
		assert.deepEqual(errors, []);
	});
	return {
		events,
		state,
		run,
		task,
		extension,
		listeners,
		bridge: fleetBinding(events, scope.sessionId),
		async restart() {
			await extension.detach();
			await state.attachment.close();
			state.attachment = await PiFlowAttachment.open(root, scope);
			attach();
			await state.attachment.waitProducers.restorePending();
		},
	};
}

test("completion before binding and duplicate receipts retain one exact execution", async (t) => {
	const { bridge, run, state, listeners } = await fixture(t);
	const owner = await bridge.capture();
	assert.equal(owner.id, automaticWorkId(scope));
	run.status = "completed";
	await Promise.all([bridge.bind(owner, run.id), bridge.bind(owner, run.id)]);
	await bridge.bind(owner, run.id);
	const { waits } = state.attachment;
	const other = await waits.registerWork("other", "host-user", Date.now());
	state.current = other;
	await assert.rejects(bridge.bind(await bridge.capture(), run.id));
	const { executions } = await waits.authoritySnapshot();
	assert.equal(executions.length, 1);
	assert.equal(executions[0].workId, owner.id);
	assert.equal(executions[0].predicates[0].state, "satisfied");
	assert.equal(listeners.size, 1);
});

test("task and goal targets require exact live bindings, never an automatic fallback", async (t) => {
	const { bridge, state, task } = await fixture(t);
	const { waits } = state.attachment;
	const origin = await bridge.capture();
	const target = { task: task.taskId };
	await assert.rejects(bridge.capture(target));
	await assert.rejects(bridge.capture({ task: "missing" }));
	const work = await waits.deriveWorkBinding(taskWorkBinding(task.key), task.revision, origin, Date.now(), [
		"subagent",
	]);
	const loop = await waits.activateWorkBinding(multiloopWorkBinding(lane), Date.now(), ["subagent"]);
	const owner = await bridge.capture(target);
	assert.equal(owner.id, work.id);
	assert.equal((await bridge.capture(lane)).id, loop.id);
	await assert.rejects(bridge.capture({ ...lane, runTag: "other" }));
	state.current = { id: work.id, revision: work.revision };
	assert.deepEqual(await bridge.capture(), owner);
	task.state = "blocked";
	await assert.rejects(bridge.capture(target));
	assert.notEqual(bridge.check(owner), "active");
	task.state = "active";
	task.revision = "c".repeat(64);
	await waits.synchronizeWorkBinding(work.binding, task.revision, "active", Date.now());
	assert.equal(bridge.check(owner), "cancelled");
	await assert.rejects(bridge.capture());
	await assert.rejects(bridge.bind(owner, "child"));
});

test("session resume preserves the revision; campaign resume requires fresh capture", async (t) => {
	const { bridge, state } = await fixture(t);
	const { waits } = state.attachment;
	const work = await waits.activateWorkBinding(multiloopWorkBinding(lane), Date.now(), ["subagent"]);
	const owner = await bridge.capture(lane);
	state.pause = "interrupted";
	assert.equal(bridge.check(owner), "paused");
	await assert.rejects(bridge.capture(lane));
	state.pause = undefined;
	assert.equal(bridge.check(owner), "active");
	const change = (w, status) => waits.changeWork(w.id, work.owner, w.revision, status, status, Date.now());
	const paused = await change(work, "paused");
	assert.equal(bridge.check(owner), "paused");
	await assert.rejects(bridge.bind(owner, "child"));
	await assert.rejects(bridge.capture(lane));
	const resumed = await change(paused, "active");
	assert.equal(bridge.check(owner), "cancelled");
	const fresh = await bridge.capture(lane);
	await change(resumed, "stopped");
	assert.equal(bridge.check(fresh), "cancelled");
	await assert.rejects(bridge.capture(lane));
});

test("wrong branch, session, disabled and detached flow fail closed", async (t) => {
	const { bridge, state, extension, events } = await fixture(t);
	const owner = await bridge.capture();
	const stale = { ...owner, branchId: "elsewhere" };
	assert.equal(bridge.check(stale), "cancelled");
	await assert.rejects(bridge.bind(stale, "child"));
	await assert.rejects(fleetBinding(events, "foreign").capture());
	state.enabled = false;
	assert.equal(bridge.check(owner), "cancelled");
	await assert.rejects(bridge.capture());
	await assert.rejects(bridge.bind(owner, "child"));
	state.enabled = true;
	await extension.detach();
	assert.equal(bridge.check(owner), "cancelled");
	await assert.rejects(bridge.capture());
	await assert.rejects(bridge.bind(owner, "child"));
});

test("restart rebinds persisted work without duplicating restored subscriptions", async (t) => {
	const { bridge, run, state, listeners, restart } = await fixture(t);
	const owner = structuredClone(await bridge.capture());
	await restart();
	await bridge.bind(owner, run.id);
	await restart();
	await bridge.bind(owner, run.id);
	assert.equal(listeners.size, 1);
	run.status = "completed";
	// A retry must reconcile even if the source notification was lost.
	await bridge.bind(owner, run.id);
	const { executions } = await state.attachment.waits.authoritySnapshot();
	assert.equal(executions.length, 1);
	assert.equal(executions[0].predicates[0].state, "satisfied");
});
