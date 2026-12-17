import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionCommandContext, InlineExtension, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { CatalogBundle } from "./locale-catalog.js";
import { formatCount, formatDuration } from "./session-evidence.js";
import { measureTrace, modelLabel, REVIEW_USAGE, type SessionMetrics } from "./session-metrics.js";
import { composeReport, type Harness, measurementTables, reportHeader } from "./session-report.js";
import {
	admitTrace,
	readSession,
	reviewSession,
	statsDescription,
	statsParameters,
	workspaceCommits,
} from "./session-review.js";
import {
	type ReviewNotice,
	type ReviewProgress,
	renderReviewProgress,
	reviewNoticeComponent,
} from "./session-review-view.js";
import { type SessionTrace, selectTurns, type TraceSelection, traceSession } from "./session-trace.js";
import type { SideContextFilter } from "./side-context.js";
import type { AgentRun } from "./subagents/manager.js";
import { sanitizeTerminalText } from "./terminal-layout.js";

/** A transcript entry the user sees and the model does not. */
const REPORT_ENTRY = "jouzu-analysis-report";

/** Print mode sends console output to stderr. A requested report is the command's result, so it goes to stdout. */
const print = (text: string) => writeFileSync(1, `${text}\n`);

const modelName = (model: ExtensionCommandContext["model"]): string => model?.name || model?.id || "";

/** A replaced runtime leaves this command's context unusable. */
function sessionChanged(ctx: ExtensionCommandContext, sessionId: string): boolean {
	try {
		return ctx.sessionManager.getSessionId() !== sessionId;
	} catch {
		return true;
	}
}

export interface AnalysisOptions {
	runs: () => AgentRun[];
	/** What is running now. Sessions do not record the version that ran them. */
	harness: () => Harness;
	language?: () => string | undefined;
	filterContext?: SideContextFilter;
}

export function createAnalysisExtension(
	stateDir: string,
	catalog: CatalogBundle,
	{ runs, harness, language, filterContext }: AnalysisOptions,
): InlineExtension {
	const text = (key: string, args?: Record<string, string>) => catalog.format(`jouzu.cli.analyze.${key}`, args);
	const save = async (sessionId: string, extension: "md" | "json", body: (path: string) => string) => {
		const stamp = new Date().toISOString().replaceAll(":", "-");
		const directory = join(stateDir, "analyses");
		const name = sessionId.replace(/[^a-z0-9_-]/gi, "_").slice(0, 60);
		const path = join(directory, `${name}-${stamp}-${randomUUID()}.${extension}`);
		await mkdir(directory, { recursive: true, mode: 0o700 });
		await writeFile(path, `${body(path)}\n`, { flag: "wx", mode: 0o600 });
		return path;
	};
	const filterFor = (sessionId: string) =>
		filterContext && ((messages: Parameters<SideContextFilter>[1]) => filterContext(sessionId, messages));
	const header = (cwd: string) => (metrics: SessionMetrics, note?: string) =>
		reportHeader(metrics, { harness: harness(), cwd, note }, catalog);
	// One review at a time; a session change ends it because its result belongs to that transcript.
	let active: AbortController | undefined;
	return {
		name: "jouzu-analysis",
		factory(pi) {
			pi.registerEntryRenderer<ReviewNotice>(REPORT_ENTRY, (entry, _options, theme) =>
				entry.data ? reviewNoticeComponent(entry.data, theme, catalog) : undefined,
			);
			pi.on("session_shutdown", () => active?.abort());
			pi.registerTool({
				name: "session_stats",
				exposure: "model-only",
				label: text("title"),
				description: `${statsDescription} Use it to answer questions about this session's work or efficiency. The user can run /analyze for a saved review.`,
				parameters: statsParameters as unknown as ToolDefinition["parameters"],
				async execute(_id, params, signal, _update, ctx) {
					const trace = await admitTrace(
						traceSession(ctx.sessionManager.getBranch()),
						filterFor(ctx.sessionManager.getSessionId()),
					);
					const measure = (selection: TraceSelection) => measureTrace(ctx, runs(), trace, selection);
					const commits = await workspaceCommits(trace, ctx.cwd, signal);
					return {
						content: [
							{
								type: "text",
								text: readSession({ trace, measure, cwd: ctx.cwd, commits, header: header(ctx.cwd) }, params),
							},
						],
						details: undefined,
					};
				},
			});

			const review = async (
				ctx: ExtensionCommandContext,
				trace: SessionTrace,
				request: string,
				stop: AbortController,
			) => {
				const { model } = ctx;
				if (!model) throw new Error(text("noModel"));
				// Everything below describes the session at the time of the request, even if work continues.
				const sessionId = ctx.sessionManager.getSessionId();
				const children = runs();
				const measure = (selection: TraceSelection) => measureTrace(ctx, children, trace, selection);
				const started = Date.now();
				const progress: ReviewProgress = {
					model: modelName(model),
					thinking: ctx.thinkingLevel ?? "",
					activity: text("reading"),
					elapsed: "0s",
					steps: "0",
					tokens: "0",
				};
				let timer: ReturnType<typeof setInterval> | undefined;
				if (ctx.mode === "tui")
					ctx.ui.setWidget(
						REPORT_ENTRY,
						(tui, theme) => {
							clearInterval(timer);
							timer = setInterval(() => {
								progress.elapsed = formatDuration(Math.floor((Date.now() - started) / 1000) * 1000).replace(".0s", "s");
								tui.requestRender();
							}, 1000);
							return {
								render: (width: number) => renderReviewProgress(progress, width, theme, catalog),
								invalidate() {},
								dispose: () => clearInterval(timer),
							};
						},
						{ placement: "aboveEditor" },
					);
				let steps = 0;
				const usage = {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				};
				try {
					const result = await reviewSession({
						trace,
						measure,
						model,
						thinkingLevel: ctx.thinkingLevel,
						stream: (selected, context, options) => ctx.modelRegistry.streamSimple(selected, context, options),
						cwd: ctx.cwd,
						header: header(ctx.cwd),
						request: request || text("defaultRequest"),
						language: language?.(),
						filter: filterFor(sessionId),
						signal: stop.signal,
						onActivity: ({ kind, turns }) => {
							progress.activity =
								kind === "writing" ? text("writing") : turns ? text("readingTurns", { turns }) : text("reading");
						},
						onUsage: (next) => {
							for (const key of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const)
								usage[key] += next[key];
							for (const key of ["input", "output", "cacheRead", "cacheWrite", "total"] as const)
								usage.cost[key] += next.cost[key];
							progress.steps = formatCount(++steps);
							progress.tokens = formatCount(usage.totalTokens);
						},
					});
					const metrics = measure(result.selection);
					const body = composeReport(result.report, header(ctx.cwd)(metrics, result.scopeNote));
					const by = text("reviewer", {
						model: `${modelLabel(model.provider, model.id)} · ${ctx.thinkingLevel ?? "off"}`,
						input: formatCount(usage.input + usage.cacheRead + usage.cacheWrite),
						output: formatCount(usage.output),
						elapsed: formatDuration(Date.now() - started),
					});
					const tables = measurementTables(metrics, catalog);
					const path = await save(sessionId, "md", () => `${body}\n\n---\n\n${tables}\n\n${by}`);
					return { report: body, path, detail: text("took", { elapsed: formatDuration(Date.now() - started) }) };
				} finally {
					clearInterval(timer);
					const current = !sessionChanged(ctx, sessionId);
					if (ctx.mode === "tui" && current) ctx.ui.setWidget(REPORT_ENTRY, undefined);
					if (usage.totalTokens && current)
						pi.appendUsage({ kind: REVIEW_USAGE, provider: model.provider, model: model.id, usage });
				}
			};

			pi.registerCommand("analyze", {
				description: text("description"),
				async handler(args, ctx) {
					const request = args.trim();
					const tell = (message: string, level: "info" | "warning" | "error") => {
						if (ctx.mode === "print") console.error(message);
						else ctx.ui.notify(message, level);
					};
					const show = (markdown: string) => {
						if (ctx.mode === "print") print(markdown);
						else if (ctx.mode === "tui")
							pi.appendEntry(REPORT_ENTRY, { state: "complete", markdown } satisfies ReviewNotice);
						else ctx.ui.notify(markdown, "info");
					};
					/** Terminal sessions keep a record of each review; other modes print the message alone. */
					const announce = (notice: ReviewNotice, message?: string) => {
						if (ctx.mode === "tui") pi.appendEntry(REPORT_ENTRY, notice);
						else if (message) tell(message, notice.state === "failed" ? "warning" : "info");
					};
					if (request === "--stop") {
						if (!active) tell(text("notRunning"), "info");
						active?.abort();
						return;
					}
					const json = request === "--json";
					const stats = request === "--stats";
					if (request.startsWith("--") && !json && !stats) {
						tell(text("invalid"), "warning");
						return;
					}
					const trace = traceSession(ctx.sessionManager.getBranch());
					if (!trace.turns) {
						tell(text("empty"), "warning");
						return;
					}
					const sessionId = ctx.sessionManager.getSessionId();
					const local = async () => {
						const report = measureTrace(ctx, runs(), trace, selectTurns(trace));
						const body = `# ${text("title")}\n\n${header(ctx.cwd)(report)}\n\n${measurementTables(report, catalog)}`;
						let path: string | null = null;
						try {
							path = await save(sessionId, json ? "json" : "md", (path) =>
								json ? JSON.stringify({ ...report, harness: harness(), path }) : body,
							);
						} catch {
							tell(text("saveError"), "error");
						}
						if (json) {
							const output = JSON.stringify({ ...report, harness: harness(), path });
							if (ctx.mode === "print") print(output);
							else ctx.ui.notify(output, "info");
						} else
							show(
								[body, path ? text("saved", { path: `\`${sanitizeTerminalText(path)}\`` }) : ""]
									.filter(Boolean)
									.join("\n\n"),
							);
					};
					if (json || stats) return local();
					if (active) {
						tell(text("busy"), "warning");
						return;
					}
					const stop = new AbortController();
					active = stop;
					const by = { model: modelName(ctx.model), thinking: ctx.thinkingLevel };
					announce({ state: "started", ...by, request });
					const work = (async () => {
						try {
							const { report, path, detail } = await review(ctx, trace, request, stop);
							if (stop.signal.aborted || sessionChanged(ctx, sessionId)) return;
							const markdown = `${report}\n\n${text("savedTables", { path: `\`${sanitizeTerminalText(path)}\`` })}`;
							if (ctx.mode === "tui") announce({ state: "complete", ...by, detail, markdown });
							else show(markdown);
						} catch (error) {
							if (stop.signal.aborted) {
								if (!sessionChanged(ctx, sessionId))
									announce({ state: "canceled", detail: text("stopped") }, text("stopped"));
								return;
							}
							const message = error instanceof Error ? error.message : String(error);
							const reason = sanitizeTerminalText(message).slice(0, 300) || text("incomplete");
							const detail = text("fallback", { reason });
							announce({ state: "failed", ...by, detail }, `${text("failed")} · ${detail}`);
							await local();
						} finally {
							if (active === stop) active = undefined;
						}
					})();
					// The terminal stays usable during a review. Other modes end with the command, so they wait.
					if (ctx.mode !== "tui") await work;
				},
			});
		},
	};
}
