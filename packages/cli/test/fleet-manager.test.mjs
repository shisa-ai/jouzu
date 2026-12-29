import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { processWorker, SubagentManager } from "../dist/subagents/manager.js";
import { defaultAgentConfig, digest } from "../dist/subagents/roles.js";

function capture(children) {
	return (launch, emit, exit) => {
		const child = {
			launch,
			emit,
			exit,
			send() {},
			async stop() {
				exit(false);
			},
		};
		children.push(child);
		return child;
	};
}

function fixture(t) {
	const cwd = realpathSync(mkdtempSync(join(tmpdir(), "jouzu-fleet-manager-")));
	const paths = { stateDir: join(cwd, "state") };
	const ordinary = [];
	const inbox = [];
	const managers = [];
	const open = () => {
		const manager = new SubagentManager(paths, "parent", 1, capture(ordinary), (run) => inbox.push(run.id));
		managers.push(manager);
		return manager;
	};
	t.after(async () => {
		for (const manager of managers) await manager.dispose();
		rmSync(cwd, { recursive: true, force: true });
	});
	const launch = {
		cwd,
		role: defaultAgentConfig().roles[2],
		model: { provider: "test", id: "resolved" },
		thinkingLevel: "low",
		auth: { apiKey: "private-key" },
		task: "sealed-input".padEnd(256 * 1024, "x"),
	};
	return { manager: open(), open, ordinary, inbox, launch };
}

test("Fleet preserves sealed judge input, identity, usage and one handled result across attach", async (t) => {
	const { manager, open, ordinary, inbox, launch } = fixture(t);
	const stale = open();
	const children = [];
	const id = randomUUID();
	const run = manager.launchFleet(id, launch, capture(children));
	assert.equal(run.id, id);
	assert.equal(run.purpose, "fleet");
	assert.equal(run.roleRevision, digest(launch.role));
	assert.equal(run.review, undefined);
	assert.ok(run.task.length < 100);
	assert.throws(() => manager.launchFleet(id, launch, capture(children)));
	assert.throws(() => manager.steer(id, "change"));
	const [child] = children;
	assert.equal(child.launch.task, launch.task);
	assert.equal(child.launch.purpose, "fleet");
	assert.deepEqual(child.launch.role.tools, []);
	assert.deepEqual(child.launch.auth, launch.auth);
	child.emit({ type: "usage", input: 17, output: 3, cacheRead: 0, cacheWrite: 0, cost: null });
	child.emit({ type: "result", status: "completed", text: '{"winner":1}' });
	child.emit({ type: "result", status: "failed", text: "duplicate" });
	child.exit(true);
	child.exit(false);
	const done = manager.get(id);
	assert.equal(done.status, "completed");
	assert.equal(done.result, '{"winner":1}');
	assert.equal(done.completion.handled, true);
	assert.equal(done.usage.input, 17);
	assert.equal(done.usage.costComplete, false);
	const events = readFileSync(join(child.launch.directory, "events.jsonl"), "utf8");
	assert.equal(events.match(/"type":"terminal"/g)?.length, 1);
	assert.doesNotMatch(
		events + readFileSync(join(child.launch.directory, "run.json"), "utf8"),
		/sealed-input|private-key/,
	);
	assert.throws(() => manager.launch({ ...launch, task: "resume" }, undefined, id));
	await manager.dispose();
	assert.throws(() => stale.launchFleet(id, launch, capture(children)));
	await stale.dispose();
	const restored = open();
	restored.attach();
	assert.deepEqual(restored.get(id), JSON.parse(JSON.stringify(done)));
	assert.throws(() => restored.launchFleet(id, launch, capture(children)));
	assert.equal(children.length, 1);
	assert.deepEqual(ordinary, []);
	assert.deepEqual(inbox, []);
});

test("Fleet rejects invalid reservations, context, oversized input and process fallback", (t) => {
	const { manager, ordinary, launch } = fixture(t);
	const factory = capture([]);
	for (const id of ["../escape", "-".repeat(36), "a".repeat(36)])
		assert.throws(() => manager.launchFleet(id, launch, factory));
	for (const extra of [{ context: {} }, { parentContextFile: "parent" }, { task: `${launch.task}界` }])
		assert.throws(() => manager.launchFleet(randomUUID(), { ...launch, ...extra }, factory));
	assert.throws(() => manager.launchFleet(randomUUID(), launch, undefined));
	assert.throws(() => manager.launchFleet(randomUUID(), launch, processWorker));
	assert.throws(() => manager.launch({ ...launch, purpose: "fleet", task: "bypass" }));
	assert.throws(() => manager.launch(launch));
	assert.deepEqual(manager.list(), []);
	assert.deepEqual(ordinary, []);
});

test("Fleet shares ordinary capacity and keeps queued factories through throw and synchronous exit", (t) => {
	const { manager, ordinary, inbox, launch } = fixture(t);
	const blocker = manager.launch({ ...launch, role: defaultAgentConfig().roles[1], task: "ordinary" });
	const failed = manager.launchFleet(randomUUID(), launch, () => {
		throw new Error("private-key");
	});
	const sync = manager.launchFleet(randomUUID(), launch, (input, emit, exit) => {
		emit({ type: "result", status: "completed", text: input.model.id });
		exit(true);
		return { send() {}, async stop() {} };
	});
	const children = [];
	const next = manager.launchFleet(randomUUID(), launch, capture(children));
	assert.equal(failed.status, "queued");
	assert.equal(sync.status, "queued");
	assert.equal(next.status, "queued");
	ordinary[0].exit(false);
	assert.equal(manager.get(failed.id).status, "failed");
	assert.doesNotMatch(manager.get(failed.id).result, /private-key/);
	assert.equal(manager.get(sync.id).result, "resolved");
	assert.equal(children.length, 1);
	assert.equal(ordinary.length, 1);
	assert.deepEqual(inbox, [blocker.id]);
});

test("closing interrupts active and queued Fleet runs without replay on attach", async (t) => {
	const { manager, open, ordinary, inbox, launch } = fixture(t);
	const children = [];
	const active = manager.launchFleet(randomUUID(), launch, capture(children));
	const queued = manager.launchFleet(randomUUID(), launch, capture(children));
	assert.equal(active.status, "running");
	children[0].stop = async () => {};
	await manager.dispose();
	const restored = open();
	restored.attach();
	for (const { id } of [active, queued]) {
		assert.equal(restored.get(id).status, "interrupted");
		assert.equal(restored.get(id).completion.handled, true);
	}
	assert.equal(children.length, 1);
	assert.deepEqual(ordinary, []);
	assert.deepEqual(inbox, []);
});

test("disabling delegation cancels active and queued Fleet work without starting it or stopping side Q&A", async (t) => {
	const { manager, ordinary, inbox, launch } = fixture(t);
	manager.setConcurrency(2);
	const side = manager.launch({
		...launch,
		role: defaultAgentConfig().roles[1],
		purpose: "side-conversation",
		task: "Q",
	});
	const children = [];
	const active = manager.launchFleet(randomUUID(), launch, capture(children));
	const queued = manager.launchFleet(randomUUID(), launch, capture(children));
	await manager.stopAll("disabled", true);
	children[0].emit({ type: "result", status: "completed", text: "late" });
	children[0].exit(true);
	for (const { id } of [active, queued]) {
		assert.equal(manager.get(id).status, "cancelled");
		assert.equal(manager.get(id).result, "disabled");
		assert.equal(manager.get(id).completion.handled, true);
	}
	assert.equal(manager.get(side.id).status, "starting");
	assert.equal(children.length, 1);
	assert.equal(ordinary.length, 1);
	assert.deepEqual(inbox, []);
});
