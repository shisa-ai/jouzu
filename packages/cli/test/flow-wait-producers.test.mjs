import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PiFlowAttachment } from "../dist/flow-control/pi-attachment.js";
import { WaitChanges } from "../dist/flow-control/wait-changes.js";
import { FlowWaitProducerRegistry } from "../dist/flow-control/wait-producers.js";

test("queued wait changes honor unsubscribe and isolate listener errors", async () => {
	const changes = new WaitChanges();
	const seen = [];
	const remove = changes.subscribe(() => seen.push("removed"), assert.fail);
	const error = new Error("listener failed");
	changes.subscribe(
		() => {
			throw error;
		},
		(cause) => seen.push(cause),
	);
	changes.subscribe(() => seen.push("changed"), assert.fail);
	changes.notify();
	remove();
	assert.deepEqual(seen, []);
	await Promise.resolve();
	assert.deepEqual(seen, [error, "changed"]);
	changes.notify();
	changes.clear();
	await Promise.resolve();
	assert.deepEqual(seen, [error, "changed"]);
});

const scope = { sessionId: "session", branchId: "branch" };
const identity = { workId: "work", handle: "bg-1", execution: "exec-1" };
const evidence = (revision = 1, state = "pending") => ({
	...identity,
	scope,
	revision,
	predicates: [{ until: "exit", state }],
});
const deferred = () => {
	let resolve;
	const promise = new Promise((done) => {
		resolve = done;
	});
	return { promise, resolve };
};
const waitRequest = () => ({
	scope,
	workId: "work",
	token: "wait",
	reason: "process exit",
	mode: "all",
	on: [{ producer: "bg", handle: "bg-1", execution: "exec-1", until: "exit" }],
	expiresAt: Date.now() + 100000,
});
async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), "jouzu-wait-producers-"));
	let attachment = await PiFlowAttachment.open(root, scope);
	await attachment.waits.registerWork("work", "lane", 0);
	await attachment.waits.shareWork("work", "lane", 1, "bg", 0);
	const errors = [];
	t.after(async () => {
		await attachment.close();
		await rm(root, { recursive: true, force: true });
	});
	return {
		root,
		errors,
		get attachment() {
			return attachment;
		},
		async reopen() {
			await attachment.close();
			attachment = await PiFlowAttachment.open(root, scope);
			return attachment;
		},
	};
}
function source(snapshot = async () => evidence()) {
	const listeners = new Set();
	let captured;
	return {
		version: 1,
		namespace: "bg",
		snapshot,
		subscribe(_identity, changed) {
			captured = changed;
			listeners.add(changed);
			return () => listeners.delete(changed);
		},
		emit(value) {
			for (const listener of listeners) listener(value);
		},
		late(value) {
			captured(value);
		},
		get listeners() {
			return listeners.size;
		},
	};
}

test("an unavailable source holds recovery without preventing other subscriptions from restoring", async (t) => {
	const f = await fixture(t);
	const registration = f.attachment.waitProducers.register(
		source(async (id) => ({ ...evidence(), ...id })),
		(error) => f.errors.push(error),
	);
	await registration.bind(identity, 2);
	await registration.bind({ ...identity, handle: "bg-2", execution: "exec-2" }, 2);
	await f.attachment.waits.declareOwned("lane", 2, waitRequest(), Date.now(), 100000);
	await f.reopen();
	const unavailable = new Error("Producer record is unreadable");
	f.attachment.waitProducers.register(
		source(async (id) => {
			if (id.execution === identity.execution) throw unavailable;
			return { ...evidence(), ...id };
		}),
		(error) => f.errors.push(error),
	);
	assert.deepEqual(await f.attachment.waitProducers.restorePending(), { restored: 1, missing: ["bg"] });
	assert.equal((await f.attachment.waits.snapshot())[0].state, "waiting");
	assert.equal(f.errors.length, 1);
	assert.equal(f.errors[0].cause, unavailable);
	assert.match(f.errors[0].message, /bg.*exec-1/);
});

test("receipt-only sources refuse first-time wait binding but accept producer registration", async (t) => {
	const f = await fixture(t);
	const producer = source();
	producer.requiresRegisteredExecution = true;
	const registration = f.attachment.waitProducers.register(producer, assert.ifError);
	await assert.rejects(f.attachment.waitProducers.bindForWait("bg", identity, 2), /registered launch receipt/);
	assert.equal(producer.listeners, 0);
	assert.deepEqual((await f.attachment.waits.authoritySnapshot()).executions, []);
	await registration.bind(identity, 2);
	await f.attachment.waitProducers.bindForWait("bg", identity, 2);
	assert.equal(producer.listeners, 1);
});

for (const timing of ["before", "during", "after"]) {
	test(`subscribed completion ${timing} snapshot is retained and resolves an owned wait`, async (t) => {
		const f = await fixture(t),
			entered = deferred(),
			proceed = deferred();
		const producer = source(async () => {
			entered.resolve();
			await proceed.promise;
			return timing === "before" ? evidence(2, "satisfied") : evidence();
		});
		const registration = f.attachment.waitProducers.register(producer, (error) => f.errors.push(error));
		const starting = registration.bind(identity, 2);
		assert.equal(f.attachment.waitProducers.updating, true);
		await entered.promise;
		assert.equal(producer.listeners, 1);
		if (timing === "during") producer.emit(evidence(2, "satisfied"));
		proceed.resolve();
		const binding = await starting;
		assert.equal(f.attachment.waitProducers.updating, false);
		await f.attachment.waits.declareOwned("lane", 2, waitRequest(), Date.now(), 100000);
		if (timing === "after") {
			producer.emit(evidence(2, "satisfied"));
			await binding.flush();
		}
		assert.equal((await f.attachment.waits.snapshot())[0].state, "resolved");
		await f.reopen();
		assert.equal(producer.listeners, 0);
		assert.equal((await f.attachment.waits.snapshot())[0].state, "resolved");
		assert.deepEqual(f.errors, []);
	});
}

test("new attachment snapshots advance retained executions and replay does not refresh evidence time", async (t) => {
	const f = await fixture(t),
		producer = source();
	await f.attachment.waitProducers.register(producer, assert.ifError).bind(identity, 2);
	await f.attachment.waits.declareOwned("lane", 2, waitRequest(), Date.now(), 100000);
	await f.reopen();
	const next = source(async () => evidence(2, "satisfied"));
	const binding = await f.attachment.waitProducers.register(next, assert.ifError).bind(identity, 2);
	assert.equal((await f.attachment.waits.snapshot())[0].state, "resolved");
	const before = (await f.attachment.waits.authoritySnapshot()).executions;
	next.emit(evidence(2, "satisfied"));
	await binding.flush();
	assert.deepEqual((await f.attachment.waits.authoritySnapshot()).executions, before);
});

test("namespace and execution subscription ownership cannot be duplicated or transferred", async (t) => {
	const f = await fixture(t),
		producer = source();
	const registration = f.attachment.waitProducers.register(producer, assert.ifError);
	assert.throws(() => f.attachment.waitProducers.register(source(), assert.ifError), { code: "identity" });
	producer.namespace = "foreign";
	const binding = await registration.bind(identity, 2);
	assert.equal((await f.attachment.waits.authoritySnapshot()).executions[0].producer, "bg");
	await assert.rejects(registration.bind({ ...identity, handle: "changed" }, 2), { code: "identity" });
	await binding.close();
	await registration.bind(identity, 2);
	await registration.close();
	await assert.rejects(registration.bind(identity, 2), { code: "stale" });
	await f.attachment.waitProducers.register(source(), assert.ifError).bind(identity, 2);
});

test("foreign and malformed initial observations fail without registering an execution", async (t) => {
	const f = await fixture(t);
	for (const change of [
		{ scope: { ...scope, branchId: "foreign" } },
		{ workId: "other" },
		{ handle: "bg-2" },
		{ execution: "reused" },
		{ revision: 0 },
		{ predicates: [] },
	]) {
		const producer = source(async () => ({ ...evidence(), ...change }));
		const registration = f.attachment.waitProducers.register(producer, assert.ifError);
		await assert.rejects(registration.bind(identity, 2), { code: "identity" });
		assert.equal(producer.listeners, 0);
		assert.deepEqual((await f.attachment.waits.authoritySnapshot()).executions, []);
		await registration.close();
	}
});

test("bad subscribed evidence reports one failure and cannot refresh or reopen retained state", async (t) => {
	const f = await fixture(t),
		producer = source(async () => evidence(2, "satisfied"));
	const binding = await f.attachment.waitProducers
		.register(producer, (error) => f.errors.push(error))
		.bind(identity, 2);
	const before = (await f.attachment.waits.authoritySnapshot()).executions;
	producer.emit(evidence(3, "pending"));
	await assert.rejects(binding.flush(), { code: "transition" });
	assert.equal(f.errors.length, 1);
	assert.equal(producer.listeners, 0);
	producer.late(evidence(4, "satisfied"));
	assert.deepEqual((await f.attachment.waits.authoritySnapshot()).executions, before);
});

test("snapshot timeout and attachment close abort inspection and suppress late callbacks", async (t) => {
	const f = await fixture(t),
		entered = deferred();
	let expire;
	const registry = new FlowWaitProducerRegistry(f.attachment.waits, scope, {
		now: Date.now,
		after: (_ms, callback) => {
			expire = callback;
			return () => {};
		},
	});
	const producer = source(async (_identity, signal) => {
		entered.resolve(signal);
		return new Promise(() => {});
	});
	const registration = registry.register(producer, assert.ifError);
	const starting = registration.bind(identity, 2);
	const signal = await entered.promise;
	expire();
	await assert.rejects(starting, /timed out/);
	assert.equal(signal.aborted, true);
	assert.equal(producer.listeners, 0);
	await registry.close();
	const secondEntered = deferred();
	const second = source(async (_identity, signal) => {
		secondEntered.resolve(signal);
		return new Promise(() => {});
	});
	const secondStart = f.attachment.waitProducers.register(second, assert.ifError).bind(identity, 2);
	const rejected = assert.rejects(secondStart, { code: "stale" });
	const secondSignal = await secondEntered.promise;
	await f.attachment.close();
	await rejected;
	assert.equal(secondSignal.aborted, true);
	assert.equal(second.listeners, 0);
	second.late(evidence(2, "satisfied"));
	await f.reopen();
	assert.deepEqual((await f.attachment.waits.authoritySnapshot()).executions, []);
});

for (const advancing of [false, true])
	test(`a blocked observer coalesces ${advancing ? "advancing" : "same-revision"} bursts and delivers terminal evidence`, async (t) => {
		const report = (revision, state = "pending") => evidence(advancing ? revision : state === "pending" ? 1 : 2, state);
		const f = await fixture(t),
			producer = source();
		const binding = await f.attachment.waitProducers
			.register(producer, (error) => f.errors.push(error))
			.bind(identity, 2);
		await f.attachment.waits.declareOwned("lane", 2, waitRequest(), Date.now(), 100000);
		const entered = deferred(),
			proceed = deferred();
		const observe = f.attachment.waits.observeExecution.bind(f.attachment.waits);
		let writes = 0;
		f.attachment.waits.observeExecution = async (...args) => {
			if (++writes === 1) {
				entered.resolve();
				await proceed.promise;
			}
			return observe(...args);
		};
		const health = (revision, state = "healthy") => ({ policy: "alive", revision, observedAt: revision, state });
		producer.emit({ ...report(2), health: health(2) });
		await entered.promise;
		for (let revision = 3; revision <= 10002; revision++)
			producer.emit({ ...report(revision), health: health(revision) });
		producer.emit({ ...report(10003), health: health(10003, "unhealthy") });
		producer.emit({ ...report(10004), health: health(10004) });
		producer.emit(report(10005, "satisfied"));
		proceed.resolve();
		await binding.flush();
		assert.deepEqual(f.errors, []);
		assert.equal(producer.listeners, 1);
		assert.equal((await f.attachment.waits.snapshot())[0].state, "resolved");
		assert.equal((await f.attachment.waits.authoritySnapshot()).executions[0].healthEvidence.revision, 10004);
		assert.equal(writes, 5, "progress is merged but health and terminal transitions are retained");
	});

test("replayed observations do not write again after the queue drains", async (t) => {
	const f = await fixture(t),
		producer = source();
	const binding = await f.attachment.waitProducers
		.register(producer, (error) => f.errors.push(error))
		.bind(identity, 2);
	const observe = f.attachment.waits.observeExecution.bind(f.attachment.waits);
	let writes = 0;
	f.attachment.waits.observeExecution = async (...args) => {
		writes++;
		return observe(...args);
	};
	for (let index = 0; index < 100; index++) {
		producer.emit(evidence());
		await binding.flush();
	}
	assert.equal(writes, 0);
	producer.emit(evidence(2, "satisfied"));
	await binding.flush();
	assert.equal(writes, 1);
	assert.deepEqual(f.errors, []);
});

test("a burst of 256 distinct health transitions fits the observation queue", async (t) => {
	const f = await fixture(t),
		producer = source();
	const binding = await f.attachment.waitProducers
		.register(producer, (error) => f.errors.push(error))
		.bind(identity, 2);
	const observeHealth = f.attachment.waits.observeExecutionHealth.bind(f.attachment.waits);
	const states = [];
	f.attachment.waits.observeExecutionHealth = async (handle, health, now) => {
		states.push(health.state);
		return observeHealth(handle, health, now);
	};
	for (let index = 0; index < 256; index++)
		producer.emit({
			...evidence(),
			health: { policy: "alive", revision: index, observedAt: index, state: index % 2 ? "healthy" : "unhealthy" },
		});
	producer.emit(evidence(2, "satisfied"));
	await binding.flush();
	assert.deepEqual(f.errors, []);
	assert.equal(states.length, 256);
	assert.deepEqual(states.slice(0, 4), ["unhealthy", "healthy", "unhealthy", "healthy"]);
	assert.equal((await f.attachment.waits.authoritySnapshot()).executions[0].predicates[0].state, "satisfied");
});

test("identical observations during snapshot initialization do not exhaust the buffer", async (t) => {
	const f = await fixture(t),
		entered = deferred(),
		proceed = deferred();
	const producer = source(async () => {
		entered.resolve();
		await proceed.promise;
		return evidence();
	});
	const starting = f.attachment.waitProducers.register(producer, (error) => f.errors.push(error)).bind(identity, 2);
	await entered.promise;
	for (let index = 0; index < 10000; index++) producer.emit(evidence());
	producer.emit(evidence(2, "satisfied"));
	proceed.resolve();
	const binding = await starting;
	await binding.flush();
	assert.deepEqual(f.errors, []);
	assert.equal((await f.attachment.waits.authoritySnapshot()).executions[0].predicates[0].state, "satisfied");
});

for (const [name, invalid, code] of [
	["conflicting revision", { ...evidence(3, "satisfied") }, "identity"],
	["stale revision", evidence(1), "stale"],
	[
		"malformed health",
		{ ...evidence(3), health: { policy: "alive", revision: -1, observedAt: 1, state: "healthy" } },
		"schema",
	],
]) {
	test(`coalescing cannot hide ${name}`, async (t) => {
		const f = await fixture(t),
			producer = source();
		const binding = await f.attachment.waitProducers
			.register(producer, (error) => f.errors.push(error))
			.bind(identity, 2);
		producer.emit(evidence(2));
		producer.emit(evidence(3));
		producer.emit(invalid);
		producer.emit(evidence(4));
		await assert.rejects(binding.flush(), { code });
		assert.equal(f.errors.length, 1);
		assert.equal(producer.listeners, 0);
	});
}

test("initial notification floods fail at the bounded buffer and leave no persisted execution", async (t) => {
	const f = await fixture(t),
		producer = source();
	producer.subscribe = (_identity, changed) => {
		for (let index = 0; index < 1025; index++) changed(evidence(index + 1));
		return () => {};
	};
	await assert.rejects(
		f.attachment.waitProducers.register(producer, (error) => f.errors.push(error)).bind(identity, 2),
		{ code: "capacity" },
	);
	assert.equal(f.errors.length, 1);
	assert.deepEqual((await f.attachment.waits.authoritySnapshot()).executions, []);
});

test("buffered stale pending events are compatible but contradictory terminal evidence rejects the snapshot", async (t) => {
	const f = await fixture(t);
	for (const status of ["pending", "failed"]) {
		const producer = source(async () => evidence(3, "satisfied"));
		producer.subscribe = (_identity, changed) => {
			changed(evidence(2, status));
			return () => {};
		};
		const registration = f.attachment.waitProducers.register(producer, assert.ifError);
		if (status === "pending") {
			await registration.bind(identity, 2);
			assert.equal((await f.attachment.waits.authoritySnapshot()).executions[0].revision, 3);
		} else {
			const before = await f.attachment.waits.authoritySnapshot();
			await assert.rejects(registration.bind(identity, 2), { code: "transition" });
			assert.deepEqual(await f.attachment.waits.authoritySnapshot(), before);
		}
		await registration.close();
	}
});

test("stopping work during snapshot still records its already started execution", async (t) => {
	const f = await fixture(t),
		entered = deferred(),
		proceed = deferred();
	const producer = source(async () => {
		entered.resolve();
		await proceed.promise;
		return evidence();
	});
	const starting = f.attachment.waitProducers.register(producer, assert.ifError).bind(identity, 2);
	await entered.promise;
	await f.attachment.waits.changeWork("work", "lane", 2, "stopped", "user stop", Date.now());
	proceed.resolve();
	await starting;
	assert.equal(producer.listeners, 1);
	const authority = await f.attachment.waits.authoritySnapshot();
	assert.equal(authority.executions.length, 1);
	assert.equal(authority.work.find((work) => work.id === "work").lifecycle.state, "stopped");
});

test("active notification floods report a bounded queue failure without unhandled rejections", async (t) => {
	const f = await fixture(t),
		producer = source();
	const binding = await f.attachment.waitProducers
		.register(producer, (error) => f.errors.push(error))
		.bind(identity, 2);
	for (let index = 0; index < 1025; index++)
		producer.emit({
			...evidence(index + 2),
			health: { policy: "alive", revision: index, observedAt: index, state: index % 2 ? "healthy" : "unhealthy" },
		});
	await assert.rejects(binding.flush(), { code: "capacity" });
	assert.equal(f.errors.length, 1);
	assert.equal(producer.listeners, 0);
	assert.equal((await f.attachment.waits.authoritySnapshot()).executions[0].revision, 1);
});

test("restoration reconciles pending execution at the latest work revision without replaying terminal subscriptions", async (t) => {
	const f = await fixture(t);
	await f.attachment.waitProducers.register(source(), assert.ifError).bind(identity, 2);
	await f.attachment.waits.declareOwned("lane", 2, waitRequest(), Date.now(), 100000);
	await f.attachment.waits.changeWork("work", "lane", 2, "paused", "pause", Date.now());
	await f.reopen();
	const producer = source(async () => evidence(2, "satisfied"));
	f.attachment.waitProducers.register(producer, assert.ifError);
	assert.deepEqual(await f.attachment.waitProducers.restorePending(), { restored: 1, missing: [] });
	assert.equal((await f.attachment.waits.snapshot())[0].state, "resolved");
	assert.deepEqual(await f.attachment.waitProducers.restorePending(), { restored: 0, missing: [] });
	assert.equal(producer.listeners, 1);
	await f.reopen();
	assert.deepEqual(await f.attachment.waitProducers.restorePending(), { restored: 0, missing: [] });
	assert.equal(producer.listeners, 0);
});

test("restoration reports missing namespaces and holds readiness through snapshot reconciliation", async (t) => {
	const f = await fixture(t);
	await f.attachment.waitProducers.register(source(), assert.ifError).bind(identity, 2);
	await f.reopen();
	const registry = f.attachment.waitProducers;
	assert.deepEqual(await registry.restorePending(), { restored: 0, missing: ["bg"] });
	const entered = deferred(),
		proceed = deferred();
	registry.register(
		source(async () => {
			entered.resolve();
			await proceed.promise;
			return evidence();
		}),
		assert.ifError,
	);
	const restoring = registry.restorePending();
	assert.equal(registry.updating, true);
	await entered.promise;
	await assert.rejects(registry.restorePending(), { code: "busy" });
	proceed.resolve();
	assert.deepEqual(await restoring, { restored: 1, missing: [] });
	assert.equal(registry.updating, false);
	assert.deepEqual(await registry.restorePending(), { restored: 0, missing: [] });
});

test("restoration cannot count a failed live subscription as reconciled", async (t) => {
	const f = await fixture(t),
		producer = source();
	const binding = await f.attachment.waitProducers
		.register(producer, (error) => f.errors.push(error))
		.bind(identity, 2);
	producer.emit({ ...evidence(2, "satisfied"), workId: "foreign" });
	await assert.rejects(binding.flush(), { code: "identity" });
	await assert.rejects(f.attachment.waitProducers.restorePending(), { code: "identity" });
	assert.equal(f.attachment.waitProducers.updating, false);
	assert.equal(f.errors.length, 1);
});

for (const fails of [false, true])
	test(`reusing a starting execution awaits ${fails ? "failed" : "committed"} snapshot evidence`, async (t) => {
		const f = await fixture(t),
			entered = deferred(),
			proceed = deferred();
		const producer = source(async () => {
			entered.resolve();
			await proceed.promise;
			if (fails) throw new Error("snapshot failed");
			return evidence(2, "satisfied");
		});
		const registration = f.attachment.waitProducers.register(producer, (error) => f.errors.push(error));
		const starting = registration.bind(identity, 2);
		await entered.promise;
		let flushed = false;
		const flushing = registration.flushExecution(identity.execution).then((value) => {
			flushed = true;
			return value;
		});
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(flushed, false);
		if (fails) {
			const rejected = Promise.all([
				assert.rejects(starting, /snapshot failed/),
				assert.rejects(flushing, /snapshot failed/),
			]);
			proceed.resolve();
			await rejected;
			assert.deepEqual((await f.attachment.waits.authoritySnapshot()).executions, []);
		} else {
			proceed.resolve();
			await starting;
			assert.equal(await flushing, true);
			assert.equal((await f.attachment.waits.authoritySnapshot()).executions[0].predicates[0].state, "satisfied");
		}
	});

test("idle subscription cleanup retains terminal evidence and ignores late callbacks", async (t) => {
	const f = await fixture(t);
	const producer = source();
	const registry = f.attachment.waitProducers;
	const registration = registry.register(producer, (error) => f.errors.push(error));
	const binding = await registration.bind(identity, 2);
	await f.attachment.waits.declareOwned("lane", 2, waitRequest(), Date.now(), 100000);
	assert.equal(await registry.closeTerminalSubscriptions(), 0);
	assert.equal(producer.listeners, 1);
	producer.emit(evidence(2, "satisfied"));
	await binding.flush();
	const before = await f.attachment.waits.authoritySnapshot();
	assert.equal(await registry.closeTerminalSubscriptions(), 1);
	assert.equal(producer.listeners, 0);
	producer.late(evidence(3, "failed"));
	await binding.flush();
	assert.deepEqual(await f.attachment.waits.authoritySnapshot(), before);
	assert.equal((await f.attachment.waits.snapshot())[0].state, "resolved");
	assert.equal(await registry.closeTerminalSubscriptions(), 0);
	await registry.bindForWait("bg", identity, 2);
	assert.equal(producer.listeners, 0);
	assert.deepEqual(f.errors, []);
});

test("subscription cleanup preserves partially terminal executions", async (t) => {
	const f = await fixture(t);
	const producer = source(async () => ({
		...evidence(),
		predicates: [
			{ until: "exit", state: "satisfied" },
			{ until: "output", state: "pending" },
		],
	}));
	const registry = f.attachment.waitProducers;
	await registry.register(producer, (error) => f.errors.push(error)).bind(identity, 2);
	assert.equal(await registry.closeTerminalSubscriptions(), 0);
	assert.equal(producer.listeners, 1);
	assert.deepEqual(f.errors, []);
});

test("execution retirement rechecks producer eligibility and registration ownership", async (t) => {
	const f = await fixture(t),
		producer = source(async () => evidence(2, "satisfied"));
	let eligible = false;
	producer.canRetireExecution = (identity) => eligible && identity.execution === "exec-1";
	const registry = f.attachment.waitProducers;
	const registration = registry.register(producer, (error) => f.errors.push(error));
	await registration.bind(identity, 2);
	const records = (await f.attachment.waits.authoritySnapshot()).executions;
	assert.equal(registry.retirementCandidates(records).executions.length, 0);
	eligible = true;
	const selection = registry.retirementCandidates(records);
	assert.deepEqual(selection.executions, records);
	selection.assertCurrent();
	eligible = false;
	assert.throws(selection.assertCurrent, { code: "stale" });
	eligible = true;
	await registration.close();
	registry.register(producer, (error) => f.errors.push(error));
	assert.throws(selection.assertCurrent, { code: "stale" });
	assert.deepEqual((await f.attachment.waits.authoritySnapshot()).executions, records);
});

for (const state of ["unhealthy", "health-unknown"]) {
	test(`reattachment repairs retained ${state} execution without changing its decided wait`, async (t) => {
		const f = await fixture(t);
		await f.attachment.waits.registerExecution(
			{ producer: "bg", ...identity, revision: 1, predicates: [{ until: "exit", state: "pending" }] },
			2,
			0,
		);
		const request = waitRequest();
		request.on[0].health = "pid";
		await f.attachment.waits.declareOwned("lane", 2, request, 0, Date.now() + 100000);
		// Reproduce the persisted format written by the former monitor.
		await f.attachment.waits.observeExecution(request.on[0], 2, [{ until: "exit", state }], 1);
		const [decided] = await f.attachment.waits.snapshot();
		await f.reopen();
		const producer = source();
		f.attachment.waitProducers.register(producer, (error) => f.errors.push(error));
		await f.attachment.waitProducers.restorePending();
		assert.equal(producer.listeners, 1);
		assert.deepEqual((await f.attachment.waits.authoritySnapshot()).executions[0].predicates, [
			{ until: "exit", state: "pending" },
		]);
		assert.deepEqual((await f.attachment.waits.snapshot())[0], decided);
		await f.attachment.waits.declareOwned("lane", 2, { ...waitRequest(), token: "retry" }, Date.now(), 100000);
		producer.emit(evidence(2, "satisfied"));
		await f.attachment.waitProducers.probeExecution("bg", identity.execution);
		assert.equal((await f.attachment.waits.snapshot())[1].state, "resolved");
		assert.deepEqual((await f.attachment.waits.snapshot())[0], decided);
		await f.reopen();
		assert.equal((await f.attachment.waits.snapshot())[1].state, "resolved");
		assert.deepEqual(f.errors, []);
	});
}

test("a late snapshot cannot overwrite a completion delivered during the probe", async (t) => {
	const f = await fixture(t),
		entered = deferred(),
		answer = deferred();
	let calls = 0;
	const producer = source(async () => {
		if (++calls === 1) return evidence();
		entered.resolve();
		return answer.promise;
	});
	const binding = await f.attachment.waitProducers
		.register(producer, (error) => f.errors.push(error))
		.bind(identity, 2);
	const probe = f.attachment.waitProducers.probeExecution("bg", identity.execution);
	await entered.promise;
	producer.emit(evidence(2, "satisfied"));
	await binding.flush();
	answer.resolve(evidence());
	await probe;
	assert.equal((await f.attachment.waits.authoritySnapshot()).executions[0].predicates[0].state, "satisfied");
	assert.deepEqual(f.errors, []);
});

test("an abandoned snapshot cannot publish late evidence or close the subscription", async (t) => {
	const f = await fixture(t),
		entered = deferred(),
		answer = deferred();
	let calls = 0;
	const producer = source(async () => {
		if (++calls === 1) return evidence();
		entered.resolve();
		return answer.promise;
	});
	const binding = await f.attachment.waitProducers
		.register(producer, (error) => f.errors.push(error))
		.bind(identity, 2);
	const abort = new AbortController();
	const probe = f.attachment.waitProducers.probeExecution("bg", identity.execution, abort.signal);
	const rejected = assert.rejects(probe, { name: "AbortError" });
	await entered.promise;
	abort.abort();
	answer.resolve(evidence(2, "failed"));
	await rejected;
	assert.equal(producer.listeners, 1);
	producer.emit(evidence(2, "satisfied"));
	await binding.flush();
	assert.equal((await f.attachment.waits.authoritySnapshot()).executions[0].predicates[0].state, "satisfied");
	assert.deepEqual(f.errors, []);
});

test("repair preserves producer terminal predicates and refuses ownership changes", async (t) => {
	const f = await fixture(t);
	const store = f.attachment.waits;
	const predicates = [
		{ until: "exit", state: "health-unknown" },
		{ until: "output", state: "satisfied" },
	];
	await store.registerExecution({ producer: "bg", ...identity, revision: 2, predicates }, 2, 0);
	const before = await store.authoritySnapshot();
	await assert.rejects(
		store.synchronizeExecution(
			{
				producer: "bg",
				...identity,
				revision: 1,
				predicates: [
					{ until: "exit", state: "pending" },
					{ until: "output", state: "pending" },
				],
			},
			2,
			1,
		),
		/terminal evidence/,
	);
	await assert.rejects(
		store.synchronizeExecution({ producer: "bg", ...identity, handle: "other", revision: 1, predicates }, 2, 1),
		/ownership/,
	);
	assert.deepEqual(await store.authoritySnapshot(), before);
	await store.synchronizeExecution(
		{
			producer: "bg",
			...identity,
			revision: 1,
			predicates: [
				{ until: "exit", state: "pending" },
				{ until: "output", state: "satisfied" },
			],
		},
		2,
		1,
	);
	assert.equal((await store.authoritySnapshot()).executions[0].predicates[1].state, "satisfied");
});

test("wait-local health survives reopening while completion stays subscribable", async (t) => {
	const f = await fixture(t);
	const store = f.attachment.waits;
	await store.registerExecution(
		{ producer: "bg", ...identity, revision: 1, predicates: [{ until: "exit", state: "pending" }] },
		2,
		0,
	);
	const request = waitRequest();
	request.on[0].health = "pid";
	await store.declareOwned("lane", 2, request, 0, Date.now() + 100000);
	const [execution] = (await store.authoritySnapshot()).executions;
	assert.equal(await store.observeWaitHealth(request.token, request.on[0], execution, "health-unknown", 1), true);
	const original = await store.snapshot();
	await f.reopen();
	assert.deepEqual(await f.attachment.waits.snapshot(), original);
	const producer = source();
	f.attachment.waitProducers.register(producer, (error) => f.errors.push(error));
	await f.attachment.waitProducers.restorePending();
	assert.equal(producer.listeners, 1);
	await f.attachment.waits.declareOwned("lane", 2, { ...waitRequest(), token: "retry" }, Date.now(), 100000);
	producer.emit(evidence(2, "satisfied"));
	await f.attachment.waitProducers.probeExecution("bg", identity.execution);
	assert.equal((await f.attachment.waits.snapshot())[1].state, "resolved");
	assert.deepEqual((await f.attachment.waits.snapshot())[0], original[0]);
	assert.deepEqual(f.errors, []);
});
