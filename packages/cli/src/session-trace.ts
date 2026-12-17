import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export interface TraceEntry {
	entry: SessionEntry;
	/** The assistant turn this entry belongs to; input belongs to the turn it starts. */
	turn: number;
	/** The request being worked on, counting from 1. Zero is anything before the first request. */
	prompt: number;
}

export interface SessionTrace {
	entries: TraceEntry[];
	turns: number;
}

type TurnRange = readonly [from: number, through: number];
export interface TraceSelection {
	includes(entry: TraceEntry): boolean;
	/** The caller's ranges, normalized, or undefined when the whole branch was selected. */
	turns?: string;
	exclude?: string;
}

export function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.flatMap((part) => (part?.type === "text" ? [String(part.text)] : [])).join("\n");
}

/** Flow deliveries in a custom message. Plain text and unknown kinds are not deliveries. */
export function flowDeliveries(entry: SessionEntry): { kind: string; content: string }[] {
	if (entry.type !== "custom_message" || entry.customType !== "jouzu-flow") return [];
	const parts = typeof entry.content === "string" ? [{ type: "text", text: entry.content }] : entry.content;
	return parts.flatMap((part) => {
		if (part.type !== "text" || !("text" in part)) return [];
		try {
			const frame = JSON.parse(part.text);
			if (frame?.flowInput?.[0] !== "jouzu-flow") return [];
			if (!["user", "work", "result", "wait", "alert"].includes(frame.kind)) return [];
			return [
				{
					kind: String(frame.kind),
					content: typeof frame.content === "string" ? frame.content : JSON.stringify(frame.content ?? ""),
				},
			];
		} catch {
			return [];
		}
	});
}

/** The objective of a goal the user started. A goal replaces the user message that would start the work. */
export function goalObjective(entry: SessionEntry): string | undefined {
	for (const { kind, content } of flowDeliveries(entry)) {
		if (kind !== "work" || !content.startsWith("Quick goal started")) continue;
		return /<untrusted_objective>\s*([\s\S]*?)\s*<\/untrusted_objective>/.exec(content)?.[1] ?? "";
	}
	return undefined;
}

/** Number the turns and requests on a branch. Numbers stay stable as the branch grows. */
export function traceSession(branch: readonly SessionEntry[]): SessionTrace {
	const entries: TraceEntry[] = [];
	const callTurns = new Map<string, number>();
	let turns = 0,
		prompt = 0;
	for (const entry of branch) {
		let turn = turns + 1;
		// End-of-run cards describe the preceding work, not the next request.
		if (entry.type === "custom" && entry.customType === "multiloop-run-summary") turn = Math.max(1, turns);
		if (entry.type === "message") {
			const message = entry.message;
			if (message.role === "user") prompt++;
			else if (message.role === "assistant") {
				turns++;
				for (const part of message.content) if (part.type === "toolCall") callTurns.set(part.id, turns);
			} else if (message.role === "toolResult") turn = callTurns.get(message.toolCallId) ?? Math.max(1, turns);
		} else if (goalObjective(entry) !== undefined) prompt++;
		entries.push({ entry, turn, prompt });
	}
	return { entries, turns };
}

function parseRanges(value: string, turns: number): TurnRange[] {
	return value.split(",").map((part) => {
		const match = /^\s*T?(\d+)?\s*(-)?\s*T?(\d+)?\s*$/i.exec(part);
		if (!match || (!match[1] && !match[3]) || (match[1] && match[3] && !match[2])) {
			throw new Error(`Invalid turn range "${part.trim()}". Use "12", "1-40", "163-" or a comma-separated list.`);
		}
		const from = match[1] ? Number(match[1]) : 1;
		const through = match[3] ? Number(match[3]) : match[2] ? Number.POSITIVE_INFINITY : from;
		if (from < 1 || through < from || from > turns || (match[3] && through > turns)) {
			throw new Error(`Turn range "${part.trim()}" is outside this session's turns 1-${turns}.`);
		}
		return [from, through] as const;
	});
}

/** Select turns by range. With no ranges, select the whole branch. */
export function selectTurns(trace: SessionTrace, turns?: string | null, exclude?: string | null): TraceSelection {
	const include = turns?.trim() ? parseRanges(turns, trace.turns) : undefined;
	const omit = exclude?.trim() ? parseRanges(exclude, trace.turns) : [];
	const within = (ranges: TurnRange[], turn: number) => ranges.some(([from, to]) => turn >= from && turn <= to);
	const normalize = (ranges: TurnRange[]) =>
		ranges.map(([from, to]) => (from === to ? `${from}` : `${from}-${Number.isFinite(to) ? to : ""}`)).join(", ");
	const selection: TraceSelection = {
		includes: ({ turn }) => (!include || within(include, turn)) && !within(omit, turn),
		...(include ? { turns: normalize(include) } : {}),
		...(omit.length ? { exclude: normalize(omit) } : {}),
	};
	if ((include || omit.length) && !trace.entries.some((e) => e.entry.type === "message" && selection.includes(e)))
		throw new Error("That selection leaves no turns to measure.");
	return selection;
}

/** Where elapsed time went. Every interval between two selected messages belongs to one category. */
export type TimeCategory = "model" | "tool" | "user" | "failure" | "wake" | "compaction" | "other";
export interface TraceGap {
	category: TimeCategory;
	ms: number;
	start: number;
	turn: number;
	index: number;
}

/** Messages that resume work on their own. Other custom messages are notices. */
const WAKES = new Set<string | undefined>(["jouzu-flow", "jouzu-subagent-result", "kendex-background-tasks:event"]);
const MAX_COMPACTION_MS = 120_000;
const customType = (entry: SessionEntry) => (entry.type === "custom_message" ? entry.customType : undefined);

export function entryTime(entry: SessionEntry): number | undefined {
	const at = Date.parse(entry.timestamp);
	return Number.isFinite(at) ? at : undefined;
}

/**
 * Split elapsed time by what ended each interval. Entries are appended when they finish, so an
 * interval ending in a response is model time. Time beyond a recorded duration is kept apart:
 * it covers approvals, retries and queueing. Intervals that cross an excluded turn are dropped.
 */
export function timeline(trace: SessionTrace, selection: TraceSelection): TraceGap[] {
	const gaps: TraceGap[] = [];
	// Calls requested together run in parallel and are recorded in request order, so the interval
	// before the first result belongs to the slowest call of the turn.
	const slowest = new Map<number, { index: number; ms: number }>();
	for (const [index, { entry, turn }] of trace.entries.entries()) {
		if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
		const ms = entry.message.durationMs ?? 0;
		if (ms > (slowest.get(turn)?.ms ?? -1)) slowest.set(turn, { index, ms });
	}
	let previous: { at: number; included: boolean; failed: boolean } | undefined;
	for (const [index, item] of trace.entries.entries()) {
		const { entry, turn } = item;
		const message = entry.type === "message" ? entry.message : undefined;
		// Bookkeeping entries carry no activity and would split a wait into misleading pieces.
		if (!(message && message.role !== "system") && entry.type !== "compaction" && !WAKES.has(customType(entry)))
			continue;
		const at = entryTime(entry);
		if (at === undefined) continue;
		// Compaction often runs when the user returns, so a long wait before it belongs to what comes next.
		if (entry.type === "compaction" && previous && at - previous.at > MAX_COMPACTION_MS) continue;
		const included = selection.includes(item);
		if (included && !previous?.included && message?.role === "assistant") {
			// The first response of a slice still did work. Do not charge the delay since
			// the excluded entry. Older responses may only have a request timestamp.
			const recorded = message.durationMs ?? (message.timestamp > 0 ? at - message.timestamp : 0);
			const ms = previous ? Math.min(at - previous.at, recorded) : recorded;
			if (Number.isFinite(ms) && ms > 0) gaps.push({ category: "model", ms, start: at - ms, turn, index });
		} else if (previous?.included && included && at > previous.at) {
			const ms = at - previous.at;
			const longest = message?.role === "toolResult" ? slowest.get(turn) : undefined;
			const push = (category: TimeCategory, size: number, start: number) =>
				size > 0 && gaps.push({ category, ms: size, start, turn, index: longest?.index ?? index });
			if (message?.role === "assistant" || message?.role === "toolResult") {
				const recorded = message.durationMs === undefined ? undefined : (longest?.ms ?? message.durationMs);
				const active = typeof recorded === "number" && recorded >= 0 ? Math.min(ms, recorded) : ms;
				const rest = ms - active;
				push(previous.failed && message.role === "assistant" ? "failure" : "other", rest, previous.at);
				push(message.role === "assistant" ? "model" : "tool", ms - rest, previous.at + rest);
			} else if (entry.type === "compaction") push("compaction", ms, previous.at);
			else if (message?.role === "user" || goalObjective(entry) !== undefined) push("user", ms, previous.at);
			else if (previous.failed) push("failure", ms, previous.at);
			else push("wake", ms, previous.at);
		}
		previous = { at, included, failed: message?.role === "assistant" && message.stopReason === "error" };
	}
	return gaps;
}
