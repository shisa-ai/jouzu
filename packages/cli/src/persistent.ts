import type { ExtensionContext, InlineExtension } from "@earendil-works/pi-coding-agent";
import { catalogText, defaultCatalog } from "./cli-messages.js";
import type { CatalogBundle } from "./locale-catalog.js";

const entryType = "jouzu-persistent";
const guidance = [
	`Persistent mode is active. Finish and verify the authorized objective. For open-ended work, inspect the first satisfactory result for weaknesses. Consider what you would do if the user said “keep going”. Take a concrete next step if it would materially improve the result within scope, then reassess. Try a different permitted approach when stuck.`,
	`Answer side questions promptly and resume outstanding work. Follow background work through completion using available dependency waits. Respect review-only requests, limits, approval requirements, pauses and cancellations. Persistence grants no additional permissions.`,
	`Before finishing or marking a goal complete, check each requested outcome against evidence and assess whether any worthwhile improvement remains. Stop when verified and further gains would be negligible, or explain a specific blocker. Do not repeat passing checks or invent work to consume the budget.`,
].join("\n");

type Limits = { durationMs?: number; tokens?: number; rest: string };
type SessionPolicy = { enabled: boolean; deadline?: number; remaining?: number };
type Goal = {
	sessionId: string;
	active: boolean;
	deadline?: number;
	remaining(): number | undefined;
	pause(): Promise<void>;
};

export function parseLimits(input: string): Limits | undefined {
	const limits: Limits = { rest: input.trim() };
	while (limits.rest.startsWith("--")) {
		const match = /^--(time|tokens)(?:=|\s+)(\d+(?:\.\d+)?)([a-z]?)(?=\s|$)/i.exec(limits.rest);
		if (!match) return;
		const [, flag, raw, suffix] = match;
		const unit = suffix.toLowerCase();
		const time = flag.toLowerCase() === "time";
		const scale: Record<string, number> = time ? { s: 1000, m: 60000, h: 3600000 } : { "": 1, k: 1000, m: 1000000 };
		// Scale decimal digits exactly: 1.001s must yield 1001 whole milliseconds.
		const [whole, decimals = ""] = raw.split(".");
		const fraction = decimals.replace(/0+$/, "");
		if (!scale[unit] || fraction.length > 9 || !Number.isSafeInteger(Number(whole))) return;
		const numerator = BigInt(whole + fraction) * BigInt(scale[unit]);
		const divisor = 10n ** BigInt(fraction.length);
		if (numerator % divisor !== 0n) return;
		const value = Number(numerator / divisor);
		const key = time ? "durationMs" : "tokens";
		if (limits[key] !== undefined || !Number.isSafeInteger(value) || value < 1 || (time && value > 2147483647)) return;
		limits[key] = value;
		limits.rest = limits.rest.slice(match[0].length).trimStart();
	}
	return limits;
}

function restored(ctx: ExtensionContext): SessionPolicy {
	const entry = ctx.sessionManager
		.getBranch()
		.slice()
		.reverse()
		.find((row) => row.type === "custom" && row.customType === entryType);
	if (entry?.type === "custom") {
		const policy = entry.data as SessionPolicy | undefined;
		if (
			policy?.enabled === true &&
			(policy.deadline === undefined || policy.deadline > Date.now()) &&
			(policy.remaining === undefined || policy.remaining > 0)
		)
			return { ...policy };
	}
	return { enabled: false };
}

export function createPersistentExtension(catalog: CatalogBundle = defaultCatalog()): InlineExtension {
	return {
		name: entryType,
		factory(pi) {
			let session: SessionPolicy = { enabled: false };
			let goal: Goal | undefined;
			let ctx: ExtensionContext | undefined;
			let timer: ReturnType<typeof setTimeout> | undefined;
			let working = false;
			let charge = false;
			let goalUsage = 0;
			const text = (key: string, args?: Record<string, string>) =>
				catalogText(catalog, `jouzu.cli.persistent.${key}`, args);
			const deadline = (value?: number) => (value === undefined ? text("unlimited") : new Date(value).toISOString());
			const save = (next: SessionPolicy) => {
				session = next;
				pi.appendEntry(entryType, { ...session });
			};
			const activeGoal = () =>
				goal?.sessionId === ctx?.sessionManager.getSessionId() && goal?.active ? goal : undefined;
			const status = () => {
				const lines = [
					session.enabled
						? text("on", {
								deadline: deadline(session.deadline),
								tokens: session.remaining?.toString() ?? text("unlimited"),
							})
						: text("off"),
				];
				const current = activeGoal();
				if (current) lines.push(text("goal", { deadline: deadline(current.deadline) }));
				return lines.join("\n");
			};
			const sync = () => {
				clearTimeout(timer);
				if (!ctx) return;
				const current = activeGoal();
				ctx.ui.setStatus(entryType, session.enabled || current ? "/persistent" : undefined);
				const end = Math.min(session.deadline ?? Infinity, current?.deadline ?? Infinity);
				if (Number.isFinite(end)) timer = setTimeout(expire, Math.max(0, end - Date.now())).unref();
			};
			function expire() {
				if (!ctx) return;
				const current = activeGoal();
				const sessionDone =
					session.enabled && ((session.deadline ?? Infinity) <= Date.now() || session.remaining === 0);
				const goalDone = current && (current.deadline ?? Infinity) <= Date.now();
				if (sessionDone) save({ enabled: false });
				if (goalDone) {
					goal = undefined;
					const owner = ctx;
					void current.pause().catch((error: unknown) => owner.ui.notify(String(error), "error"));
				}
				if (sessionDone || goalDone) {
					ctx.ui.notify(text("expired"), "warning");
					if (working && (goalDone || (charge && !current))) ctx.abort();
				}
				sync();
			}
			pi.events.on("jouzu:persistent-goal-options", (data) => {
				const options = data as { args: string; persistence?: { durationMs?: number }; error?: string };
				const limits = parseLimits(options.args.trim().slice("--persistent".length));
				if (!limits?.rest || /(?:^|\s)--(?:time|tokens|persistent)(?:[=\s]|$)/.test(limits.rest)) {
					options.error = "Use /goal --persistent [--time 2h] [--tokens 50k] <objective>.";
					return;
				}
				options.persistence = { durationMs: limits.durationMs };
				options.args = limits.tokens ? ["--tokens", limits.tokens, limits.rest].join(" ") : limits.rest;
			});
			pi.events.on("jouzu:persistent-goal", (data) => {
				goal = data as Goal;
				sync();
			});
			pi.registerCommand("persistent", {
				description: catalogText(catalog, "jouzu.cli.session.slash.persistent"),
				async handler(args, context) {
					ctx = context;
					const raw = args.trim();
					const limits = /^on(?:\s|$)/.test(raw) ? parseLimits(raw.slice(2)) : undefined;
					if (limits && !limits.rest) {
						save({
							enabled: true,
							deadline: limits.durationMs ? Date.now() + limits.durationMs : undefined,
							remaining: limits.tokens,
						});
					} else if (raw === "off") save({ enabled: false });
					else if (raw && raw !== "status") {
						context.ui.notify(text("usage"), "warning");
						return;
					}
					sync();
					if (context.mode === "print") console.log(status());
					else context.ui.notify(status(), "info");
				},
			});
			const restore = (context: ExtensionContext) => {
				ctx = context;
				working = charge = false;
				session = restored(context);
				sync();
			};
			pi.on("session_start", (_, context) => restore(context));
			pi.on("session_tree", (_, context) => restore(context));
			pi.on("session_shutdown", () => {
				clearTimeout(timer);
				ctx?.ui.setStatus(entryType, undefined);
				ctx = goal = undefined;
			});
			pi.on("before_agent_start", (event, context) => {
				ctx = context;
				expire();
				const current = activeGoal();
				const options = event.systemPromptOptions;
				goalUsage = 0;
				charge = session.enabled && !current;
				if ((!charge && !current) || options.customPrompt || options.forceSystemPrompt !== undefined) return;
				const budget = [
					`Deadline: ${deadline(current ? current.deadline : session.deadline)}.`,
					`Remaining tokens: ${(current ? current.remaining() : session.remaining) ?? "unlimited"}.`,
				]
					.filter(Boolean)
					.join(" ");
				options.appendSystemPrompt = [
					options.appendSystemPrompt,
					`<persistent_mode>\n${guidance}\n${budget}\n</persistent_mode>`,
				]
					.filter(Boolean)
					.join("\n\n");
			});
			pi.on("agent_start", (_, context) => {
				ctx = context;
				working = true;
			});
			pi.on("agent_end", () => {
				working = false;
			});
			pi.on("turn_end", ({ message }, context) => {
				ctx = context;
				if (message.role !== "assistant") return;
				const { input, output } = message.usage;
				const current = activeGoal();
				if (current) {
					// Multiloop commits usage and pauses exhausted goals at agent_end. Stop the
					// tool loop here so it cannot spend another request before that accounting.
					goalUsage += input + output;
					if (message.stopReason === "toolUse" && goalUsage >= (current.remaining() ?? Infinity)) context.abort();
					return;
				}
				if (!charge || !session.enabled || session.remaining === undefined) return;
				save({ ...session, remaining: Math.max(0, session.remaining - input - output) });
				if (!session.remaining && message.stopReason !== "toolUse") working = false;
				expire();
			});
		},
	};
}
