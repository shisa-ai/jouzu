import assert from "node:assert/strict";
import { test } from "node:test";
import { deferred } from "../../../scripts/fixtures/pi-flow-session.mjs";
import { flowHold } from "../dist/flow-control/flow-hold-reasons.js";
import { assembledSession } from "./fixtures/flow-assembly.mjs";

const read = async (f) => {
	const reason = await f.ingress.recoveryHold();
	const { unresolved, uncertain } = await f.ingress.inspect();
	return { code: reason && flowHold(reason)?.code, unresolved: unresolved.length, uncertain: uncertain.length };
};
const idle = { code: undefined, unresolved: 0, uncertain: 0 };
const requests = (f) => f.ingress.branch().attachment.nativeRequests;

/** Replies to each request, holding the one `holds` names open until the test has read the state. */
function heldReply(holds) {
	const entered = deferred();
	const release = deferred();
	return {
		script: async (_body, index) => {
			if (index === holds) {
				entered.resolve();
				await release.promise;
			}
			return { text: `reply ${index}` };
		},
		async during(work, inspect) {
			const running = work();
			try {
				await entered.promise;
				await inspect();
			} finally {
				release.resolve();
				await running;
			}
		},
	};
}

test("a request being answered holds nothing the user could decide", async (t) => {
	const reply = heldReply(0);
	const f = await assembledSession(t, { script: reply.script });
	assert.deepEqual(await read(f), idle);
	await reply.during(
		() => f.session.prompt("hello"),
		async () => {
			assert.equal(requests(f).recoveryBlocked, true, "the store holds other requests meanwhile");
			assert.deepEqual(await read(f), idle);
			assert.deepEqual((await f.flow.dashboardStatus()).uncertain, []);
		},
	);
	assert.deepEqual(await read(f), idle);
	assert.equal(f.bodies.length, 1);
});

test("a compaction request being answered holds nothing the user could decide", async (t) => {
	const reply = heldReply(2);
	const f = await assembledSession(t, {
		settings: { compaction: { enabled: false, keepRecentTokens: 1 } },
		script: reply.script,
	});
	await f.session.prompt("first");
	await f.session.prompt("second");
	await reply.during(
		() => f.session.compact(),
		async () => {
			const open = (await requests(f).snapshot()).filter((record) => record.outcome === undefined);
			assert.deepEqual(
				open.map((record) => record.kind),
				["maintenance"],
			);
			assert.deepEqual(await read(f), idle);
		},
	);
	assert.deepEqual(await read(f), idle);
});

test("a request aborted during its checks is listed without a restart, and released by /flow clear", async (t) => {
	const f = await assembledSession(t);
	const store = requests(f);
	const begin = store.begin.bind(store);
	let abort = true;
	// An extension's abort, unlike a Stop, keeps the request for the user to decide.
	t.mock.method(store, "begin", async (...args) => {
		await begin(...args);
		if (abort) f.session.agent.abort();
	});
	await f.session.prompt("aborted in its checks");
	await f.session.waitForIdle();
	assert.equal(f.bodies.length, 0);
	assert.deepEqual(await read(f), { code: "interrupted-outcome", unresolved: 1, uncertain: 0 });
	assert.equal((await f.flow.dashboardStatus()).uncertain.length, 1, "/status and the dashboard count it");
	abort = false;
	await f.session.prompt("/flow clear");
	assert.deepEqual(await read(f), idle);
	assert.deepEqual((await f.flow.dashboardStatus()).uncertain, []);
	await f.session.prompt("after the release");
	assert.equal(f.bodies.length, 1);
});

test("a withheld request keeps its own code until its retry is authorized", async (t) => {
	let filter = true;
	const f = await assembledSession(t, {
		producerExtensions: [
			{
				name: "withhold-required-input",
				factory(pi) {
					pi.on("context", (event) =>
						filter
							? { messages: event.messages.filter((message) => !JSON.stringify(message).includes("Required")) }
							: undefined,
					);
				},
			},
		],
	});
	await f.session.prompt("Required input");
	assert.deepEqual(await read(f), { code: "request-decision", unresolved: 0, uncertain: 0 });
	const [request] = await requests(f).snapshot();
	filter = false;
	await f.ingress.retryNativeRequest(request.id, request.withheldPayload.hash);
	assert.deepEqual(await read(f), idle, "an authorized retry needs no further decision");
});
