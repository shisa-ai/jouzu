import { randomInt } from "node:crypto";
import { createInterface } from "node:readline";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { CatalogMessageId as ids } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import { sanitizeTerminalText, terminalTextWidth } from "../terminal-layout.js";
import type { permissions } from "./permissions.js";
import { changePreview } from "./preview.js";

// A line prompt, not Pi's interactive command router: only local input can change grants.
export async function sandboxTerminal(
	session: AgentSession,
	access: ReturnType<typeof permissions>,
	catalog: CatalogBundle,
	profile: string,
	network: string,
	input: NodeJS.ReadableStream = process.stdin,
	output: NodeJS.WritableStream & { columns?: number } = process.stdout,
) {
	const rl = createInterface({ input, output, historySize: 0 });
	let closed = false;
	let running = false;
	let waiting: ((line?: string) => void) | undefined;
	let stopping: Promise<void> | undefined;
	const stop = () => {
		closed = true;
		waiting?.();
		if (running) stopping ??= session.abort();
	};
	rl.on("SIGINT", () => rl.close());
	rl.on("close", stop);
	function ask(label: string, signal?: AbortSignal) {
		return new Promise<string | undefined>((resolve) => {
			if (closed || signal?.aborted || waiting) return resolve(undefined);
			const cancel = () => finish();
			function finish(line?: string) {
				signal?.removeEventListener("abort", cancel);
				waiting = undefined;
				resolve(line);
			}
			waiting = finish;
			rl.question(label, { signal }, finish);
			signal?.addEventListener("abort", cancel, { once: true });
		});
	}
	const width = () => Math.max(12, output.columns ?? 80);
	const message = (id: string, args?: Record<string, string>) =>
		output.write(`${catalog.render(id, args, { columns: width() }).join("\n")}\n`);
	const segmenter = new Intl.Segmenter();
	function show(text: string, prefix = "") {
		const columns = width();
		const start = terminalTextWidth(prefix);
		let line = prefix;
		let used = start;
		for (const part of segmenter.segment(sanitizeTerminalText(text).replace(/[\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, ""))) {
			const n = terminalTextWidth(part.segment);
			if (used + n > columns) {
				output.write(`${line}\n`);
				line = prefix;
				used = start;
			}
			line += part.segment;
			used += n;
		}
		output.write(`${line}\n`);
	}
	// Show the assistant's public explanation before its tools, never hidden
	// reasoning, tool arguments or raw output. Keep questions uninterrupted.
	const unsubscribe =
		profile === "project"
			? session.subscribe?.((event) => {
					if (closed || waiting || !running) return;
					if (
						event.type === "message_end" &&
						event.message.role === "assistant" &&
						event.message.stopReason === "toolUse"
					) {
						for (const part of event.message.content)
							if (part.type === "text") for (const row of part.text.split("\n")) show(row, "| ");
					}
					if (event.type === "tool_execution_start" && access.tools.includes(event.toolName))
						show(event.toolName, "| > ");
				})
			: undefined;
	// The isolated line prompt has no Pi keybinding router. Only a fresh
	// response on this local input stream can authorize the pending call.
	if (profile === "project")
		access.setApproval(async (request, signal) => {
			if (closed || waiting || signal.aborted) return undefined;
			const read = request.action === "read";
			const id = read
				? ids.sandboxRequestRead
				: request.action === "list"
					? ids.sandboxRequestList
					: ids.sandboxRequestWrite;
			// Preserve the exact values while preventing control or bidi sequences
			// in model-supplied text from changing the presentation of the prompt.
			const { before, after, ...target } = request;
			const escapeControls = (text: string) =>
				text.replace(/[\p{Cf}\p{Zl}\p{Zp}\u007f-\u009f]/gu, (c) => `\\u{${c.codePointAt(0)?.toString(16)}}`);
			show(escapeControls(JSON.stringify({ actor: "main", ...target })), "| ");
			if (after !== undefined) {
				for (const row of changePreview(before ?? null, after)) show(escapeControls(row), "| ");
			}
			message(id);
			const code = String(randomInt(100000, 1000000));
			const answer = await ask(`${code}> `, signal);
			if (!closed && !signal.aborted) {
				if (answer === code) return "once";
				const reason = answer?.startsWith("deny ") ? answer.slice(5).trim() : "";
				if (reason && reason.length <= 500 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(reason)) {
					message(ids.sandboxCancel);
					throw new Error(`SANDBOX_APPROVAL_DECLINED: ${reason}`);
				}
				if (read)
					for (const scope of ["session", "project", "global"] as const)
						if (answer === `${code} ${scope}`) return scope;
			}
			message(ids.sandboxCancel);
			return undefined;
		});
	try {
		message(ids.sandboxIntro, { profile, network });
		message(ids.sandboxHint);
		if (profile === "project") {
			message(ids.sandboxProject);
			show(JSON.stringify({ root: access.root }));
		}
		while (!closed) {
			const line = await ask("> ");
			if (closed || line === undefined || line === "/exit") break;
			if (!line.trim()) continue;
			if (line.startsWith("/")) {
				try {
					if (profile === "project" && line === "/permissions") {
						message(ids.sandboxProject);
						show(
							JSON.stringify(
								{
									profile,
									root: access.root,
									backend: access.backend,
									network,
									tools: access.tools,
									grants: access.rules(),
								},
								null,
								2,
							),
						);
						continue;
					}
					if (line === "/grants") {
						show(JSON.stringify(access.rules(), null, 2));
						continue;
					}
					if (line.startsWith("/revoke ")) {
						const id = line.slice(8);
						access.revoke(id);
						show(JSON.stringify({ revoked: id }));
						continue;
					}
					const match = /^\/read (once|session|project|global) ((?:\/|[A-Za-z]:\\).*)$/u.exec(line);
					if (!match) {
						message(ids.sandboxHint);
						continue;
					}
					const [, scope, file] = match;
					if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(file)) throw new Error("SANDBOX_PATH_DENIED");
					const revision = await access.revision(file);
					if (closed) break;
					message(ids.sandboxConfirm);
					show(JSON.stringify({ scope, file, revision }));
					const code = String(randomInt(100000, 1000000));
					if ((await ask(`${code}> `)) !== code || closed) {
						message(ids.sandboxCancel);
						continue;
					}
					show(JSON.stringify(await access.grant(scope, file, revision), null, 2));
				} catch {
					message(ids.sandboxDenied);
				}
				continue;
			}
			try {
				running = true;
				await session.prompt(line, { expandPromptTemplates: false });
				if (closed) break;
				const last = session.state.messages.at(-1);
				if (last?.role !== "assistant" || last.stopReason !== "stop") {
					message(ids.sandboxStopped);
					continue;
				}
				for (const part of last.content)
					if (part.type === "text") for (const row of part.text.split("\n")) show(row, "| ");
			} catch {
				if (!closed) message(ids.sandboxStopped);
			} finally {
				running = false;
			}
		}
	} finally {
		unsubscribe?.();
		if (profile === "project") access.setApproval(undefined);
		rl.off("close", stop);
		rl.close();
		await stopping;
	}
}
