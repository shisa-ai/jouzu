import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { count, lastStatus, launchRpc, response, rpcHome } from "./fixtures/rpc-runtime.mjs";

// A 256x1 PNG: below the minimum side a provider accepts.
const TINY_PNG =
	"iVBORw0KGgoAAAANSUhEUgAAAQAAAAABCAYAAAAxWXB3AAAAFElEQVR4nGP4z8DwfxSP4lE8MjEAPtT+ELMvmaEAAAAASUVORK5CYII=";
// A 16x16 PNG, which it accepts.
const GOOD_PNG = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAAAAAA6mKC9AAAAD0lEQVR4nGOoQAMMI1sAAMTBeAGBD9oYAAAAAElFTkSuQmCC";
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const attach = (data) => ({ images: [{ type: "image", data, mimeType: "image/png" }] });
const REJECTION =
	'{"code":"invalid_parameter_error","message":"The image length and width do not meet the model restrictions. [height:1 or width:256 must be larger than 10]","type":"invalid_request_error"}';

/** Rejects any request that carries the tiny image, as a provider does for an image below its minimum size. */
async function imageRejectingProvider(t) {
	const requests = [];
	const server = createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			const { model, messages } = JSON.parse(body);
			const text = JSON.stringify(messages);
			const images = (text.match(/"type":"image_url"/gu) ?? []).length;
			requests.push({ images, omitted: text.includes("[image omitted: ") });
			if (text.includes(TINY_PNG)) {
				res.writeHead(400, { "content-type": "application/json" }).end(REJECTION);
				return;
			}
			const base = { id: "fixture", object: "chat.completion.chunk", created: 1, model };
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: "hi" } }] })}\n\n`);
			res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
			res.end("data: [DONE]\n\n");
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		server.closeAllConnections();
		return new Promise((resolve) => server.close(resolve));
	});
	return { port: server.address().port, requests };
}

async function turn(f, id, message, extra = {}) {
	const settled = count(f.frames, "agent_settled");
	f.send({ id, type: "prompt", message, ...extra });
	await f.waitFor(() => response(f.frames, id), `${id} response`);
	await f.waitFor(() => count(f.frames, "agent_settled") > settled, `${id} settled`);
	return f.frames.findLast((frame) => frame.type === "agent_end").messages.at(-1);
}

/** Continue the home's session in print mode. */
function print(t, home, ...messages) {
	const inherited = ["PATH", "SystemRoot", "TEMP", "TMP"].flatMap((key) =>
		process.env[key] ? [[key, process.env[key]]] : [],
	);
	const child = spawn(
		process.execPath,
		[
			...[cli, "--jouzu-home", home.jouzu, "--jouzu-profile", "core", "--provider", "fixture", "--model", "slow"],
			...["--no-extensions", "--no-skills", "--no-context-files", "--no-tools", "--session-dir", home.sessions],
			...["--continue", "-p", ...messages],
		],
		{
			cwd: home.workspace,
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 60_000,
			env: {
				...Object.fromEntries(inherited),
				HOME: home.home,
				USERPROFILE: home.home,
				XDG_RUNTIME_DIR: home.runtime,
				JOUZU_HOME: home.jouzu,
				JOUZU_NO_UPDATE: "1",
				JOUZU_NO_PI_IMPORT: "1",
				PI_OFFLINE: "1",
				LANG: "C.UTF-8",
				TERM: "dumb",
			},
		},
	);
	t.after(() => child.kill("SIGKILL"));
	let stdout = "";
	let stderr = "";
	child.stdout.setEncoding("utf8").on("data", (chunk) => {
		stdout += chunk;
	});
	child.stderr.setEncoding("utf8").on("data", (chunk) => {
		stderr += chunk;
	});
	return new Promise((resolve, reject) => {
		child.on("error", reject);
		child.on("close", (code, signal) => resolve({ code: code ?? signal, stdout, stderr }));
	});
}

async function command(f, id, message) {
	const notices = f.frames.filter((frame) => frame.method === "notify").length;
	f.send({ id, type: "prompt", message });
	await f.waitFor(() => response(f.frames, id), `${id} response`);
	await f.waitFor(() => f.frames.filter((frame) => frame.method === "notify").length > notices, `${id} notice`);
	return f.frames.findLast((frame) => frame.method === "notify");
}

test("Block images keeps text usable without withholding later requests", async (t) => {
	const provider = await imageRejectingProvider(t);
	const home = await rpcHome(t, provider.port, { input: ["text", "image"] });
	await writeFile(join(home.jouzu, "agent", "settings.json"), JSON.stringify({ images: { blockImages: true } }));
	const f = launchRpc(t, home);
	await turn(f, "mixed", "Read the description", attach(GOOD_PNG));
	await turn(f, "only", "", attach(GOOD_PNG));
	await turn(f, "text", "Still working?");
	assert.deepEqual(
		provider.requests.map((request) => request.images),
		[0, 0, 0],
	);
	assert.deepEqual(lastStatus(f.frames, "jouzu-flow").withheld, []);
});

test("a rejected image stays out of later requests only after the user omits it", async (t) => {
	const provider = await imageRejectingProvider(t);
	const home = await rpcHome(t, provider.port, { input: ["text", "image"] });
	const f = launchRpc(t, home);

	const rejected = await turn(f, "image", "what is this?", attach(TINY_PNG));
	assert.equal(rejected.stopReason, "error");
	assert.deepEqual(lastStatus(f.frames, "jouzu-images"), {
		version: 1,
		rejected: { code: "image_rejected", images: 1 },
		omitted: 0,
	});
	const warning = f.frames.findLast((frame) => frame.method === "notify" && frame.notifyType === "warning");
	assert.match(warning.message, /\/images omit/u);

	// Nothing is dropped on its own: the next turn resends the image and fails the same way.
	assert.equal((await turn(f, "again", "hello")).stopReason, "error");
	assert.equal(provider.requests.at(-1).images, 1);

	assert.match((await command(f, "omit", "/images omit")).message, /One image/u);
	assert.deepEqual(lastStatus(f.frames, "jouzu-images"), { version: 1, omitted: 1 });
	assert.equal((await turn(f, "after", "hello")).stopReason, "stop");
	assert.deepEqual(provider.requests.at(-1), { images: 0, omitted: true });

	// The choice is part of the session: a restarted runtime keeps the image out.
	await f.stop();
	const resumed = launchRpc(t, home, ["--continue"]);
	assert.equal((await turn(resumed, "resumed", "still there?")).stopReason, "stop");
	assert.deepEqual(provider.requests.at(-1), { images: 0, omitted: true });

	// Restoring sends the image again.
	await command(resumed, "restore", "/images restore");
	assert.equal((await turn(resumed, "restored", "and now?")).stopReason, "error");
	assert.equal(provider.requests.at(-1).images, 1);
	assert.equal((await resumed.close()).code, 0);
});

test("after an omission, images can be sent, and an omitted one can be sent again", async (t) => {
	const provider = await imageRejectingProvider(t);
	const home = await rpcHome(t, provider.port, { input: ["text", "image"] });
	const f = launchRpc(t, home);
	assert.equal((await turn(f, "good", "one", attach(GOOD_PNG))).stopReason, "stop");
	assert.equal((await turn(f, "bad", "two", attach(TINY_PNG))).stopReason, "error");
	await command(f, "omit", "/images omit");

	// The image the model had accepted is still sent, and flow control does not hold a new one.
	assert.equal((await turn(f, "new", "three", attach(GOOD_PNG))).stopReason, "stop");
	assert.deepEqual(provider.requests.at(-1), { images: 2, omitted: true });
	assert.equal(lastStatus(f.frames, "jouzu-flow").paused, undefined);

	const again = await turn(f, "again", "two", attach(TINY_PNG));
	assert.match(again.errorMessage, /model restrictions/u, "the provider, not flow control, refuses it");
	assert.deepEqual(lastStatus(f.frames, "jouzu-images"), {
		version: 1,
		rejected: { code: "image_rejected", images: 1 },
		omitted: 0,
	});
	await command(f, "omit-again", "/images omit");
	assert.equal((await turn(f, "after", "four")).stopReason, "stop");
	assert.equal((await f.close()).code, 0);
});

test("a session whose runtime ended after a rejection can omit the image", async (t) => {
	const provider = await imageRejectingProvider(t);
	const home = await rpcHome(t, provider.port, { input: ["text", "image"] });
	const f = launchRpc(t, home);
	assert.equal((await turn(f, "bad", "look", attach(TINY_PNG))).stopReason, "error");
	await f.close();

	const resumed = launchRpc(t, home, ["--continue"]);
	resumed.send({ id: "state", type: "get_state" });
	await resumed.waitFor(() => lastStatus(resumed.frames, "jouzu-images")?.rejected, "restored rejection");
	await command(resumed, "omit", "/images omit");
	assert.equal((await turn(resumed, "after", "hello")).stopReason, "stop");
	assert.equal((await resumed.close()).code, 0);

	// Print mode has no notices, so it says what happened on standard error.
	const restored = await print(t, home, "/images restore", "hello");
	assert.equal(restored.code, 1);
	assert.match(restored.stderr, /Omitted images are sent again.*Run `?\/images omit/su);
	const omitted = await print(t, home, "/images omit", "continue");
	assert.deepEqual([omitted.code, omitted.stdout.trim()], [0, "hi"]);
	assert.match(omitted.stderr, /One image is left out/u);
	assert.deepEqual(provider.requests.at(-1), { images: 0, omitted: true });
});
