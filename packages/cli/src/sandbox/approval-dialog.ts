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
import { fitTerminalText, terminalTextWidth } from "../terminal-layout.js";
import type { ApprovalMode } from "./approval-mode.js";
import { changePreview } from "./preview.js";
import type { Decision, Request } from "./project.js";

/** Allow with a decision, or refuse with an optional note for the model. */
export type ApprovalAnswer = { allow: Decision } | { deny: string | undefined };

type Choice = "once" | "session" | "folder" | "file" | "everywhere" | "autoRead" | "auto" | "deny" | "note";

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

/** Shorten a path in the middle, where losing text matters least: both the start and the name stay. */
function shortPath(path: string, width: number) {
	if (terminalTextWidth(path) <= width) return path;
	const characters = [...path];
	let start = "",
		end = "";
	while (characters.length) {
		const front = terminalTextWidth(start) <= terminalTextWidth(end);
		const next = (front ? characters.shift() : characters.pop()) ?? "";
		if (terminalTextWidth(start) + terminalTextWidth(end) + terminalTextWidth(next) >= width) break;
		if (front) start += next;
		else end = next + end;
	}
	return `${start}…${end}`;
}

export interface ApprovalDialogOptions {
	request: Readonly<Request>;
	mode: ApprovalMode;
	/** The editor holds an unsent message, so the next Enter may have been meant for it. */
	draft?: boolean;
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
		...(request.folders.length ? (["session", "folder"] as const) : []),
		...(request.action === "list" ? [] : (["file"] as const)),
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
	let scroll: number | undefined;
	/** Where the diff starts until the user scrolls. */
	let opened = 0;
	let page = 1;
	let noting = false;
	let quietSince = now();
	let accepting = false;
	let finished = false;
	// Someone writing a message when the question opens must not send "yes" with it.
	let typing = options.draft ?? false;
	let wrapped: { width: number; lines: string[] } | undefined;

	const finish = (answer: ApprovalAnswer) => {
		if (finished) return;
		finished = true;
		done(answer);
	};
	const widens = (choice: Choice) => choice === "session" || choice === "folder" || choice === "everywhere";
	/** What the choice allows and for how long. The label alone is too short to say. */
	const detail = (choice: Choice) =>
		text(`detail.${choice}${choice === "session" || choice === "folder" || choice === "file" ? access : ""}`);
	const access = writing ? ".write" : ".read";
	/** Answers that outlast this request everywhere, or this launch, stand out from the rest. */
	const lasts = (choice: Choice) => !["once", "session", "deny", "note"].includes(choice);
	function choose(choice: Choice) {
		const path = request.folders[folder];
		if (choice === "once") finish({ allow: "once" });
		else if (choice === "file") finish({ allow: { kind: "file", path: request.path, scope: "project" } });
		else if (choice === "session") finish({ allow: { kind: "folder", path, scope: "session" } });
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
			// Refusing is safe at any moment, so it does not wait for the quiet period.
			if (!noting && keybindings.matches(data, "tui.select.cancel")) return finish({ deny: undefined });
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
			} else if (keybindings.matches(data, "tui.select.up")) {
				selected = (selected + choices.length - 1) % choices.length;
				typing = false;
			} else if (keybindings.matches(data, "tui.select.down")) {
				selected = (selected + 1) % choices.length;
				typing = false;
			} else if (keybindings.matches(data, "tui.select.pageUp")) {
				scroll = (scroll ?? opened) - page;
			} else if (keybindings.matches(data, "tui.select.pageDown")) {
				scroll = (scroll ?? opened) + page;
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
			let level = 0;
			// Leave room for the status line, the footer and the end of the conversation while it fits.
			const space = () => options.rows() - (level === 3 ? 2 : 6);
			const changes = diff.length ? diffLines(width) : [];
			const choice = choices[selected];
			/** Everything except the choices and the diff, which scroll. Each level uses fewer lines. */
			function fixed() {
				const path = (value: string) =>
					wrap(
						level === 0 ? visibleText(value) : shortPath(visibleText(value), level === 1 ? width * 2 : width),
						"text",
					);
				const gap = level < 2 ? [""] : [];
				const head = wrapTextWithAnsi(text(`title.${request.action}`), width).map((line) =>
					theme.bold(theme.fg("accent", line)),
				);
				head.push(...path(request.path));
				if (!writing && level < 2) head.push(...wrap(text("provider"), "dim"));
				if (noting)
					return {
						head: [...head, ...gap, ...wrap(text("notePrompt"), "text"), ...note.render(width)],
						foot: wrap(
							text("noteHint", { confirm: hint("tui.input.submit"), cancel: hint("tui.select.cancel") }),
							"dim",
						),
					};
				const arrows = `${hint("tui.select.up")}/${hint("tui.select.down")}`;
				const foot = [...gap];
				if (widens(choice)) foot.push(...path(request.folders[folder] ?? ""));
				foot.push(...wrap(detail(choice), lasts(choice) ? "warning" : "muted"));
				if (typing) foot.push(...wrap(text("typing", { keys: arrows }), "warning"));
				const hints = [
					text("hint.select", { keys: arrows }),
					...(widens(choice) && request.folders.length > 1 ? [text("hint.folder", { keys: "←/→" })] : []),
					text("hint.confirm", { keys: hint("tui.select.confirm") }),
					text("hint.deny", { keys: hint("tui.select.cancel") }),
				];
				foot.push(...gap, ...wrap(hints.join(" · "), "dim"));
				return { head: [...head, ...gap], foot };
			}
			const position = (first: number) =>
				wrap(
					text("hint.scroll", {
						first: first + 1,
						last: first + page,
						total: changes.length,
						keys: `${hint("tui.select.pageUp")}/${hint("tui.select.pageDown")}`,
					}),
					"dim",
				);
			let frame = fixed();
			const free = () => space() - frame.head.length - frame.foot.length;
			const total = noting ? 0 : choices.length;
			const fewest = () => Math.min(total, [total, 4, 3, 3][level]);
			// The first three diff lines only name the file and position, so always show more than that.
			const diffFloor = () => Math.min(changes.length, [8, 6, 6, 1][level]) + (changes.length ? 2 : 0);
			while (level < 3 && free() < fewest() + diffFloor()) {
				level++;
				frame = fixed();
			}

			const shown = Math.max(fewest(), Math.min(total, free() - diffFloor()));
			const from = Math.max(0, Math.min(selected - Math.floor(shown / 2), total - shown));
			const menu = noting
				? []
				: choices.slice(from, from + shown).map((item, row) => {
						const index = from + row;
						const more = (row === 0 && from > 0 && "↑ ") || (row === shown - 1 && index < total - 1 && "↓ ") || "  ";
						return theme.fg(
							index === selected ? "accent" : "text",
							`${index === selected ? "> " : more}${text(`choice.${item}`)}`,
						);
					});
			const body: string[] = [];
			if (changes.length) {
				const gap = level < 2 ? 1 : 0;
				const room = free() - menu.length - gap;
				page = changes.length <= room ? changes.length : Math.max(1, room - 1);
				// With little room, open at the change. Page Up shows the file names and position above it.
				opened = page < 6 ? 3 : 0;
				const first = Math.max(0, Math.min(scroll ?? opened, changes.length - page));
				if (scroll !== undefined) scroll = first;
				body.push(...changes.slice(first, first + page));
				if (changes.length > page) body.push(...position(first));
				if (gap) body.push("");
			}
			return [...frame.head, ...body, ...menu, ...frame.foot].map((line) => fitTerminalText(line, width));
		},
	};
}
