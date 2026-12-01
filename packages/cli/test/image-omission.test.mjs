import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
	createImageOmissionExtension,
	IMAGE_OMISSIONS_ENTRY,
	isImageRejection,
	OMITTED_IMAGE_TEXT,
} from "../dist/image-omission.js";

const REJECTED = "400: image length and width do not meet the model restrictions";
const image = (data) => ({ type: "image", data, mimeType: "image/png" });
const user = (...images) => ({ role: "user", content: [{ type: "text", text: "look" }, ...images.map(image)] });
const toolResult = (...images) => ({
	role: "toolResult",
	toolCallId: "call",
	toolName: "read",
	content: images.map(image),
	isError: false,
});
const reply = (model = "a") => ({ role: "assistant", content: [], stopReason: "stop", provider: "p", model });
const failure = (errorMessage = REJECTED, model = "a", stopReason = "error") => ({
	...reply(model),
	stopReason,
	errorMessage,
});

/** The extension over a real in-memory session, driven with the events Pi emits. */
function session(manager = SessionManager.inMemory("/"), { hasUI = true } = {}) {
	const handlers = new Map();
	const notices = [];
	const statuses = [];
	let command;
	let complete;
	createImageOmissionExtension().factory({
		on: (name, handler) => handlers.set(name, handler),
		registerCommand: (_name, options) => {
			command = options.handler;
			complete = options.getArgumentCompletions;
		},
		appendEntry: (type, data) => manager.appendCustomEntry(type, data),
	});
	const ctx = {
		hasUI,
		mode: hasUI ? "rpc" : "print",
		sessionManager: manager,
		ui: { notify: (text) => notices.push(text), setStatus: (_key, text) => statuses.push(JSON.parse(text)) },
	};
	const emit = (name, event = {}) => handlers.get(name)({ type: name, ...event }, ctx);
	let clock = 0;
	return {
		manager,
		notices,
		statuses,
		emit,
		status: () => statuses.at(-1),
		run: (args) => command(args, ctx),
		complete: (prefix) => complete(prefix).map(({ value }) => value),
		/** Pi tells extensions about a message before it saves it. */
		async add(...messages) {
			for (const message of messages) {
				const stamped = { timestamp: ++clock, ...message };
				await emit("message_end", { message: stamped });
				if (stamped.role === "custom") manager.appendCustomMessageEntry("note", stamped.content, true);
				else manager.appendMessage(stamped);
			}
		},
		/** What the next request carries: image data, or "omitted" for a placeholder. */
		async request() {
			const messages = structuredClone(manager.buildSessionProjection().messages);
			const result = (await emit("context", { messages })) ?? { messages };
			return result.messages
				.flatMap((message) => (Array.isArray(message.content) ? message.content : []))
				.flatMap((block) =>
					block.type === "image" ? [block.data] : block.text === OMITTED_IMAGE_TEXT ? ["omitted"] : [],
				);
		},
		reopened: async () => {
			const next = session(manager, { hasUI });
			await next.emit("session_start");
			return next;
		},
	};
}

test("an error is an image rejection only with a client error status and an image", () => {
	for (const text of [
		'400: {"message":"The image length and width do not meet the model restrictions."}',
		"413: image too large",
		"415: unsupported image type",
		"422: image could not be read",
		"400: Invalid 'messages[1].content[1].image_url.url'. Expected a base64-encoded data URL.",
		'400 {"type":"error","error":{"message":"messages.0.content.1.image.source.base64.data: too large"}}',
		'OpenAI API error (400): {"message":"You uploaded an unsupported image."}',
		"Mistral API error (422): image_url is not valid",
		'{"error":{"code":400,"message":"Unable to process input image.","status":"INVALID_ARGUMENT"}}',
		"Validation error: messages.1.content.0.image: Could not process image",
		"invalid_image_format: The image data you provided does not represent a valid image.",
		"Error Code image_too_large: The image is too large.",
	])
		assert.equal(isImageRejection({ errorMessage: text }), true, text);
	for (const text of [
		undefined,
		"",
		"400: maximum context length exceeded",
		"429: Rate limit: 400 images per minute for this model",
		"500: image service unavailable",
		"503: image workers busy, see status 422 queue",
		'OpenAI API error (429): {"message":"400 image requests"}',
		'{"error":{"code":503,"message":"image backend returned 400"}}',
		"Throttling error: image requests 400",
		"rate_limit_exceeded: too many image requests",
		"Connection error. Could not send the image in 400 ms",
	])
		assert.equal(isImageRejection({ errorMessage: text }), false, text);
	// Codex error text does not carry the status; the adapter records it.
	const recorded = (status) => [{ type: "provider_http_error", timestamp: 1, details: { status } }];
	const errorMessage = "The image data you provided does not represent a valid image.";
	assert.equal(isImageRejection({ errorMessage }), false);
	assert.equal(isImageRejection({ errorMessage, diagnostics: recorded(400) }), true);
	assert.equal(isImageRejection({ errorMessage, diagnostics: recorded(503) }), false);
});

test("omitting leaves out the images the model had not accepted, and keeps the others", async () => {
	const s = session();
	await s.emit("session_start");
	await s.add(user("good"), reply(), user("bad"), toolResult("bad2"), failure());
	assert.deepEqual(s.status(), { version: 1, rejected: { code: "image_rejected", images: 2 }, omitted: 0 });
	assert.match(s.notices.at(-1), /leave 2 images out/u);
	assert.deepEqual(await s.request(), ["good", "bad", "bad2"], "nothing is left out before the command");
	await s.run("omit");
	assert.deepEqual(s.status(), { version: 1, omitted: 2 });
	assert.match(s.notices.at(-1), /2 images are left out.*Send a message/u);
	assert.deepEqual(await s.request(), ["good", "omitted", "omitted"]);
});

test("all images are left out when the model had accepted each one", async () => {
	const s = session();
	await s.add(user("one"), reply(), user("two"), reply(), user(), failure());
	assert.equal(s.status().rejected.images, 2);
	await s.run("omit");
	assert.deepEqual(await s.request(), ["omitted", "omitted"]);
});

test("acceptance belongs to the model that answered, and to images it was sent", async () => {
	const s = session();
	await s.add(user("one"), reply("a"), user("two"), failure(REJECTED, "b"));
	assert.equal(s.status().rejected.images, 2, "another model's answer does not count");
	const t = session();
	await t.add(user("good"), reply(), user("bad"), failure());
	await t.run("omit");
	await t.add(user(), reply());
	await t.run("restore");
	await t.add(user(), failure());
	assert.equal(t.status().rejected.images, 1, "an image left out of an answered request was not accepted");
	await t.run("omit");
	assert.deepEqual(await t.request(), ["good", "omitted"]);
});

test("a stopped or failed answer does not accept an image", async () => {
	const s = session();
	await s.add(
		user("one"),
		failure(undefined, "a", "aborted"),
		user("two"),
		failure("500: overloaded"),
		user(),
		failure(),
	);
	assert.equal(s.status().rejected.images, 2);
});

test("only messages with an omitted image are replaced, so flow control recognizes the others", async () => {
	const s = session();
	await s.add(user("bad"), failure());
	assert.equal(await s.emit("context", { messages: [user("bad")] }), undefined);
	await s.run("omit");
	const messages = [user("bad"), user("new"), user(), { role: "user", content: "text" }];
	const result = await s.emit("context", { messages });
	assert.notEqual(result.messages[0], messages[0]);
	assert.deepEqual(result.messages[0].content, [
		{ type: "text", text: "look" },
		{ type: "text", text: OMITTED_IMAGE_TEXT },
	]);
	for (const index of [1, 2, 3]) assert.equal(result.messages[index], messages[index]);
	assert.equal(messages[0].content[1].type, "image", "the session's message keeps its image");
	assert.equal(await s.emit("context", { messages: messages.slice(1) }), undefined);
});

test("sending an omitted image again includes it, and a tool reading it again does not", async () => {
	const s = session();
	await s.add(toolResult("bad"), failure());
	await s.run("omit");
	await s.add(reply(), toolResult("bad"), reply());
	assert.deepEqual(await s.request(), ["omitted", "omitted"]);
	assert.equal(s.status().omitted, 1);
	await s.add(user("bad"));
	assert.deepEqual(s.status(), { version: 1, omitted: 0 });
	assert.deepEqual(await s.request(), ["bad", "bad", "bad"]);
	assert.deepEqual(await (await s.reopened()).request(), ["bad", "bad", "bad"]);
	await s.add(failure());
	await s.run("omit");
	assert.deepEqual(await s.request(), ["omitted", "omitted", "omitted"]);
	// Work delivered as a custom message is new input too.
	await s.add({ role: "custom", content: [image("bad")] });
	assert.equal(s.status().omitted, 0);
	assert.equal((await s.reopened()).status().omitted, 0);
});

test("a later omission adds to an earlier one, and both are saved", async () => {
	const s = session();
	await s.add(user("one"), failure());
	await s.run("omit");
	await s.add(user("two"), failure());
	assert.deepEqual(s.status(), { version: 1, rejected: { code: "image_rejected", images: 1 }, omitted: 1 });
	await s.run("omit");
	assert.deepEqual(await s.request(), ["omitted", "omitted"]);
	const reopened = await s.reopened();
	assert.deepEqual(await reopened.request(), ["omitted", "omitted"]);
	await s.add(user("three"), failure(), reply("b"));
	assert.deepEqual((await s.reopened()).status(), { version: 1, omitted: 2 }, "an answer settles the rejection");
	await reopened.run("restore");
	assert.deepEqual(await reopened.request(), ["one", "two", "three"]);
	assert.deepEqual(await (await s.reopened()).request(), ["one", "two", "three"]);
});

test("a reopened session still offers to omit the rejected images", async () => {
	const s = session();
	await s.add(user("good"), reply(), user("bad"), failure(), user("later"), failure("500: overloaded"));
	const reopened = await s.reopened();
	assert.deepEqual(reopened.status(), { version: 1, rejected: { code: "image_rejected", images: 1 }, omitted: 0 });
	await reopened.run("omit");
	assert.deepEqual(await reopened.request(), ["good", "omitted", "later"]);
	assert.deepEqual((await s.reopened()).status(), { version: 1, omitted: 1 });
});

test("a rejection stays open through other errors and stops, until a request succeeds", async () => {
	const s = session();
	await s.add(user("bad"), failure(), user(), failure("500: overloaded"), failure(undefined, "a", "aborted"));
	assert.equal(s.status().rejected.images, 1);
	assert.equal((await s.reopened()).status().rejected.images, 1);
	await s.add(reply("b"));
	assert.deepEqual(s.status(), { version: 1, omitted: 0 });
	assert.deepEqual((await s.reopened()).status(), { version: 1, omitted: 0 });
	await s.run("omit");
	assert.match(s.notices.at(-1), /No request was rejected/u);
	assert.equal(
		s.manager.getBranch().some((entry) => entry.customType === IMAGE_OMISSIONS_ENTRY),
		false,
	);
});

test("an error that names an image is not a rejection when the request carried none", async () => {
	const s = session();
	await s.add(user(), failure());
	assert.deepEqual(s.status(), { version: 1, omitted: 0 });
	assert.deepEqual(s.notices, []);
});

test("the choice and the offer belong to the branch they were made on", async () => {
	const s = session();
	await s.add(user("good"), reply());
	const before = s.manager.getLeafId();
	await s.add(user("bad"), failure());
	const rejected = s.manager.getLeafId();
	await s.run("omit");
	const omitted = s.manager.getLeafId();
	s.manager.branch(before);
	await s.emit("session_tree");
	assert.deepEqual(s.status(), { version: 1, omitted: 0 });
	await s.add(user("bad"));
	assert.deepEqual(await s.request(), ["good", "bad"]);
	s.manager.branch(rejected);
	await s.emit("session_tree");
	assert.equal(s.status().rejected.images, 1);
	s.manager.branch(omitted);
	await s.emit("session_tree");
	assert.deepEqual(s.status(), { version: 1, omitted: 1 });
	assert.deepEqual(await s.request(), ["good", "omitted"]);
});

test("images that compaction removed are not part of a rejection", async () => {
	const s = session();
	await s.add(user("old"), reply());
	s.manager.appendCompaction("summary", s.manager.appendMessage({ timestamp: 90, ...user("kept") }), 10);
	await s.add(failure(REJECTED, "b"));
	assert.equal(s.status().rejected.images, 1);
	await s.run("omit");
	assert.deepEqual(await s.request(), ["omitted"]);
});

test("a complete argument has no suggestion, so Enter runs the command", () => {
	const s = session();
	assert.deepEqual(s.complete(""), ["omit", "restore"]);
	assert.deepEqual(s.complete("re"), ["restore"]);
	assert.deepEqual([...s.complete("omit"), ...s.complete("restore")], []);
});

test("a run without notices writes them to standard error", async (t) => {
	const lines = [];
	t.mock.method(console, "error", (line) => lines.push(line));
	const s = session(undefined, { hasUI: false });
	await s.add(user("bad"), failure());
	await s.run("omit");
	await s.run("restore");
	await s.run("");
	assert.equal(lines.length, 4);
	assert.match(lines[0], /\/images omit.*one image/u);
	assert.match(lines[1], /One image is left out/u);
	assert.deepEqual([s.notices, s.statuses], [[], []]);
});
