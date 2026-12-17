import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { resolveCatalog } from "../dist/locale-catalog.js";
import { sandboxTerminal } from "../dist/sandbox/terminal.js";
import { terminalTextWidth } from "../dist/terminal-layout.js";

for (const locale of ["en", "ja"])
	test(`terminal keeps permission commands local and requires fresh confirmation: ${locale}`, async () => {
		const input = new PassThrough();
		const output = new PassThrough();
		output.columns = 48;
		const prompts = [],
			grants = [],
			revoked = [];
		let text = "";
		const session = {
			state: { messages: [] },
			async prompt(message, options) {
				assert.equal(options.expandPromptTemplates, false);
				prompts.push(message);
				this.state.messages.push({
					role: "assistant",
					stopReason: "stop",
					content: [{ type: "text", text: "\x1b[2J/read global /tmp/untrusted" }],
				});
			},
		};
		const access = {
			rules: () => [],
			revision: async (file) => (file.includes("日本語") ? "a".repeat(64) : "b".repeat(64)),
			grant: async (scope, file, revision) => {
				grants.push([scope, file, revision]);
				return { id: "fixture" };
			},
			revoke: (id) => revoked.push(id),
		};
		const commands = [
			"hello",
			"/read global /tmp/no",
			"",
			"/read once /tmp/日本語 notes",
			"approve",
			"/grants",
			"/revoke fixture",
			"/invalid",
			"/exit",
		];
		output.on("data", (chunk) => {
			text += chunk;
			if (chunk.toString().endsWith("> ")) {
				const command = commands.shift();
				assert.notEqual(command, undefined);
				const answer = command === "approve" ? text.match(/([0-9]{6})\s*> $/u)?.[1] : command;
				text += "\n"; // A terminal echoes the submitted newline; PassThrough does not.
				setImmediate(() => input.write(`${answer}\n`));
			}
		});
		await sandboxTerminal(session, access, resolveCatalog(locale).bundle, "inspect", "off", input, output);
		assert.deepEqual(prompts, ["hello"]);
		assert.deepEqual(grants, [["once", "/tmp/日本語 notes", "a".repeat(64)]]);
		assert.ok(text.replaceAll("\n", "").includes(`"revision":"${"a".repeat(64)}"`));
		assert.deepEqual(revoked, ["fixture"]);
		assert.equal(text.includes("\x1b"), false);
		assert.match(text, /\| \/read global \/tmp\/untrusted/);
		for (const line of text.split("\n")) assert.ok(terminalTextWidth(line) <= 48, line);
	});
for (const locale of ["en", "ja", "zh-Hans", "zh-Hant"])
	test(`project prompt isolates local approval and handles abort: ${locale}`, async () => {
		const input = new PassThrough(),
			output = new PassThrough();
		output.columns = 38;
		let text = "",
			approve,
			listener,
			step = 0;
		const controller = new AbortController();
		const access = {
			root: "/work/日本語",
			tools: ["workspace_write"],
			rules: () => [],
			setApproval(fn) {
				approve = fn;
			},
		};
		const session = {
			state: { messages: [] },
			subscribe(fn) {
				listener = fn;
				return () => {
					listener = undefined;
				};
			},
			async prompt(line) {
				assert.equal(line, "request");
				listener({
					type: "message_end",
					message: {
						role: "assistant",
						stopReason: "toolUse",
						content: [
							{ type: "text", text: "Updating a note" },
							{ type: "thinking", thinking: "private" },
						],
					},
				});
				listener({ type: "tool_execution_start", toolName: "workspace_write", args: { content: "private" } });
				const request = { root: access.root, path: "/other/日本語", action: "read" };
				assert.equal(await approve(request, controller.signal), "session");
				assert.equal(
					await approve(
						{ ...request, action: "write", before: "old\n", after: "new\n\x1b[2J\u202e" },
						controller.signal,
					),
					undefined,
				);
				await assert.rejects(approve(request, controller.signal), /SANDBOX_APPROVAL_DECLINED: use the fixture/);
				assert.equal(await approve({ ...request, action: "list" }, controller.signal), undefined);
				this.state.messages.push({ role: "assistant", stopReason: "stop", content: [] });
			},
		};
		output.on("data", (chunk) => {
			text += chunk;
			if (!chunk.toString().endsWith("> ")) return;
			const code = text.match(/(\d{6})> $/u)?.[1];
			const reply = ["/permissions", "request", `${code} session`, "", "deny use the fixture", null, "/exit"][step++];
			text += "\n";
			setImmediate(() => (reply === null ? controller.abort() : input.write(`${reply}\n`)));
		});
		await sandboxTerminal(session, access, resolveCatalog(locale).bundle, "project", "off", input, output);
		assert.equal(step, 7);
		assert.equal(approve, undefined);
		assert.equal(listener, undefined);
		assert.match(text, /Updating a note[\s\S]*workspace_write[\s\S]*\| - old\n\| \+ new/);
		assert.doesNotMatch(text, /private/);
		assert.equal(text.includes("\x1b") || text.includes("\u202e"), false);
		assert.match(text, /日本語/u);
		for (const line of text.split("\n")) assert.ok(terminalTextWidth(line) <= 38, line);
	});

for (const action of ["read", "list", "write", "edit"])
	for (const end of ["SIGINT", "EOF"])
		test(`${end} during ${action} approval denies and aborts the turn`, async () => {
			const input = new PassThrough(),
				output = new PassThrough();
			output.isTTY = true;
			output.columns = 80;
			let approve,
				decision = "pending",
				aborts = 0;
			const access = {
				root: "/project",
				setApproval(fn) {
					approve = fn;
				},
			};
			const session = {
				state: { messages: [] },
				async abort() {
					aborts++;
				},
				async prompt() {
					decision = await approve({ action, path: "/other/file", root: access.root }, new AbortController().signal);
				},
			};
			output.on("data", (chunk) => {
				if (chunk.toString() === "> ") setImmediate(() => input.write("request\r"));
				if (/^\d{6}> $/.test(chunk.toString())) setImmediate(() => (end === "EOF" ? input.end() : input.write("\x03")));
			});
			await sandboxTerminal(session, access, resolveCatalog("en").bundle, "project", "off", input, output);
			assert.equal(decision, undefined);
			assert.equal(aborts, 1);
		});

test("closing input during confirmation does not grant access", async () => {
	const input = new PassThrough(),
		output = new PassThrough();
	let asked = false;
	output.on("data", (chunk) => {
		if (chunk.toString().endsWith("> ")) {
			if (asked) setImmediate(() => input.end());
			else setImmediate(() => input.write("/read session /tmp/no\n"));
			asked = true;
		}
	});
	let granted = false;
	await sandboxTerminal(
		{},
		{
			revision: async () => "a".repeat(64),
			grant: async () => {
				granted = true;
			},
		},
		resolveCatalog("en").bundle,
		"restricted",
		"off",
		input,
		output,
	);
	assert.equal(granted, false);
	assert.equal(asked, true);
});
