import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { providerLabel } from "./session-status.js";
import {
	entryTime,
	flowDeliveries,
	goalObjective,
	type SessionTrace,
	type TimeCategory,
	type TraceSelection,
	timeline,
} from "./session-trace.js";
import { createSessionStatusSnapshot } from "./session-ui/index.js";
import type { AgentRun } from "./subagents/manager.js";
import { sanitizeTerminalText } from "./terminal-layout.js";

const valid = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
const count = (n: unknown) => (valid(n) ? n : 0);
const label = (s: unknown) => (typeof s === "string" ? sanitizeTerminalText(s.slice(0, 160)) : "—");
function modelRow(provider: string, model: string, thinking: string) {
	return {
		provider,
		model,
		thinking,
		turns: 0,
		timed: 0,
		ms: 0,
		input: 0,
		cacheRead: 0,
		cacheWrite: 0,
		output: 0,
		reasoning: 0,
		reasoningRecords: 0,
		errors: 0,
		persistent: 0,
	};
}
function toolRow(name: string) {
	return { name, calls: 0, results: 0, errors: 0, timed: 0, ms: 0 };
}
function phase(prompt: number, firstTurn: number) {
	return {
		prompt,
		firstTurn,
		turns: 0,
		modelMs: 0,
		toolMs: 0,
		timedTurns: 0,
		timedTools: 0,
		output: 0,
		calls: 0,
		errors: 0,
	};
}
/** Provider keys from a catalog are encoded; show the name a person configured. */
export const modelLabel = (provider: unknown, model: unknown) => `${providerLabel(label(provider))}/${label(model)}`;

/** Usage recorded for a review belongs to the session total, not to the work it reviewed. */
export const REVIEW_USAGE = "session_review";

const COST_KINDS = ["input", "cacheRead", "cacheWrite", "output"] as const;

/** What each kind of token cost. Null when no price was recorded or the parts do not explain the total. */
function costByKind(entries: readonly SessionEntry[]) {
	const rows = COST_KINDS.map((kind) => ({ kind, tokens: 0, cost: 0 }));
	let total = 0;
	for (const entry of entries) {
		const usage = entry.type === "message" ? ("usage" in entry.message ? entry.message.usage : undefined) : undefined;
		const recorded =
			usage ??
			(entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "usage"
				? entry.usage
				: undefined);
		if (!recorded?.cost || !count(recorded.cost.total)) continue;
		total += count(recorded.cost.total);
		for (const row of rows) {
			row.tokens += count(recorded[row.kind]);
			row.cost += count(recorded.cost[row.kind]);
		}
	}
	const explained = rows.reduce((sum, row) => sum + row.cost, 0);
	return total > 0 && Math.abs(explained - total) <= total * 0.01 ? rows.filter((row) => row.tokens) : null;
}

/** Measure selected turns of a trace. */
export function measureTrace(ctx: ExtensionContext, runs: AgentRun[], trace: SessionTrace, selection: TraceSelection) {
	const selected = trace.entries.filter((item) => selection.includes(item));
	const entries = selected.flatMap(({ entry }) =>
		entry.type === "usage" && entry.kind === REVIEW_USAGE ? [] : [entry],
	);
	const sessionId = ctx.sessionManager.getSessionId();
	const usage = createSessionStatusSnapshot({
		cwd: ctx.cwd,
		model: undefined,
		scopedModels: [],
		isIdle: () => true,
		getContextUsage: () => undefined,
		sessionManager: Object.create(ctx.sessionManager, { getBranch: { value: () => entries } }),
	} as unknown as ExtensionContext).usage.value;
	const budget: Record<TimeCategory, number> = {
		model: 0,
		tool: 0,
		user: 0,
		failure: 0,
		wake: 0,
		compaction: 0,
		other: 0,
	};
	// The longest single step, apart from waiting for the user, usually explains a slow session.
	let longest: { turn: number; ms: number; category: TimeCategory; tool: string | null } | null = null;
	const gaps = timeline(trace, selection);
	for (const gap of gaps) {
		budget[gap.category] += gap.ms;
		if (gap.category === "user" || gap.ms <= (longest?.ms ?? 0)) continue;
		const { entry } = trace.entries[gap.index];
		const tool = entry.type === "message" && entry.message.role === "toolResult" ? label(entry.message.toolName) : null;
		longest = { turn: gap.turn, ms: gap.ms, category: gap.category, tool };
	}
	const times = selected.flatMap(({ entry }) =>
		entry.type === "message" && entry.message.role !== "system" ? (entryTime(entry) ?? []) : [],
	);
	const wallMs = Object.values(budget).reduce((total, ms) => total + ms, 0);
	const models = new Map<string, ReturnType<typeof modelRow>>();
	const tools = new Map<string, ReturnType<typeof toolRow>>();
	const tool = (name: string) => {
		let row = tools.get(name);
		if (!row) {
			row = toolRow(name);
			tools.set(name, row);
		}
		return row;
	};
	const flow: Record<string, number> = {};
	const loops: { kind: string; mode: string; outcome: string; steps: number; turns: number | null }[] = [];
	const actions = new Map<string, number>();
	const durations: number[] = [];
	const slowest: { turn: number; prompt: number; model: string; ms: number; output: number | null; tools: string[] }[] =
		[];
	const phases = new Map<number, ReturnType<typeof phase>>();
	let persistent = false,
		thinking = "—",
		prompts = 0,
		turns = 0,
		persistentTurns = 0,
		compactions = 0,
		modelMs = 0,
		toolMs = 0,
		peakPrompt = 0,
		timedOutput = 0,
		outputMs = 0;
	for (const item of trace.entries) {
		const { entry, turn } = item;
		if (entry.type === "thinking_level_change") thinking = label(entry.thinkingLevel);
		if (entry.type === "custom" && entry.customType === "jouzu-persistent")
			persistent = (entry.data as { enabled?: boolean } | undefined)?.enabled === true;
		// Settings carry into later turns, so read them before dropping unselected entries.
		if (!selection.includes(item)) continue;
		if (entry.type === "custom") {
			if (entry.customType === "multiloop-run-summary") {
				const data = entry.data as
					| { kind?: string; mode?: string; outcome?: string; steps?: number; accounting?: { turns?: number } }
					| undefined;
				if (data)
					loops.push({
						kind: label(data.kind),
						mode: label(data.mode),
						outcome: label(data.outcome),
						steps: count(data.steps),
						turns: valid(data.accounting?.turns) ? data.accounting.turns : null,
					});
			}
		}
		if (entry.type === "compaction") compactions++;
		for (const { kind } of flowDeliveries(entry)) flow[kind] = (flow[kind] ?? 0) + 1;
		if (entry.type !== "message" && goalObjective(entry) === undefined) continue;
		const current = phases.get(item.prompt) ?? phase(item.prompt, turn);
		phases.set(item.prompt, current);
		if (entry.type !== "message") {
			prompts++;
			continue;
		}
		const m = entry.message;
		if (m.role === "user") prompts++;
		if (m.role === "toolResult") {
			const row = tool(label(m.toolName));
			row.results++;
			if (m.isError) {
				row.errors++;
				current.errors++;
			}
			if (valid(m.durationMs)) {
				row.timed++;
				row.ms += m.durationMs;
				toolMs += m.durationMs;
				current.timedTools++;
				current.toolMs += m.durationMs;
			}
		}
		if (m.role !== "assistant") continue;
		turns++;
		current.turns++;
		const level = label(m.thinkingLevel ?? thinking);
		const key = JSON.stringify([m.provider, m.model, level]);
		const row = models.get(key) ?? modelRow(label(m.provider), label(m.model), level);
		models.set(key, row);
		row.turns++;
		if (persistent) {
			persistentTurns++;
			row.persistent++;
		}
		if (m.stopReason === "error" || m.stopReason === "aborted") {
			row.errors++;
			current.errors++;
		}
		if (valid(m.durationMs)) {
			durations.push(m.durationMs);
			row.timed++;
			row.ms += m.durationMs;
			modelMs += m.durationMs;
			current.timedTurns++;
			current.modelMs += m.durationMs;
			if (slowest.length < 5 || m.durationMs > slowest[4].ms) {
				slowest.push({
					turn,
					prompt: item.prompt,
					model: row.model,
					ms: m.durationMs,
					output: valid(m.usage?.output) ? m.usage.output : null,
					tools: m.content.flatMap((p) => (p.type === "toolCall" ? [label(p.name)] : [])).slice(0, 5),
				});
				slowest.sort((a, b) => b.ms - a.ms);
				if (slowest.length > 5) slowest.pop();
			}
			if (valid(m.usage?.output) && m.durationMs > 0) {
				timedOutput += m.usage.output;
				outputMs += m.durationMs;
			}
		}
		const u = m.usage;
		if (u) {
			for (const field of ["input", "cacheRead", "cacheWrite", "output", "reasoning"] as const)
				row[field] += count(u[field]);
			if (valid(u.reasoning)) row.reasoningRecords++;
			current.output += count(u.output);
			if ([u.input, u.cacheRead, u.cacheWrite].every(valid))
				peakPrompt = Math.max(peakPrompt, u.input + u.cacheRead + u.cacheWrite);
		}
		for (const part of m.content) {
			if (part.type !== "toolCall") continue;
			const name = label(part.name);
			tool(name).calls++;
			current.calls++;
			const args = part.arguments;
			const action =
				name === "TaskUpdate"
					? args?.status
					: name === "subagent"
						? args?.op
						: name === "bg_task"
							? args?.action
							: undefined;
			if (
				typeof action === "string" &&
				/^(pending|in_progress|completed|deleted|launch|resume|read|steer|stop|trace|list|roles|acknowledge|spawn|log|clear)$/.test(
					action,
				)
			) {
				const id = `${name}.${action}`;
				actions.set(id, (actions.get(id) ?? 0) + 1);
			}
		}
	}
	durations.sort((a, b) => a - b);
	const ids = new Set(entries.map((e) => e.id));
	const children = runs
		.filter((r) => !r.purpose && r.parentSessionId === sessionId && r.parentEntryId && ids.has(r.parentEntryId))
		.map((r) => ({
			role: label(r.role.id),
			model: label(r.model.id),
			status: label(r.status),
			resumed: !!r.previousRunId,
			input: r.usage.input + r.usage.cacheRead + r.usage.cacheWrite,
			output: r.usage.output,
		}));
	return {
		version: 1,
		sessionId: label(sessionId),
		through: label(entries.at(-1)?.id),
		scope: {
			turns: selection.turns ?? null,
			exclude: selection.exclude ?? null,
			firstTurn: selected.find((item) => item.entry.type === "message")?.turn ?? null,
			lastTurn: selected.filter((item) => item.entry.type === "message").at(-1)?.turn ?? null,
			sessionTurns: trace.turns,
		},
		prompts,
		turns,
		persistentTurns,
		compactions,
		startedAt: gaps.length ? Math.min(times[0] ?? gaps[0].start, gaps[0].start) : (times[0] ?? null),
		endedAt: times.at(-1) ?? null,
		wallMs: turns ? wallMs : null,
		longest,
		timeBudget: budget,
		modelMs,
		toolMs,
		slowest,
		timedTurns: durations.length,
		p50Ms: durations[Math.ceil(durations.length * 0.5) - 1] ?? null,
		p90Ms: durations[Math.ceil(durations.length * 0.9) - 1] ?? null,
		outputPerSecond: outputMs ? Math.round((timedOutput * 10000) / outputMs) / 10 : null,
		peakPrompt,
		usage,
		costs: costByKind(entries),
		models: [...models.values()],
		tools: [...tools.values()].sort((a, b) => b.ms - a.ms || b.calls - a.calls),
		actions: Object.fromEntries(actions),
		loops,
		flow,
		children,
		phases: [...phases.values()].filter((p) => p.turns || p.calls || p.toolMs || p.prompt),
	};
}
export type SessionMetrics = ReturnType<typeof measureTrace>;
