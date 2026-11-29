import { createHash } from "node:crypto";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { catalogText, defaultCatalog } from "./cli-messages.js";
import type { CatalogBundle } from "./locale-catalog.js";

/**
 * Stop a model that keeps issuing the same tool calls.
 *
 * Pi runs tool calls until the model stops asking for them, so a model that repeats one call keeps
 * the turn, and any goal behind it, running without progress. A repeat counts only when the whole
 * batch has the same tools and arguments as the batch before it and returned the same results, so
 * any new information starts the count again.
 *
 * The guard acts only on tools whose unchanged repeat cannot help. Shell commands legitimately poll,
 * so they get a suggestion and are never blocked. Every other tool is left alone: some results are
 * receipts that must reach the transcript exactly as the tool wrote them.
 */
const STOPPABLE = new Set(["edit", "find", "grep", "ls", "read", "vcc_recall", "write"]);
/** Recall reports the growing entry count, so its results differ while saying nothing new. */
const ARGUMENTS_ONLY = new Set(["vcc_recall"]);
const SHELL = new Set(["bash", "powershell"]);

export const REPEAT_WARN = 3;
export const REPEAT_BLOCK = 5;
export const REPEAT_STOP = 8;
const SHELL_WARN_EVERY = 5;

interface SettledBatch {
	signature: string;
	outcome: (string | undefined)[];
	/** Identical batches in a row, including this one, that returned nothing new. */
	repeats: number;
}

interface CurrentBatch {
	signature: string;
	tools: string[];
	indices: Map<string, number>;
	outcome: (string | undefined)[];
	blocked: boolean;
	stopped: boolean;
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

export function createToolRepeatGuardExtension(
	options: {
		/** Hold automated work after a stop; false when there is no flow control to hold it. */
		hold?(tools: string): boolean;
		catalog?: CatalogBundle;
	} = {},
): InlineExtension {
	const catalog = options.catalog ?? defaultCatalog();
	return {
		name: "jouzu-tool-repeat-guard",
		factory(pi) {
			let previous: SettledBatch | undefined;
			let current: CurrentBatch | undefined;
			const reset = () => {
				previous = undefined;
				current = undefined;
			};
			const settle = () => {
				if (!current) return;
				const { signature, outcome, tools, blocked } = current;
				const last = previous?.signature === signature ? previous : undefined;
				const unchanged =
					last !== undefined &&
					(blocked || tools.every((tool, index) => ARGUMENTS_ONLY.has(tool) || last.outcome[index] === outcome[index]));
				previous = {
					signature,
					outcome: blocked && last ? last.outcome : outcome,
					repeats: unchanged && last ? last.repeats + 1 : 1,
				};
				current = undefined;
			};
			/** Identical batches in a row, counting the one in progress. */
			const count = (batch: CurrentBatch) => (previous?.signature === batch.signature ? previous.repeats + 1 : 1);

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
					// Results that never reached `tool_result`, such as rejected arguments.
					const index = current?.indices.get(message.toolCallId);
					if (current && index !== undefined)
						current.outcome[index] ??= digest([message.isError === true, message.content]);
					return;
				}
				if (message.role !== "assistant") return;
				settle();
				const calls = message.content.filter((part) => part.type === "toolCall");
				if (!calls.length) {
					previous = undefined;
					return;
				}
				current = {
					signature: digest(calls.map((call) => [call.name, canonical(call.arguments)])),
					tools: calls.map((call) => call.name),
					indices: new Map(calls.map((call, index) => [call.id, index])),
					outcome: calls.map(() => undefined),
					blocked: false,
					stopped: false,
				};
			});

			pi.on("tool_call", (event, ctx) => {
				if (!current || event.parentToolCallId || !current.indices.has(event.toolCallId)) return;
				const repeated = count(current);
				if (repeated < REPEAT_BLOCK || !current.tools.every((tool) => STOPPABLE.has(tool))) return;
				current.blocked = true;
				const stop = repeated >= REPEAT_STOP;
				if (stop && !current.stopped) {
					current.stopped = true;
					const tools = [...new Set(current.tools)].join(", ");
					if (!options.hold?.(tools) && ctx?.hasUI)
						ctx.ui.notify(catalogText(catalog, "jouzu.cli.flow.control.repeatStopped", { tool: tools }), "info");
				}
				return {
					block: true,
					reason: stop
						? `Stopped: this ${event.toolName} call was repeated ${repeated} times in a row with nothing new. The turn ends here.`
						: `Blocked: this ${event.toolName} call was already made ${repeated - 1} times in a row and returned nothing new. Use the result you have, change the arguments, or continue with other work. Repeating it ends the turn.`,
					...(stop ? { terminate: true } : {}),
				};
			});

			pi.on("tool_result", (event) => {
				const batch = current;
				const index = batch?.indices.get(event.toolCallId);
				if (!batch || index === undefined || event.parentToolCallId) return;
				const result = digest([event.isError, event.content]);
				batch.outcome[index] = result;
				const repeated = count(batch);
				const same = ARGUMENTS_ONLY.has(event.toolName) || previous?.outcome[index] === result;
				if (repeated === 1 || !same) return;
				let note: string | undefined;
				if (SHELL.has(event.toolName)) {
					if (repeated % SHELL_WARN_EVERY === 0)
						note = `This command returned the same output ${repeated} times in a row. If you are waiting for something, use a background job or a wait instead of polling. Otherwise try something else.`;
				} else if (repeated >= REPEAT_WARN && batch.tools.every((tool) => STOPPABLE.has(tool)))
					note = `This ${event.toolName} call was made ${repeated} times in a row and returned nothing new. Use this result, change the arguments, or continue with other work. Further repeats are blocked.`;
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
