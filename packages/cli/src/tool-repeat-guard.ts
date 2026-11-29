import { createHash } from "node:crypto";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { catalogText, defaultCatalog } from "./cli-messages.js";
import type { CatalogBundle } from "./locale-catalog.js";

/**
 * Stop a model that keeps issuing the same tool calls.
 *
 * Pi runs tool calls until the model stops asking for them, so a model that repeats itself keeps the
 * turn, and any goal behind it, running without progress. The guard counts whole rounds: one batch of
 * calls repeated, or a cycle of two or three batches. A round counts only when its tools, arguments,
 * and results all match the round before it, so any new information starts the count again. Different
 * arguments are never a repeat, even when they fail the same way: that is a model trying alternatives.
 *
 * Tools whose unchanged repeat cannot help are noted, blocked, then stopped. Shell commands legitimately
 * poll, so they get a suggestion. Other tools are left alone, because some results are receipts that must
 * reach the transcript exactly as the tool wrote them. One limit applies to every tool: a long run of
 * identical rounds that each finish quickly, which a command that waits between checks does not produce.
 */
const STOPPABLE = new Set(["edit", "find", "grep", "ls", "read", "vcc_recall", "write"]);
/** Recall reports the growing entry count, so its results differ while saying nothing new. */
const ARGUMENTS_ONLY = new Set(["vcc_recall"]);
const SHELL = new Set(["bash", "powershell"]);

export const REPEAT_WARN = 3;
export const REPEAT_BLOCK = 5;
export const REPEAT_STOP = 8;
/** Identical rounds that end the turn whatever the tools are. */
export const REPEAT_LIMIT = 50;
/** A batch that takes this long is waiting for something, so it does not count toward the limit. */
export const REPEAT_WAIT_MS = 2000;
const SHELL_WARN_EVERY = 5;
const PERIODS = [1, 2, 3] as const;

interface Batch {
	signature: string;
	tools: string[];
	outcome: (string | undefined)[];
	/** Every call in the batch is a tool the guard may block. */
	stoppable: boolean;
	/** Tool time, without the model's own response time. */
	elapsedMs: number;
}

interface CurrentBatch extends Batch {
	indices: Map<string, number>;
	startedAt: number;
	blocked: boolean;
	stopped: boolean;
}

interface Repeat {
	/** Batches in one round. */
	period: number;
	/** Identical rounds in a row, counting the one in progress. */
	rounds: number;
	/** Every batch of the round is stoppable. */
	stoppable: boolean;
	/** The batch this one repeats. */
	base: Batch;
}

/** Key order is the model's own, so equal arguments must compare equal in any order. */
function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value === null || typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value)
			.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
			.map(([key, child]) => [key, canonical(child)]),
	);
}

const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function sameOutcome(left: Batch, right: Batch): boolean {
	return left.tools.every((tool, index) => ARGUMENTS_ONLY.has(tool) || left.outcome[index] === right.outcome[index]);
}

export function createToolRepeatGuardExtension(
	options: {
		/** Hold automated work after a stop; false when there is no flow control to hold it. */
		hold?(tools: string): boolean;
		catalog?: CatalogBundle;
		now?(): number;
	} = {},
): InlineExtension {
	const catalog = options.catalog ?? defaultCatalog();
	const now = options.now ?? (() => performance.now());
	return {
		name: "jouzu-tool-repeat-guard",
		factory(pi) {
			/** The latest settled batches, oldest first; one period longer than any cycle counted. */
			let history: Batch[] = [];
			/** Settled batches in a row that match the batch one period earlier. */
			let matches = new Map<number, number>();
			/** The same, counting only batches that did not wait. */
			let quick = 0;
			let current: CurrentBatch | undefined;
			const forget = () => {
				history = [];
				matches = new Map();
				quick = 0;
			};
			const reset = () => {
				forget();
				current = undefined;
			};
			/** The batch one period before the one in progress, when it made the same calls. */
			const base = (batch: Batch, period: number): Batch | undefined => {
				const earlier = history[history.length - period];
				return earlier?.signature === batch.signature ? earlier : undefined;
			};
			const settle = () => {
				if (!current) return;
				const batch = current;
				current = undefined;
				let matched = false;
				for (const period of PERIODS) {
					const earlier = base(batch, period);
					// A blocked batch returned no result of its own, so it repeats the one it stands for.
					if (earlier && batch.blocked) batch.outcome = earlier.outcome;
					const same = earlier !== undefined && sameOutcome(earlier, batch);
					matches.set(period, same ? (matches.get(period) ?? 0) + 1 : 0);
					matched ||= same;
				}
				quick = matched && batch.elapsedMs < REPEAT_WAIT_MS ? quick + 1 : 0;
				history = [...history, batch].slice(-PERIODS.length);
			};
			/** Every cycle the batch in progress continues, with the most repeated first. */
			const repeats = (batch: Batch): Repeat[] =>
				PERIODS.flatMap((period) => {
					const earlier = base(batch, period);
					if (!earlier) return [];
					return [
						{
							period,
							rounds: Math.floor(((matches.get(period) ?? 0) + 1) / period) + 1,
							stoppable: batch.stoppable && history.slice(-period).every((settled) => settled.stoppable),
							base: earlier,
						},
					];
				}).sort((left, right) => right.rounds - left.rounds);

			// A person's message or a different session is a new instruction; compaction removes the earlier
			// result, so reading it again is not a repeat. Automated input does not restart the count.
			pi.on("input", (event) => {
				if (event.source !== "extension") reset();
			});
			pi.on("session_start", reset);
			pi.on("session_compact", reset);
			pi.on("session_tree", reset);

			pi.on("message_end", (event) => {
				const message = event.message;
				if (message.role === "toolResult") {
					const index = current?.indices.get(message.toolCallId);
					if (!current || index === undefined) return;
					// Results that never reached `tool_result`, such as rejected arguments.
					current.outcome[index] ??= digest([message.isError === true, message.content]);
					current.elapsedMs = now() - current.startedAt;
					return;
				}
				if (message.role !== "assistant") return;
				settle();
				const calls = message.content.filter((part) => part.type === "toolCall");
				if (!calls.length) {
					forget();
					return;
				}
				current = {
					signature: digest(calls.map((call) => [call.name, canonical(call.arguments)])),
					tools: calls.map((call) => call.name),
					indices: new Map(calls.map((call, index) => [call.id, index])),
					outcome: calls.map(() => undefined),
					stoppable: calls.every((call) => STOPPABLE.has(call.name)),
					startedAt: now(),
					elapsedMs: 0,
					blocked: false,
					stopped: false,
				};
			});

			pi.on("tool_call", (event, ctx) => {
				if (!current || event.parentToolCallId || !current.indices.has(event.toolCallId)) return;
				const found = repeats(current);
				const guarded = found.find((repeat) => repeat.stoppable);
				const limited = found.find(
					(repeat) => repeat.rounds >= REPEAT_LIMIT && quick + 1 >= (REPEAT_LIMIT - 1) * repeat.period,
				);
				const repeat = limited ?? (guarded && guarded.rounds >= REPEAT_BLOCK ? guarded : undefined);
				if (!repeat) return;
				current.blocked = true;
				const stop = limited !== undefined || repeat.rounds >= REPEAT_STOP;
				if (stop && !current.stopped) {
					current.stopped = true;
					const tools = [...new Set(history.slice(-repeat.period).flatMap((batch) => batch.tools))].join(", ");
					if (!options.hold?.(tools) && ctx?.hasUI)
						ctx.ui.notify(catalogText(catalog, "jouzu.cli.flow.control.repeatStopped", { tool: tools }), "info");
				}
				return {
					block: true,
					reason: stop
						? `Stopped: the same calls, including this ${event.toolName}, were repeated ${repeat.rounds} times in a row with nothing new. The turn ends here.`
						: `Blocked: the same calls, including this ${event.toolName}, were already made ${repeat.rounds - 1} times in a row and returned nothing new. Use the results you have, change the arguments, or continue with other work. Repeating them ends the turn.`,
					...(stop ? { terminate: true } : {}),
				};
			});

			pi.on("tool_result", (event) => {
				const batch = current;
				const index = batch?.indices.get(event.toolCallId);
				if (!batch || index === undefined || event.parentToolCallId) return;
				const result = digest([event.isError, event.content]);
				batch.outcome[index] = result;
				const repeat = repeats(batch).find(
					({ base }) => ARGUMENTS_ONLY.has(event.toolName) || base.outcome[index] === result,
				);
				if (!repeat) return;
				let note: string | undefined;
				if (SHELL.has(event.toolName)) {
					if (repeat.rounds % SHELL_WARN_EVERY === 0)
						note = `This command returned the same output ${repeat.rounds} times in a row. If you are waiting for something, use a background job or a wait instead of polling. Otherwise try something else.`;
				} else if (repeat.rounds >= REPEAT_WARN && repeat.stoppable)
					note = `The same calls, including this ${event.toolName}, were made ${repeat.rounds} times in a row and returned nothing new. Use this result, change the arguments, or continue with other work. Further repeats are blocked.`;
				if (!note) return;
				return {
					content: [...event.content, { type: "text" as const, text: `[Jouzu] ${note}` }],
					// Replacing content alone would drop the structured result it accompanies.
					...(event.structuredContent === undefined ? {} : { structuredContent: event.structuredContent }),
				};
			});
		},
	};
}
