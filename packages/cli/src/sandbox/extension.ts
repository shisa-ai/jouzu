import { closeSync, openSync, readSync, realpathSync } from "node:fs";
import type { ExtensionContext, InlineExtension } from "@earendil-works/pi-coding-agent";
import { catalogText } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import type { JouzuPaths } from "../paths.js";
import { type ApprovalAnswer, createApprovalDialog, visibleText } from "./approval-dialog.js";
import { approvalModes, isApprovalMode } from "./approval-mode.js";
import type { permissions } from "./permissions.js";
import { loadModels, sandboxTools } from "./pi.js";
import type { Project } from "./project.js";

export const SANDBOX_STATUS = "jouzu-sandbox";

/**
 * Pi options that keep a normal session to the sandbox tools. Pi refuses a call to any tool
 * missing from --tools, so an extension cannot add one.
 */
export function sandboxPiArguments(args: readonly string[], tools: readonly string[]) {
	return ["--tools", tools.join(","), "--no-extensions", "--no-skills", "--no-mcp", "--no-approve", ...args];
}

const refusedFlags = new Set([
	...["--tools", "-t", "--exclude-tools", "-xt", "--no-tools", "-nt", "--no-builtin-tools", "-nbt"],
	...["--extension", "-e", "--skill", "--approve", "-a"],
]);

/** Options that would change which code or tools a session loads. */
export function refusedSandboxFlag(args: readonly string[]) {
	const end = args.indexOf("--");
	return (end < 0 ? args : args.slice(0, end)).find((arg) => refusedFlags.has(arg.split("=", 1)[0]));
}

/** The folder recorded in a saved session, read from the first line only. */
function sessionFolder(file: string) {
	const buffer = Buffer.alloc(65536);
	const descriptor = openSync(file, "r");
	try {
		const length = readSync(descriptor, buffer, 0, buffer.length, 0);
		const [line] = buffer.toString("utf8", 0, length).split("\n", 1);
		const { cwd } = JSON.parse(line) as { cwd?: unknown };
		return typeof cwd === "string" ? cwd : undefined;
	} finally {
		closeSync(descriptor);
	}
}

function sameFolder(folder: string | undefined, root: string) {
	try {
		return folder !== undefined && realpathSync.native(folder) === root;
	} catch {
		return false;
	}
}

/**
 * Bundled extensions that only change the interface, the prompt or the model request. The rest
 * start processes, child agents or background work outside the sandbox, so they are left out.
 */
const interfaceExtensions = new Set([
	"jouzu",
	"jouzu-astra-compatibility",
	"jouzu-fast-mode",
	"jouzu-help",
	"jouzu-image-omission",
	"jouzu-language-contract",
	"jouzu-model-picker",
	"jouzu-models-store-exit",
	"jouzu-persistent",
	"jouzu-plugins",
	"jouzu-responses-tool-schema",
	"jouzu-scrollback",
	"jouzu-session-labels",
	"jouzu-session-ui",
	"jouzu-shisa",
	"jouzu-textguard-review",
	"jouzu-tool-arguments",
	"jouzu-tool-repeat-guard",
	"jouzu-voice",
	"llama.cpp",
]);

/** The sandbox runs last, so its checks see the tools and session every other extension left. */
export function sandboxExtensions(bundled: readonly InlineExtension[], sandbox: InlineExtension): InlineExtension[] {
	const kept = bundled.flatMap((extension) => {
		if (typeof extension === "function" || !interfaceExtensions.has(extension.name)) return [];
		// --no-extensions skips built-ins. Load the local model provider as an ordinary bundled extension.
		return [{ ...extension, builtin: false, replaceable: false }];
	});
	return [...kept, sandbox];
}

/** Host the project profile in Jouzu's normal interface: its tools, questions and commands. */
export function createSandboxExtension(
	view: Project,
	paths: JouzuPaths,
	access: ReturnType<typeof permissions>,
	catalog: CatalogBundle,
): InlineExtension {
	const text = (name: string, args?: Record<string, string | number>) =>
		catalogText(catalog, `jouzu.cli.sandbox.${name}`, args);
	const { tools, jobs } = sandboxTools(view, paths, access, async (ctx) => {
		const modelRuntime = await loadModels(paths);
		return { modelRuntime, model: ctx.model && modelRuntime.getModel(ctx.model.provider, ctx.model.id) };
	});
	const allowed = new Set(access.tools);

	function approve(ctx: ExtensionContext): Parameters<typeof access.setApproval>[0] {
		return async (request, signal) => {
			let stop: (() => void) | undefined;
			const answer = await ctx.ui
				.custom<ApprovalAnswer>(
					(tui, theme, keybindings, done) => {
						stop = () => done({ deny: undefined });
						if (signal.aborted) stop();
						else signal.addEventListener("abort", stop, { once: true });
						return createApprovalDialog({
							request,
							mode: access.mode(),
							draft: ctx.ui.getEditorText().trim() !== "",
							theme,
							keybindings,
							catalog,
							rows: () => tui.terminal.rows,
							requestRender: () => tui.requestRender(),
							done,
						});
					},
					{ blocked: { kind: "permission", message: text(`approval.title.${request.action}`) } },
				)
				.finally(() => {
					if (stop) signal.removeEventListener("abort", stop);
				});
			// Closing the session resolves the dialog without an answer.
			if (!answer) return undefined;
			if ("allow" in answer) return answer.allow;
			if (answer.deny) throw new Error(`SANDBOX_APPROVAL_DECLINED: ${answer.deny}`);
			return undefined;
		};
	}

	return {
		name: SANDBOX_STATUS,
		factory(pi) {
			for (const tool of tools) pi.registerTool(tool);
			let stopped: string | undefined;
			let unsubscribe: (() => void) | undefined;

			const meaning = (mode: string) => text(`mode.${mode.replace("-", ".")}`);
			const describe = (grant: { access: string; scope: string; path: string; active: boolean }) => {
				const label = text(`grant.${grant.access}.${grant.scope}`, { path: visibleText(grant.path) });
				return grant.active ? label : text("grant.inactive", { label });
			};
			/** Say what carried over, so a saved choice never applies unnoticed. */
			async function announce(ctx: ExtensionContext) {
				const lines: string[] = [];
				const mode = access.mode();
				if (access.modeSource() === "saved") lines.push(text("restored.mode", { mode, meaning: meaning(mode) }));
				const saved = (await access.inspectAccess()).filter((grant) => grant.active && grant.scope !== "session");
				if (saved.length && mode !== "deny") lines.push(text("restored.access", { count: saved.length }));
				const { theme } = ctx.ui;
				// Pi dims notices. Cancel that here, so the message stands out from the startup text.
				const bright = (line: string) => `\x1b[22m${theme.bold(theme.fg("accent", line))}`;
				if (lines.length) ctx.ui.notify(lines.map(bright).join("\n"), "info");
			}

			pi.on("session_start", async (event, ctx) => {
				const callable = pi
					.getAllTools()
					.filter((tool) => tool.exposure !== "hidden")
					.map((tool) => tool.name);
				if (callable.length !== allowed.size || callable.some((name) => !allowed.has(name)))
					stopped = text("toolMismatch");
				else if (!sameFolder(ctx.cwd, view.root)) stopped = text("otherFolder", { root: visibleText(view.root) });
				if (stopped) {
					ctx.ui.notify(stopped, "error");
					ctx.shutdown();
					return;
				}
				const show = () => ctx.ui.setStatus(SANDBOX_STATUS, access.mode());
				unsubscribe = access.onMode(show);
				show();
				if (ctx.mode !== "tui") return;
				access.setApproval(approve(ctx));
				if (event.reason !== "reload") await announce(ctx);
			});
			pi.on("session_shutdown", async () => {
				unsubscribe?.();
				access.setApproval(undefined);
				await jobs?.finish();
			});
			pi.on("tool_call", (event) => {
				if (stopped || !allowed.has(event.toolName)) return { block: true, reason: stopped ?? "SANDBOX_TOOL_MISMATCH" };
			});
			pi.on("agent_end", async () => {
				await jobs?.finish();
			});
			// Pi runs "!" commands on the host, outside every sandbox control.
			pi.on("user_bash", () => ({
				result: { output: text("userShell"), exitCode: 1, cancelled: false, truncated: false },
			}));
			pi.on("session_before_switch", (event, ctx) => {
				if (!event.targetSessionFile) return;
				let folder: string | undefined;
				try {
					folder = sessionFolder(event.targetSessionFile);
				} catch {
					// An unreadable session cannot show that it belongs to this project.
				}
				if (sameFolder(folder, view.root)) return;
				ctx.ui.notify(text("otherFolder", { root: visibleText(view.root) }), "warning");
				return { cancel: true };
			});

			pi.registerCommand("mode", {
				description: text("modeCommand"),
				getArgumentCompletions: (prefix) =>
					approvalModes
						.filter((mode) => mode.startsWith(prefix))
						.map((mode) => ({ value: mode, label: mode, description: meaning(mode) })),
				handler: async (args, ctx) => {
					let next: string | undefined = args.trim();
					if (!next) {
						if (ctx.mode !== "tui") return ctx.ui.notify(access.mode(), "info");
						const labels = approvalModes.map(
							(mode) => `${mode === access.mode() ? "* " : "  "}${mode}: ${meaning(mode)}`,
						);
						const picked = await ctx.ui.select(text("modeTitle"), labels);
						if (picked === undefined) return;
						next = approvalModes[labels.indexOf(picked)];
					}
					if (!isApprovalMode(next)) return ctx.ui.notify(text("modeUsage"), "warning");
					await access.setMode(next);
					// The description of "auto" already says that it ends with the session.
					const saved = next === "auto" ? "" : `\n${text("modeSaved")}`;
					ctx.ui.notify(`${next}: ${meaning(next)}${saved}`, "info");
				},
			});
			pi.registerCommand("permissions", {
				description: text("permissionsCommand"),
				handler: async (_args, ctx) => {
					for (;;) {
						const grants = [
							...(await access.inspectAccess()).map((grant) => ({ id: grant.id, grant, label: describe(grant) })),
							...access.rules().map((rule) => ({
								id: rule.id,
								grant: undefined,
								label: text(`grant.version.${rule.active ? "active" : "inactive"}`, {
									path: visibleText(rule.file),
								}),
							})),
						];
						const summary = [
							text("summary.root", { root: visibleText(view.root) }),
							text(`summary.mode.${access.modeSource()}`, { mode: access.mode() }),
							meaning(access.mode()),
							text("summary.shell"),
						].join("\n");
						if (ctx.mode !== "tui" || grants.length === 0) {
							const saved = grants.length ? grants.map((grant) => grant.label).join("\n") : text("summary.none");
							return ctx.ui.notify(`${summary}\n${saved}`, "info");
						}
						// Two grants can read the same, so number them before matching the answer.
						const labels = grants.map((grant, index) => `${index + 1}. ${grant.label}`);
						const picked = await ctx.ui.select(`${summary}\n${text("summary.pick")}`, labels);
						if (picked === undefined) return;
						const { id, grant, label } = grants[labels.indexOf(picked)];
						if (!(await ctx.ui.confirm(text("revokeTitle"), label))) continue;
						access.revoke(id);
						if (!grant || access.mode() === "deny") continue;
						const other = await access.remaining(grant);
						const rule = grants.find((entry) => entry.id === other?.id);
						if (!other) ctx.ui.notify(text(`removed.${grant.access}`), "info");
						else if (rule) ctx.ui.notify(text("removed.rule", { label: rule.label }), "warning");
						else ctx.ui.notify(text("removed.mode", { mode: access.mode() }), "warning");
					}
				},
			});
		},
	};
}
