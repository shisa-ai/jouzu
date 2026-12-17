import { basename } from "node:path";
import type { CatalogBundle } from "./locale-catalog.js";
import { formatCount, formatDuration, stamp, utcOffset } from "./session-evidence.js";
import { modelLabel, type SessionMetrics } from "./session-metrics.js";
import { compactCount } from "./session-status.js";
import { sanitizeTerminalText } from "./terminal-layout.js";

export interface Harness {
	jouzu: string;
	pi: string;
	profile: string;
}

function table(header: string, rows: unknown[][]) {
	if (!rows.length) return "";
	const cells = header.split(" | ");
	const line = (fields: unknown[]) =>
		`| ${fields.map((value) => String(value ?? "—").replaceAll("|", "\\|")).join(" | ")} |`;
	return [line(cells), line(cells.map((_cell, i) => (i ? "---:" : "---"))), ...rows.map(line)].join("\n");
}

/** Compact, with a capital M because durations beside it use "m" for minutes. */
const tokens = (value: number | null | undefined) =>
	value === null || value === undefined ? "—" : compactCount(value).replace("m", "M");

function period(start: number, end: number): string {
	const sameDay = new Date(start).toDateString() === new Date(end).toDateString();
	return `${stamp(start, true)} – ${stamp(end, !sameDay)} (${utcOffset(start)})`;
}

/** Each distinct value with its turns, most used first. A single value needs no count. */
function byTurns(rows: readonly (readonly [name: string, turns: number])[], count: (turns: string) => string): string {
	const totals = new Map<string, number>();
	for (const [name, turns] of rows) totals.set(name, (totals.get(name) ?? 0) + turns);
	const sorted = [...totals].sort((a, b) => b[1] - a[1]);
	return sorted.length < 2
		? (sorted[0]?.[0] ?? "—")
		: sorted.map(([name, turns]) => `${name} (${count(formatCount(turns))})`).join(", ");
}

/** At least cents, with more digits for small prices. */
const dollars = (value: number) => `$${value.toFixed(value < 1 ? 4 : 2).replace(/(\.\d\d\d*?)0+$/, "$1")}`;

/** Cost by kind of token. Left out when the provider has no recorded price. */
function costTable({ usage, costs }: SessionMetrics, catalog: CatalogBundle): string {
	if (!usage?.cost) return "";
	const text = (key: string) => catalog.format(`jouzu.cli.analyze.${key}`);
	const total = usage.cost;
	const about = usage.costEstimated ? "~" : "";
	return table(text("costTable"), [
		...(costs ?? []).map(({ kind, tokens: amount, cost }) => [
			text(`cost.${kind}`),
			tokens(amount),
			dollars((cost / amount) * 1_000_000),
			`${about}${dollars(cost)}`,
			`${((cost / total) * 100).toFixed(1)}%`,
		]),
		[text("row.total"), "", "", `${usage.costComplete ? "" : "≥"}${about}${dollars(total)}`, "100.0%"],
	]);
}

/** Tools listed in the header. The saved file lists all of them. */
const TOP_TOOLS = 4;

/** The setup and the figures a reader checks first. Every report starts with them. */
export function reportHeader(
	r: SessionMetrics,
	{ harness, cwd, note }: { harness: Harness; cwd: string; note?: string },
	catalog: CatalogBundle,
): string {
	const text = (key: string, args?: Record<string, string>) => catalog.format(`jouzu.cli.analyze.${key}`, args);
	const { scope, usage: u } = r;
	const inTurns = (turns: string) => text("inTurns", { turns });
	const mode = [
		byTurns(
			r.loops.map((loop) => [[loop.kind, loop.mode].filter((part) => part !== "—").join(" "), loop.turns ?? 0]),
			inTurns,
		),
		r.persistentTurns
			? text("persistent", { turns: formatCount(r.persistentTurns), total: formatCount(r.turns) })
			: "—",
	].filter((part) => part !== "—");
	const setup: [key: string, value: string][] = [
		["harness", text("harnessValue", { jouzu: harness.jouzu, pi: harness.pi, profile: harness.profile })],
		[
			"model",
			byTurns(
				r.models.map((m) => [modelLabel(m.provider, m.model), m.turns] as const),
				inTurns,
			),
		],
		[
			"effort",
			byTurns(
				r.models.map((m) => [m.thinking, m.turns] as const),
				inTurns,
			),
		],
		["mode", mode.join(" · ")],
		["workspace", sanitizeTerminalText(basename(cwd))],
		["when", r.startedAt === null || r.endedAt === null ? "" : period(r.startedAt, r.endedAt)],
		[
			"covers",
			[
				scope.exclude
					? text("scopeExcluded", {
							turns: scope.turns ?? `1-${scope.sessionTurns}`,
							total: String(scope.sessionTurns),
							excluded: scope.exclude,
						})
					: text("scope", { turns: scope.turns ?? `1-${scope.sessionTurns}`, total: String(scope.sessionTurns) }),
				note ?? "",
			]
				.filter(Boolean)
				.join(" · "),
		],
	];
	const total = r.wallMs ?? 0;
	const share = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "—");
	const { model, tool, user, ...otherTime } = r.timeBudget;
	const work = total - user;
	// A long wait for the user would otherwise hide how the working time was spent. Without one, both shares match.
	const waited = user >= total / 100;
	const duration = (name: string, ms: number, working = true) => [
		name,
		ms < 1000 ? "0s" : formatDuration(ms),
		share(ms, total),
		...(waited ? [working ? share(ms, work) : ""] : []),
	];
	const { longest } = r;
	const time = [
		duration(text("row.total"), total, false),
		duration(text("time.user"), user, false),
		...(waited ? [duration(text("row.working"), work)] : []),
		duration(text("time.model"), model),
		duration(text("time.tool"), tool),
		...Object.entries(otherTime)
			.filter(([, ms]) => ms >= 1000)
			.sort((a, b) => b[1] - a[1])
			.map(([key, ms]) => duration(text(`time.${key}`), ms)),
	];
	if (longest && longest.ms >= 60_000 && longest.ms >= work / 10) {
		const step = longest.tool ?? text(`time.${longest.category}`);
		time.push(duration(text("row.longest", { step, turn: `T${longest.turn}` }), longest.ms));
		// One dominant step hides the pace of everything else, so show the work both ways.
		if (longest.ms >= work / 4) time.push(duration(text("row.withoutLongest"), work - longest.ms));
	}
	const sum = <T>(rows: readonly T[], value: (row: T) => number) => rows.reduce((all, row) => all + value(row), 0);
	const modelErrors = sum(r.models, (m) => m.errors);
	const reasoning = r.models.some((m) => m.reasoningRecords) ? sum(r.models, (m) => m.reasoning) : null;
	const reasoningPartial = reasoning !== null && r.models.some((m) => m.reasoningRecords < m.turns);
	// Token records can be incomplete; the sum is then a minimum.
	const least = u?.unknownMessageCount ? "≥" : "";
	// Older sessions have no response durations, so estimate speed from the time spent on model responses.
	const answered = sum(r.models, (m) => m.output);
	const speed =
		r.outputPerSecond ?? (model >= 1000 && answered ? `~${Math.round((answered * 10_000) / model) / 10}` : null);
	const calls = sum(r.tools, (t) => t.calls);
	const failed = sum(r.tools, (t) => t.errors);
	const toolRow = (name: string, rows: SessionMetrics["tools"]) => [
		name,
		formatCount(sum(rows, (t) => t.calls)),
		formatCount(sum(rows, (t) => t.errors)),
		share(
			sum(rows, (t) => t.errors),
			sum(rows, (t) => t.calls),
		),
		formatDuration(rows.some((t) => t.timed) ? sum(rows, (t) => t.ms) : null),
	];
	const ranked = [...r.tools].sort((a, b) => b.calls - a.calls);
	const shown = ranked.length > TOP_TOOLS + 1 ? ranked.slice(0, TOP_TOOLS) : ranked;
	const rest = ranked.slice(shown.length);
	return [
		setup
			.filter(([, value]) => value)
			.map(([key, value]) => `- **${text(`setup.${key}`)}** ${value}`)
			.join("\n"),
		`## ${text("glance")}`,
		table(text(waited ? "timeTableWaited" : "timeTable"), time),
		table(text("turnsTable"), [
			[
				formatCount(r.prompts),
				formatCount(r.turns),
				formatCount(modelErrors),
				formatDuration(r.p50Ms),
				formatDuration(r.p90Ms),
				speed,
				formatCount(r.compactions),
				formatCount(r.children.length),
			],
		]),
		table(text("tokensTable"), [
			[
				`${least}${tokens(u?.inputTokens)}`,
				tokens(u?.cacheReadTokens),
				u ? share(u.cacheReadTokens, u.inputTokens) : "—",
				tokens(u && u.inputTokens - u.cacheReadTokens),
				`${least}${tokens(u?.outputTokens)}`,
				`${reasoningPartial ? "≥" : ""}${tokens(reasoning)}`,
				r.peakPrompt ? tokens(r.peakPrompt) : "—",
			],
		]),
		costTable(r, catalog),
		calls || failed
			? table(text("callsTable"), [
					toolRow(text("row.allTools"), r.tools),
					...shown.map((t) => toolRow(t.name, [t])),
					...(rest.length ? [toolRow(text("row.otherTools", { count: String(rest.length) }), rest)] : []),
				])
			: "",
	]
		.filter(Boolean)
		.join("\n\n");
}

/** Put the header after the opening summary, so a reader gets the outcome first and the figures next. */
export function composeReport(report: string, header: string): string {
	const lines = report.split("\n");
	let fenced = false;
	const at = lines.findIndex((line) => {
		if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
		return !fenced && /^##\s/.test(line);
	});
	if (at < 0) return `${report}\n\n${header}`;
	return [lines.slice(0, at).join("\n").trimEnd(), header, lines.slice(at).join("\n")].join("\n\n");
}

/** Full breakdowns for the saved file. Conversation text stays out of this section. */
export function measurementTables(r: SessionMetrics, catalog: CatalogBundle): string {
	const text = (key: string, args?: Record<string, string>) => catalog.format(`jouzu.cli.analyze.${key}`, args);
	return [
		`## ${text("measurements")}`,
		table(
			text("phases"),
			r.phases.map((p) => [
				`P${p.prompt}`,
				p.turns ? `T${p.firstTurn}` : null,
				p.turns,
				p.calls,
				p.errors,
				formatDuration(p.timedTurns ? p.modelMs : null),
				formatDuration(p.timedTools ? p.toolMs : null),
				formatCount(p.output),
			]),
		),
		table(
			text("models"),
			r.models.map((m) => [
				`${modelLabel(m.provider, m.model)} · ${m.thinking}`,
				m.turns,
				m.errors,
				formatDuration(m.timed ? m.ms : null),
				formatCount(m.input),
				formatCount(m.cacheRead),
				formatCount(m.cacheWrite),
				formatCount(m.output),
				m.reasoningRecords ? `${m.reasoningRecords < m.turns ? "≥" : ""}${formatCount(m.reasoning)}` : null,
			]),
		),
		table(
			text("tools"),
			r.tools.map((t) => [t.name, t.calls, t.errors, formatDuration(t.timed ? t.ms : null)]),
		),
		table(
			text("loops"),
			r.loops.map((l) => [l.kind, l.mode, l.outcome, l.steps, l.turns]),
		),
		table(
			text("children"),
			r.children.map((c) => [c.role, c.model, c.status, formatCount(c.input), formatCount(c.output)]),
		),
		table(
			text("slowest"),
			r.slowest.map((t) => [
				`T${t.turn}`,
				`P${t.prompt}`,
				formatDuration(t.ms),
				formatCount(t.output),
				t.tools.join(", "),
			]),
		),
		text("note"),
	]
		.filter(Boolean)
		.join("\n\n");
}
