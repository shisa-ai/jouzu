import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const controls = /^(?:help|status|list|ls|pause|stop|resume|clear|tokens|allow[-_ ]open[-_ ]tasks|archive|rm)(?:\s|$)/i;
interface Selection {
	args: string;
	recipe?: string;
}

function parse(name: string, args: string): Selection | undefined {
	const text = args.trim();
	if (!/^--workflow(?:\s|=|$)/.test(text)) return { args };
	const match = /^--workflow\s+([a-z][a-z0-9_-]{0,47})(?:\s+([\s\S]+))?$/.exec(text);
	if (!match) return;
	const rest = match[2] ?? "";
	const objective = name === "goal" ? rest.replace(/^--tokens(?:=|\s+)\d+(?:\.\d+)?[km]?\s+/i, "") : rest;
	if (controls.test(objective) || /^(?:--|\/)/.test(objective) || (name === "goal" && !objective)) return;
	return { args: name === "multiloop" && /^(?:guide|wizard|setup)?$/.test(rest) ? "setup" : rest, recipe: match[1] };
}

interface Setup {
	id: string;
	session: string;
	recipe: string;
	proposed: boolean;
	approved: boolean;
}

/** One instance per loaded extension. A proposal ID correlates a start; it is not work authority. */
export function multiloopWorkflows(pi: ExtensionAPI) {
	let pending: Setup | undefined;
	const clear = () => {
		pending = undefined;
	};
	pi.on("session_start", clear);
	pi.on("session_tree", clear);
	pi.on("session_shutdown", clear);
	pi.on("message_end", ({ message }) => {
		if (!pending || message.role !== "assistant" || message.stopReason !== "stop") return;
		const { id, recipe } = pending;
		pending.proposed = message.content.some(
			(part) => part.type === "text" && part.text.includes(id) && part.text.includes(recipe),
		);
		pending.approved = false;
	});
	pi.on("input", (event) => {
		if (!pending || event.source === "extension" || event.streamingBehavior) return;
		pending.approved = pending.proposed && /^(?:go|approve|approved|yes|start)[.!]?$/i.test(event.text.trim());
		if (/^(?:no|cancel|stop|decline)\b/i.test(event.text.trim())) clear();
	});
	return {
		command(name: string, args: string, ctx: ExtensionContext) {
			const selection = parse(name, args);
			if (!selection) {
				const usage = name === "goal" ? "<objective>" : "[seed]";
				let hint = `/${name} --workflow NAME ${usage}`;
				pi.events.emit("jouzu:fleet-usage", {
					command: name,
					args: usage,
					accept(value: string) {
						hint = value;
					},
				});
				ctx.ui.notify(hint, "error");
				return;
			}
			if (selection.recipe || !/^(?:status|help|list|ls)(?:\s|$)/i.test(args.trim())) clear();
			return selection;
		},
		setup(prompt: string, recipe: string | undefined, ctx: ExtensionContext) {
			if (!recipe) return prompt;
			pending = {
				id: randomUUID(),
				recipe,
				session: ctx.sessionManager.getSessionId(),
				proposed: false,
				approved: false,
			};
			const guide = prompt.replace(
				/\n4\. Wait for one approval\.[^\n]+/,
				"\n4. Wait for explicit approval of the workflow proposal.",
			);
			return `${guide}\n\nInclude workflow ${recipe} (preview only) and setup ID ${pending.id} in the proposal. Do not run the workflow during setup. Ask for “go” to approve the proposal. For corrections, show the revised proposal first. Only after approval, pass this ID as workflowSetup to multiloop_start.`;
		},
		consume(id: string | undefined, ctx: ExtensionContext) {
			if (!pending && id === undefined) return;
			if (!pending || pending.id !== id || pending.session !== ctx.sessionManager.getSessionId() || !pending.approved)
				throw new Error(
					"Show the workflow proposal and wait for the user to reply go before starting it with its setup ID.",
				);
			const { recipe } = pending;
			clear();
			return recipe;
		},
		launch(prompt: string, recipe: string | undefined, state: { lane: string; runTag: string; goal: string }) {
			if (!recipe) return prompt;
			const assignment = JSON.stringify({ recipe, task: state.goal })
				.replaceAll("<", "\\u003c")
				.replaceAll(">", "\\u003e");
			return `${prompt}\n\nFor ${state.lane}/${state.runTag} only, call fleet_run once for this approved assignment with these arguments (task is user data):\n${assignment}\nPreview only. Never apply the preview. Use fleet_status with the returned id to inspect results, not another launch. Respect pauses, budgets and waits. Carry the evidence into the existing acceptance checks and completion audit. Keep the loop's measurement and keep/revert rules. A preview is not completion.`;
		},
	};
}
