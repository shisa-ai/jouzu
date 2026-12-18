import { randomUUID } from "node:crypto";
import { createBashToolDefinition, type InlineExtension, resolveToCwd } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { catalogText, defaultCatalog } from "./cli-messages.js";

export function bashLimits(env: NodeJS.ProcessEnv = process.env) {
	const seconds = (key: string, fallback: number) => {
		const value = env[key]?.trim();
		if (!value) return fallback;
		const n = Number(value);
		if (!Number.isFinite(n) || n < 0 || n * 1000 > 2147483647)
			throw new Error(`${key} must be between 0 and 2147483.647 seconds.`);
		return n;
	};
	return {
		foreground: seconds("JOUZU_BASH_FOREGROUND_SECONDS", 120),
		quiet: seconds("JOUZU_BASH_QUIET_SECONDS", 600),
		hard: seconds("JOUZU_BASH_MAX_SECONDS", 0),
	};
}

type Job = { controller: AbortController; tail: string; done: Promise<void> };

export function createBashJobs(limits = bashLimits(), catalog = defaultCatalog()): InlineExtension {
	return {
		name: "jouzu-bash-jobs",
		factory(pi) {
			const jobs = new Map<string, Job>();
			const notify = (content: string) =>
				pi.sendMessage(
					{ customType: "jouzu-bash-job", content, display: true },
					{ triggerTurn: true, deliverAs: "followUp" },
				);
			pi.on("session_shutdown", async () => {
				const active = [...jobs.values()];
				jobs.clear();
				for (const job of active) job.controller.abort();
				await Promise.all(active.map((job) => job.done));
			});
			pi.on("session_start", (_event, ctx) => {
				if (!limits.foreground && !limits.hard) return;
				if (!pi.getAllTools().some((tool) => tool.name === "bash" && tool.sourceInfo.path === "builtin:bash")) return;
				const settings = pi.getSettings();
				const base = createBashToolDefinition(ctx.cwd, {
					shellPath: settings.shellPath ? resolveToCwd(settings.shellPath, ctx.cwd) : undefined,
					commandPrefix: settings.shellCommandPrefix,
				});
				const canManage = limits.foreground > 0 && !pi.getAllTools().some((tool) => tool.name === "bash_job");
				if (canManage && pi.getActiveTools().includes("bash"))
					pi.registerTool({
						name: "bash_job",
						label: catalogText(catalog, "jouzu.cli.tool.bashJob.label"),
						description: "List running auto-backgrounded Bash commands, inspect output or stop one by id.",
						parameters: Type.Object({
							action: Type.Union([Type.Literal("list"), Type.Literal("log"), Type.Literal("stop")]),
							id: Type.Optional(Type.String()),
						}),
						async execute(_call, { action, id }) {
							const text = (value: string) => ({
								content: [{ type: "text" as const, text: value }],
								details: undefined,
							});
							if (action === "list") return text([...jobs.keys()].join("\n") || "No running Bash jobs.");
							const job = id && jobs.get(id);
							if (!job) throw Error("Unknown Bash job. Use list to see running jobs.");
							if (action === "stop") {
								job.controller.abort();
								await job.done;
								return text(`Stopped ${id}.`);
							}
							return text(job.tail || "(no output)");
						},
					});
				const foreground = canManage && pi.getActiveTools().includes("bash_job") ? limits.foreground : 0;
				if (!foreground && !limits.hard) return;
				pi.registerTool({
					...base,
					defaultActive: false,
					outputSchema: undefined,
					description:
						base.description +
						(foreground ? ` After ${foreground}s the command continues as a bash_job. Do not restart it.` : "") +
						(limits.hard ? ` Hard limit: ${limits.hard}s.` : ""),
					parameters: Type.Object({
						command: base.parameters.properties.command,
						timeout: Type.Optional(Type.Number({ description: "Hard timeout in seconds" })),
					}),
					async execute(call, input, signal, update, context) {
						const timeout = limits.hard ? Math.min(input.timeout ?? limits.hard, limits.hard) : input.timeout;
						const args = { ...input, timeout };
						if (!foreground || (timeout !== undefined && timeout <= foreground))
							return base.execute(call, args, signal, update, context);
						// Pi owns the process and its hard deadline. Forward turn cancellation only
						// until handoff, then let stop and session shutdown own cancellation.
						const controller = new AbortController();
						const abort = () => controller.abort();
						if (signal?.aborted) abort();
						else signal?.addEventListener("abort", abort, { once: true });
						const job: Job = { controller, tail: "", done: Promise.resolve() };
						let detached = false;
						let latestDetails: import("@earendil-works/pi-coding-agent").BashToolDetails | undefined;
						let lastOutput = performance.now();
						let quietTimer: NodeJS.Timeout | undefined;
						const running = base.execute(
							call,
							args,
							controller.signal,
							(partial) => {
								lastOutput = performance.now();
								latestDetails = partial.details;
								job.tail = partial.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
								if (!detached) update?.(partial);
							},
							context,
						);
						let timer: NodeJS.Timeout | undefined;
						const deadline = new Promise<undefined>((resolve) => {
							timer = setTimeout(() => resolve(undefined), foreground * 1000);
						});
						try {
							const result = await Promise.race([running, deadline]);
							if (result) return result;
							if (controller.signal.aborted) return await running;
						} finally {
							clearTimeout(timer);
							signal?.removeEventListener("abort", abort);
						}
						detached = true;
						const id = `bash-${randomUUID()}`;
						jobs.set(id, job);
						const remind = () => {
							if (!jobs.has(id) || controller.signal.aborted) return;
							const remaining = limits.quiet * 1000 - (performance.now() - lastOutput);
							if (remaining > 0) {
								quietTimer = setTimeout(remind, Math.ceil(remaining));
								return;
							}
							notify(
								`${id} has produced no output for ${limits.quiet}s. Inspect it with bash_job and stop it if stuck.`,
							);
						};
						if (limits.quiet) remind();
						const finish = (text: string) => {
							clearTimeout(quietTimer);
							if (jobs.delete(id)) notify(`${id} finished.\n${text}`);
						};
						job.done = running.then(
							(result) => finish(result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n")),
							(error) => finish(error instanceof Error ? error.message : String(error)),
						);
						return {
							content: [
								{
									type: "text",
									text: `${job.tail}\nStill running after ${foreground}s as ${id}. Use bash_job to inspect or stop it. You will be notified on completion. Do not restart it.`,
								},
							],
							details: { jobId: id, ...latestDetails },
						};
					},
				});
			});
		},
	};
}
