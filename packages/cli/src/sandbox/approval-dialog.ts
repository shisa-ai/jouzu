import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	decodePrintableKey,
	type Focusable,
	Input,
	matchesKey,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { catalogText } from "../cli-messages.js";
import { formatEffectiveKeybinding } from "../keybinding-hints.js";
import type { CatalogBundle } from "../locale-catalog.js";
import { fitTerminalText } from "../terminal-layout.js";
import type { ApprovalMode } from "./approval-mode.js";
import { changePreview } from "./preview.js";
import type { Decision, Request } from "./project.js";

/** Allow with a decision, or refuse with an optional note for the model. */
export type ApprovalAnswer = { allow: Decision } | { deny: string | undefined };

type Choice = "once" | "file" | "folder" | "everywhere" | "autoRead" | "auto" | "deny" | "note";

/** Keys typed before the question was visible must not answer it. */
export const quietMs = 400;

const id = (name: string) => `jouzu.cli.sandbox.approval.${name}`;

/** Show hidden and direction-changing characters, so text cannot disguise what it does. */
export function visibleText(text: string) {
	return text.replace(
		/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
		(character) => `\\u{${character.codePointAt(0)?.toString(16).padStart(4, "0")}}`,
	);
}

const dialogKeys = [
	"tui.select.up",
	"tui.select.down",
	"tui.select.pageUp",
	"tui.select.pageDown",
	"tui.select.confirm",
	"tui.select.cancel",
] as const;

function isText(data: string) {
	return decodePrintableKey(data) !== undefined || /^\P{Cc}/u.test(data) || data.startsWith("\x1b[200~");
}

export interface ApprovalDialogOptions {
	request: Readonly<Request>;
	mode: ApprovalMode;
	theme: Pick<Theme, "fg" | "bold">;
	keybindings: KeybindingsManager;
	catalog: CatalogBundle;
	/** Terminal height. The dialog leaves the top of the screen for the conversation. */
	rows: () => number;
	done: (answer: ApprovalAnswer) => void;
	requestRender?: () => void;
	now?: () => number;
}

export function createApprovalDialog(options: ApprovalDialogOptions): Component & Focusable {
	const { request, theme, keybindings, catalog, done } = options;
	const now = options.now ?? Date.now;
	const text = (name: string, args?: Record<string, string | number>) => catalogText(catalog, id(name), args);
	const writing = request.action === "write" || request.action === "edit";
	const choices: Choice[] = [
		"once",
		...(request.action === "list" ? [] : (["file"] as const)),
		...(request.folders.length ? (["folder"] as const) : []),
		...(request.folders.length && !writing ? (["everywhere"] as const) : []),
		...(writing || options.mode === "auto-read" ? [] : (["autoRead"] as const)),
		"auto",
		"deny",
		"note",
	];
	const diff = request.after === undefined ? [] : changePreview(request.before ?? null, request.after);
	const note = new Input({ prompt: "> " });
	let selected = 0;
	let folder = 0;
	let scroll = 0;
	let page = 1;
	let noting = false;
	let quietSince = now();
	let accepting = false;
	let finished = false;
	// Someone writing a message when the question opens must not send "yes" with it.
	let typing = false;
	let wrapped: { width: number; lines: string[] } | undefined;

	const finish = (answer: ApprovalAnswer) => {
		if (finished) return;
		finished = true;
		done(answer);
	};
	const widens = (choice: Choice) => choice === "folder" || choice === "everywhere";
	function label(choice: Choice) {
		const path = visibleText(request.folders[folder] ?? "");
		if (choice === "file" || choice === "folder") return text(`${choice}.${writing ? "write" : "read"}`, { path });
		return text(choice, { path });
	}
	function choose(choice: Choice) {
		const path = request.folders[folder];
		if (choice === "once") finish({ allow: "once" });
		else if (choice === "file") finish({ allow: { kind: "file", path: request.path, scope: "project" } });
		else if (choice === "folder") finish({ allow: { kind: "folder", path, scope: "project" } });
		else if (choice === "everywhere") finish({ allow: { kind: "folder", path, scope: "global" } });
		else if (choice === "autoRead") finish({ allow: { mode: "auto-read" } });
		else if (choice === "auto") finish({ allow: { mode: "auto" } });
		else if (choice === "deny") finish({ deny: undefined });
		else noting = true;
	}
	note.onEscape = () => {
		noting = false;
	};
	note.onSubmit = (value) => {
		const clean = value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu, " ").trim();
		finish({ deny: [...clean].slice(0, 500).join("") || undefined });
	};
	function diffLines(width: number) {
		if (wrapped?.width === width) return wrapped.lines;
		const lines = diff.flatMap((row) => {
			const role = row.startsWith("+") ? "toolDiffAdded" : row.startsWith("-") ? "toolDiffRemoved" : "dim";
			return wrapTextWithAnsi(visibleText(row), width).map((line) => theme.fg(role, line));
		});
		wrapped = { width, lines };
		return lines;
	}
	const hint = (action: Parameters<typeof formatEffectiveKeybinding>[1]) =>
		formatEffectiveKeybinding(keybindings, action);

	return {
		get focused() {
			return note.focused;
		},
		set focused(value: boolean) {
			note.focused = value;
		},
		invalidate() {
			wrapped = undefined;
		},
		handleInput(data: string) {
			if (finished) return;
			if (!noting && isText(data) && !dialogKeys.some((key) => keybindings.matches(data, key))) typing = true;
			if (!accepting) {
				const time = now();
				if (time - quietSince < quietMs) {
					quietSince = time;
					return;
				}
				accepting = true;
			}
			if (noting) {
				note.handleInput(data);
			} else if (keybindings.matches(data, "tui.select.cancel")) {
				finish({ deny: undefined });
			} else if (keybindings.matches(data, "tui.select.up")) {
				selected = (selected + choices.length - 1) % choices.length;
				typing = false;
			} else if (keybindings.matches(data, "tui.select.down")) {
				selected = (selected + 1) % choices.length;
				typing = false;
			} else if (keybindings.matches(data, "tui.select.pageUp")) {
				scroll -= page;
			} else if (keybindings.matches(data, "tui.select.pageDown")) {
				scroll += page;
			} else if (keybindings.matches(data, "tui.select.confirm")) {
				if (!typing) choose(choices[selected]);
			} else if (widens(choices[selected])) {
				// Pi defines no action for a discrete choice inside a list row.
				if (matchesKey(data, "left")) folder = Math.min(request.folders.length - 1, folder + 1);
				else if (matchesKey(data, "right")) folder = Math.max(0, folder - 1);
			}
			options.requestRender?.();
		},
		render(width: number) {
			const wrap = (value: string, role: Parameters<Theme["fg"]>[0]) =>
				wrapTextWithAnsi(value, width).map((line) => theme.fg(role, line));
			const title = wrapTextWithAnsi(text(`title.${request.action}`), width).map((line) =>
				theme.bold(theme.fg("accent", line)),
			);
			const head = [...title, ...wrap(visibleText(request.path), "text")];
			if (!writing) head.push(...wrap(text("provider"), "dim"));
			const menu: string[] = [];
			if (noting) {
				menu.push(...wrap(text("notePrompt"), "text"), ...note.render(width));
				menu.push(
					...wrap(text("noteHint", { confirm: hint("tui.input.submit"), cancel: hint("tui.select.cancel") }), "dim"),
				);
			} else {
				for (const [index, choice] of choices.entries()) {
					const current = index === selected;
					const lines = wrapTextWithAnsi(label(choice), Math.max(1, width - 2));
					for (const [row, line] of lines.entries())
						menu.push(theme.fg(current ? "accent" : "text", `${current && row === 0 ? "> " : "  "}${line}`));
				}
				const arrows = `${hint("tui.select.up")}/${hint("tui.select.down")}`;
				if (typing) menu.push("", ...wrap(text("typing", { keys: arrows }), "warning"));
				const hints = [
					text("hint.select", { keys: arrows }),
					text("hint.confirm", { keys: hint("tui.select.confirm") }),
					...(widens(choices[selected]) && request.folders.length > 1 ? [text("hint.folder", { keys: "←/→" })] : []),
					text("hint.deny", { keys: hint("tui.select.cancel") }),
				];
				menu.push("", ...wrap(hints.join(" · "), "dim"));
			}
			const body: string[] = [];
			if (diff.length) {
				const lines = diffLines(width);
				const space = Math.max(3, options.rows() - head.length - menu.length - 6);
				page = Math.max(1, Math.min(space, lines.length));
				scroll = Math.max(0, Math.min(scroll, lines.length - page));
				body.push("", ...lines.slice(scroll, scroll + page));
				if (lines.length > page)
					body.push(
						...wrap(
							text("hint.scroll", {
								first: scroll + 1,
								last: scroll + page,
								total: lines.length,
								keys: `${hint("tui.select.pageUp")}/${hint("tui.select.pageDown")}`,
							}),
							"dim",
						),
					);
			}
			return [...head, ...body, "", ...menu].map((line) => fitTerminalText(line, width));
		},
	};
}
