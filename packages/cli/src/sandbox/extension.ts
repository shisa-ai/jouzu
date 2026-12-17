import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { defineTool, type ExtensionContext, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { catalogText } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import type { JouzuPaths } from "../paths.js";
import { destinationOrPath } from "../protected-state-policy.js";
import { createApprovalDialog, visibleText } from "./approval-dialog.js";
import { type Access, inside } from "./policy.js";
import { isMode, modes, SANDBOX_STATUS } from "./saved.js";
import type { Answer, Change, Sandbox } from "./session.js";
import { limitedCommand, limitsCommands } from "./shell.js";

/** The background task extension asks this for its shell. See `scripts/background-flow-transform.mjs`. */
const SHELL_HOOK = Symbol.for("jouzu.sandbox.shell");

/** Tools that take one `path`, and what they do with it. */
const FILE_TOOLS = new Map<string, Access>([
	["read", "read"],
	["grep", "read"],
	["find", "read"],
	["ls", "read"],
	["write", "write"],
	["edit", "write"],
]);

const stoppedByLimits =
	/Read-only file system|Operation not permitted|Permission denied(?! \()|\bE(?:ROFS|PERM|ACCES)\b/i;
/** Unusual enough to mention even when the command went on and succeeded. */
const readOnly = /Read-only file system|\bEROFS\b/;
const limitsHint =
	"[Sandbox: this may be a local file restriction. Check the failing path and any partial changes. If more access is needed, call request_access with the exact foreground command, then run it unchanged.]";
const unattendedHint =
	"[Sandbox: this may be a local file restriction. No additional access can be approved here. Continue with permitted work and report any blocked step.]";

const textOf = (value: unknown) => (typeof value === "string" ? value : "");

/** What a write or edit would change, for the question. */
function changes(tool: string, input: Record<string, unknown>, path: string): Change[] {
	if (tool === "write") {
		const info = statSync(path, { throwIfNoEntry: false });
		const before = !info ? null : info.isFile() && info.size < 1 << 20 ? readFileSync(path, "utf8") : undefined;
		return [{ before, after: textOf(input.content) }];
	}
	const edits = Array.isArray(input.edits) ? input.edits : [input];
	// These are parts of a file, so a missing last line break says nothing about the file.
	const part = (value: unknown) => textOf(value).replace(/\n?$/, "\n");
	return edits.map((edit) => ({ before: part(edit?.oldText), after: part(edit?.newText) }));
}

/** Let the background task extension start its commands under the same limits. */
function limitBackgroundCommands(sandbox: Sandbox) {
	Object.assign(globalThis, {
		[SHELL_HOOK]: (shell: string, args: readonly string[]) => {
			const limits = sandbox.shell();
			return limits ? { shell: limits.file, args: [...limits.args, shell, ...args] } : undefined;
		},
	});
}

/** The rules themselves: file tools are checked, and commands run under the operating system's limits. */
export function createSandboxRules(
	sandbox: Sandbox,
	resolvePath: (path: string, cwd: string) => string,
): InlineExtension {
	return {
		name: "jouzu-sandbox-rules",
		factory(pi) {
			limitBackgroundCommands(sandbox);
			pi.on("agent_end", () => sandbox.endRequest());
			pi.on("tool_call", async (event, ctx) => {
				const input = event.input as Record<string, unknown>;
				if (event.toolName === "bash") {
					const limits = sandbox.shell(textOf(input.command));
					if (limits) input.command = limitedCommand(limits, textOf(input.command));
					return;
				}
				const access = FILE_TOOLS.get(event.toolName);
				if (!access) return;
				let path: string;
				try {
					path = destinationOrPath(resolvePath(textOf(input.path) || ".", ctx.cwd));
				} catch {
					// The tool rejects a path it cannot resolve, and says why.
					return;
				}
				// A search reads every file below its folder. Listing shows names only.
				const deep = event.toolName === "grep";
				if (sandbox.allows({ access, path, deep })) return;
				const reason = await sandbox.authorize(
					{ access, path, deep, ...(access === "write" ? { changes: changes(event.toolName, input, path) } : {}) },
					{ signal: ctx.signal },
				);
				if (reason) return { block: true, reason };
			});
			pi.on("tool_result", (event) => {
				if (event.toolName !== "bash" || sandbox.mode === "auto" || !limitsCommands) return;
				const sign = event.isError ? stoppedByLimits : readOnly;
				if (!event.content.some((part) => part.type === "text" && sign.test(part.text))) return;
				return { content: [...event.content, { type: "text", text: sandbox.canAsk() ? limitsHint : unattendedHint }] };
			});
			const description =
				"Ask the user for access that a command needs outside the project: changing files in another folder, or reading a private key or saved password. File tools ask by themselves. Returns when the user has answered.";
			pi.registerTool(
				defineTool({
					name: "request_access",
					label: "request_access",
					description,
					promptSnippet: description,
					promptGuidelines: [
						"The sandbox lets you change files in the project, temporary folders and package caches, and read everything except private keys and saved passwords. Only in an interactive ask session, use request_access for the narrowest folder needed by a foreground command. If nobody can approve access, continue with permitted work and report the blocked step.",
					],
					parameters: Type.Object({
						path: Type.String({ description: "The folder to change, or the file or folder to read." }),
						command: Type.String({
							minLength: 1,
							description:
								"Exact command to run with bash after approval. One-time access applies only to that foreground command.",
						}),
						access: Type.Union([Type.Literal("write"), Type.Literal("read")]),
						reason: Type.String({
							maxLength: 300,
							description: "Why the task needs it, in one sentence for the user.",
						}),
					}),
					async execute(_id, { path, access, reason, command }, signal, _update, ctx) {
						const target = destinationOrPath(resolvePath(path, ctx.cwd));
						const refused = await sandbox.authorize({ access, path: target, deep: true, reason, command }, { signal });
						if (refused) throw new Error(refused);
						return {
							content: [{ type: "text", text: `Allowed: ${access} ${target}. Run the command now.` }],
							details: undefined,
						};
					},
				}),
			);
		},
	};
}

export const announceMs = 500;

/** The questions, the mode and the commands for an interactive session. */
export function createSandboxInterface(sandbox: Sandbox, paths: JouzuPaths, catalog: CatalogBundle): InlineExtension {
	const text = (name: string, args?: Record<string, string | number>) =>
		catalogText(catalog, `jouzu.cli.sandbox.${name}`, args);
	const meaning = (mode: string) => text(`mode.${mode}`);

	function ask(ctx: ExtensionContext): Parameters<Sandbox["setAsk"]>[0] {
		return async (question, signal) => {
			let stop: (() => void) | undefined;
			return ctx.ui
				.custom<Answer | undefined>(
					(tui, theme, keybindings, done) => {
						stop = () => done(undefined);
						if (signal?.aborted) stop();
						else signal?.addEventListener("abort", stop, { once: true });
						return createApprovalDialog({
							request: question,
							folder: (typed) => {
								const path = typed === "~" || typed.startsWith("~/") ? join(homedir(), typed.slice(1)) : typed;
								if (!isAbsolute(path)) return undefined;
								const folder = destinationOrPath(resolve(path));
								return inside(folder, question.path) ? folder : undefined;
							},
							draft: ctx.ui.getEditorText().trim() !== "",
							theme,
							keybindings,
							catalog,
							rows: () => tui.terminal.rows,
							requestRender: () => tui.requestRender(),
							done,
						});
					},
					{
						blocked: {
							kind: "permission",
							message: text(
								`approval.title.${question.access === "write" || question.kind === "outside" ? question.access : question.kind}`,
							),
						},
					},
				)
				.finally(() => {
					if (stop) signal?.removeEventListener("abort", stop);
				});
		};
	}

	/** Say what carried over, so a saved choice never applies unnoticed. */
	function announce(ctx: ExtensionContext) {
		const { mode, folders, damaged } = sandbox.restored;
		const lines = [
			...(mode ? [text("restored.mode", { mode: sandbox.mode, meaning: meaning(sandbox.mode) })] : []),
			...(folders ? [text("restored.folders", { count: folders })] : []),
		];
		const { theme } = ctx.ui;
		// Pi dims notices. Cancel that here, so the message stands out from the startup text.
		const bright = (line: string) => `\x1b[22m${theme.bold(theme.fg("accent", line))}`;
		if (lines.length) ctx.ui.notify(lines.map(bright).join("\n"), "info");
		if (damaged) ctx.ui.notify(text("damaged"), "warning");
		if (!limitsCommands) ctx.ui.notify(text("commandsNotLimited"), "warning");
	}

	return {
		name: SANDBOX_STATUS,
		factory(pi) {
			let unsubscribe: (() => void) | undefined;
			let announcing: NodeJS.Timeout | undefined;
			pi.on("session_start", (event, ctx) => {
				// Opening a session from another folder moves the project there.
				if (destinationOrPath(ctx.cwd) !== sandbox.root) sandbox.start(ctx.cwd, paths);
				const show = () => ctx.ui.setStatus(SANDBOX_STATUS, sandbox.mode);
				unsubscribe = sandbox.onChange(show);
				show();
				if (ctx.mode !== "tui") return;
				sandbox.setAsk(ask(ctx));
				// Pi draws a continued conversation after this event, which would push the notice off the screen.
				if (event.reason !== "reload") announcing = setTimeout(() => announce(ctx), announceMs);
			});
			pi.on("session_shutdown", () => {
				clearTimeout(announcing);
				unsubscribe?.();
				sandbox.setAsk(undefined);
			});

			pi.registerCommand("mode", {
				description: text("modeCommand"),
				getArgumentCompletions: (prefix) =>
					modes
						.filter((mode) => mode.startsWith(prefix))
						.map((mode) => ({ value: mode, label: mode, description: meaning(mode) })),
				handler: async (args, ctx) => {
					let next: string | undefined = args.trim();
					if (!next) {
						if (ctx.mode !== "tui") return ctx.ui.notify(sandbox.mode, "info");
						const labels = modes.map((mode) => `${mode === sandbox.mode ? "* " : "  "}${mode}: ${meaning(mode)}`);
						const picked = await ctx.ui.select(text("modeTitle"), labels);
						if (picked === undefined) return;
						next = modes[labels.indexOf(picked)];
					}
					if (!isMode(next)) return ctx.ui.notify(text("modeUsage"), "warning");
					sandbox.setMode(next);
					// The description of "auto" already says that it ends with the session.
					const saved = next === "auto" ? "" : `\n${text("modeSaved")}`;
					ctx.ui.notify(`${next}: ${meaning(next)}${saved}`, "info");
				},
			});
			pi.registerCommand("permissions", {
				description: text("permissionsCommand"),
				handler: async (_args, ctx) => {
					for (;;) {
						const grants = sandbox.grants();
						const summary = [
							text("summary.root", { root: visibleText(sandbox.root) }),
							text("summary.rules"),
							text("summary.mode", { mode: sandbox.mode, meaning: meaning(sandbox.mode) }),
							...(limitsCommands ? [] : [text("commandsNotLimited")]),
						].join("\n");
						// Two folders can look the same in a short line, so number them.
						const labels = grants.map(
							(grant, index) =>
								`${index + 1}. ${text(`grant.${grant.access}.${grant.scope}`, { path: visibleText(grant.path) })}`,
						);
						if (ctx.mode !== "tui" || !grants.length)
							return ctx.ui.notify(`${summary}\n${labels.length ? labels.join("\n") : text("summary.none")}`, "info");
						const picked = await ctx.ui.select(`${summary}\n${text("summary.pick")}`, labels);
						if (picked === undefined) return;
						if (await ctx.ui.confirm(text("revokeTitle"), picked)) sandbox.revoke(grants[labels.indexOf(picked)].id);
					}
				},
			});
		},
	};
}
