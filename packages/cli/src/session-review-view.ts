import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Markdown, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { CatalogBundle } from "./locale-catalog.js";
import { createSessionUiStyles } from "./session-ui/index.js";
import { fitTerminalText, sanitizeTerminalText } from "./terminal-layout.js";

/** A review announcement saved in the transcript. The model never receives it. */
export interface ReviewNotice {
	state: "started" | "complete" | "canceled" | "failed";
	model?: string;
	thinking?: string;
	/** What the user asked the review to focus on. */
	request?: string;
	/** Turns covered and time taken, or the reason a review failed. */
	detail?: string;
	/** The report, for a finished review. */
	markdown?: string;
}

export interface ReviewProgress {
	model: string;
	thinking: string;
	activity: string;
	elapsed: string;
	steps: string;
	tokens: string;
}

const MARKER = "◆";
type ThemeColors = Pick<Theme, "fg" | "bold">;

const STATE_STYLE = {
	started: "status.accent",
	complete: "status.success",
	canceled: "status.warning",
	failed: "status.error",
} as const;

function identity(model: string | undefined, thinking: string | undefined, theme: ThemeColors): string {
	const styles = createSessionUiStyles(theme);
	return [
		model ? styles.apply("session.model", sanitizeTerminalText(model)) : "",
		thinking ? styles.apply("status.muted", thinking) : "",
	]
		.filter(Boolean)
		.join(styles.apply("status.separator", " · "));
}

/** Saved entries predate the state field. Never use unchecked transcript values as catalog keys. */
function savedNotice(data: unknown): ReviewNotice | undefined {
	if (!data || typeof data !== "object") return;
	const { state, markdown, model, thinking, request, detail } = data as Record<string, unknown>;
	if (state === undefined && typeof markdown === "string" && markdown) return { state: "complete", markdown };
	if (state !== "started" && state !== "complete" && state !== "canceled" && state !== "failed") return;
	return {
		state,
		...(typeof markdown === "string" ? { markdown } : {}),
		...(typeof model === "string" ? { model } : {}),
		...(typeof thinking === "string" ? { thinking: sanitizeTerminalText(thinking) } : {}),
		...(typeof request === "string" ? { request } : {}),
		...(typeof detail === "string" ? { detail } : {}),
	};
}

/** Where a review began or ended, followed by its report when there is one. */
export function reviewNoticeComponent(
	data: unknown,
	theme: ThemeColors,
	catalog: CatalogBundle,
): Component | undefined {
	const notice = savedNotice(data);
	if (!notice) return;
	const report = notice.markdown ? new Markdown(notice.markdown, 1, 1, getMarkdownTheme()) : undefined;
	return {
		invalidate: () => report?.invalidate(),
		render(width) {
			if (width < 4) return [];
			const styles = createSessionUiStyles(theme);
			const color = STATE_STYLE[notice.state];
			const title = theme.bold(styles.apply(color, `${MARKER} ${catalog.format(`jouzu.cli.analyze.${notice.state}`)}`));
			const separator = styles.apply("status.separator", " · ");
			const head = [title, identity(notice.model, notice.thinking, theme)].filter(Boolean).join(separator);
			const body = [
				notice.request ? styles.apply("status.text", `“${sanitizeTerminalText(notice.request)}”`) : "",
				notice.detail ? styles.apply("status.muted", sanitizeTerminalText(notice.detail)) : "",
				notice.state === "started" ? styles.apply("status.muted", catalog.format("jouzu.cli.analyze.separate")) : "",
			].filter(Boolean);
			const lines = [
				...wrapTextWithAnsi(head, width - 2).map((line) => ` ${line}`),
				...body.flatMap((line) => wrapTextWithAnsi(line, width - 4).map((part) => `   ${part}`)),
			];
			return ["", ...lines, ...(report?.render(width) ?? [])];
		},
	};
}

/** Live progress above the prompt. */
export function renderReviewProgress(
	progress: ReviewProgress,
	width: number,
	theme: ThemeColors,
	catalog: CatalogBundle,
): string[] {
	if (width < 4) return [];
	const styles = createSessionUiStyles(theme);
	const separator = styles.apply("status.separator", " · ");
	const text = (key: string, args?: Record<string, string>) => catalog.format(`jouzu.cli.analyze.${key}`, args);
	const muted = (value: string) => styles.apply("status.muted", value);
	return [
		[
			theme.bold(styles.apply("status.accent", `${MARKER} ${text("running")}`)),
			styles.apply("status.text", progress.elapsed),
			identity(progress.model, progress.thinking, theme),
		].join(separator),
		[
			`  ${styles.apply("status.text", sanitizeTerminalText(progress.activity))}`,
			muted(text("steps", { steps: progress.steps, tokens: progress.tokens })),
			muted(text("stopHint")),
		].join(separator),
	].map((line) => fitTerminalText(line, width, "…"));
}
