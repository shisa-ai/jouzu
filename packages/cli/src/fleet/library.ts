import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { catalogText, defaultCatalog } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import type { JouzuPaths } from "../paths.js";
import { validatePrivateDirectory, writeFilePrivateAtomic } from "../private-fs.js";
import { sanitizeTerminalText } from "../terminal-layout.js";
import type { Check, Roles, Run } from "./dispatch.js";
import {
	automaticSuites,
	builtin,
	callRange,
	catalog,
	compile,
	formatCommand,
	parseCommand,
	parseRecipe,
	type Recipe,
} from "./recipe.js";

export class FleetLibrary {
	private readonly dir: string;
	constructor(private readonly paths: JouzuPaths) {
		this.dir = join(paths.configDir, "fleet");
	}
	private validateDirectory() {
		validatePrivateDirectory(this.paths.configDir);
		validatePrivateDirectory(this.dir);
	}
	private file(name: string) {
		if (!/^[a-z][a-z0-9_-]{0,47}$/.test(name)) throw Error("Invalid Fleet recipe name.");
		this.validateDirectory();
		const path = join(this.dir, `recipe-${name}.json`);
		const stat = lstatSync(path, { throwIfNoEntry: false });
		if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error(`Unsafe Fleet recipe file: ${name}`);
		return { path, stat };
	}
	list(): Recipe[] {
		return this.names().map((name) => this.get(name));
	}
	/** Every recipe, with a reason in place of any that cannot be read. */
	entries(): { name: string; path: string; recipe?: Recipe; error?: string }[] {
		return this.names().map((name) => {
			const path = join(this.dir, `recipe-${name}.json`);
			try {
				return { name, path, recipe: this.get(name) };
			} catch (e) {
				const cause = e instanceof Error && e.cause instanceof Error ? e.cause : e;
				return { name, path, error: field(cause instanceof Error ? cause.message : String(cause), 400) };
			}
		});
	}
	private names(): string[] {
		this.validateDirectory();
		const names = new Set<string>(catalog);
		if (existsSync(this.dir))
			for (const file of readdirSync(this.dir).sort()) {
				const match = /^recipe-(.+)\.json$/.exec(file);
				if (match) names.add(match[1]);
			}
		return [...names];
	}
	get(name: string): Recipe {
		const { path, stat } = this.file(name);
		if (!stat) {
			const id = catalog.find((id) => id === name);
			if (!id) throw Error(`Unknown Fleet recipe: ${name}`);
			return builtin(id);
		}
		try {
			const recipe = parseRecipe(JSON.parse(readFileSync(path, "utf8")));
			if (recipe.name === name) return recipe;
		} catch (error) {
			throw Error(`Cannot read Fleet recipe: ${name}`, { cause: error });
		}
		throw Error(`Fleet recipe name does not match its file: ${name}`);
	}
	save(recipe: Recipe): void {
		const parsed = parseRecipe(recipe);
		const { path } = this.file(parsed.name);
		writeFilePrivateAtomic(path, `${JSON.stringify(parsed, null, 2)}\n`, this.paths.configDir);
	}
}

// Only the adapter inserts line breaks. Keep evidence distinct from action labels.
function clip(value: string, max: number) {
	if (value.length <= max) return value;
	return `${value.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/u, "")}…`;
}
function field(value: string, max = 180) {
	return sanitizeTerminalText(clip(value, max).replace(/[\r\n\t\p{Zl}\p{Zp}]/gu, " ")).replace(
		/\p{Bidi_Control}/gu,
		"",
	);
}
// Keep numeric limits and revisions exact, without locale grouping or rounding.
function messages(bundle: CatalogBundle) {
	return (key: string, args?: Record<string, string>) => catalogText(bundle, `jouzu.cli.workflow.fleet.${key}`, args);
}
type Message = ReturnType<typeof messages>;

const capital = (value: string) => value.replace(/(?:^|-)([a-z])/g, (_, c: string) => c.toUpperCase());
const minutes = (ms: number, t: Message) => t("minutes", { count: String(Math.round(ms / 6000) / 10) });

/** Which built-in explains this recipe: itself, or for a custom one, the kind it follows. */
function basis(recipe: Recipe) {
	const kind = compile(recipe).kind;
	const name = catalog.find((id) => id === recipe.name && compile(builtin(id)).kind === kind);
	return name ?? kind;
}
export function aboutRecipe(recipe: Recipe, bundle: CatalogBundle = defaultCatalog()): string {
	return messages(bundle)(`about${capital(basis(recipe))}`);
}
function range(recipe: Recipe) {
	const { min, max } = callRange(recipe);
	return min === max ? String(max) : `${min}–${max}`;
}
export function describeCalls(recipe: Recipe, bundle: CatalogBundle = defaultCatalog()): string {
	const calls = range(recipe);
	return calls === "1" ? messages(bundle)("oneCall") : messages(bundle)("calls", { range: calls });
}
function steps(recipe: Recipe, t: Message): string[] {
	const { select, parallel } = compile(recipe);
	return recipe.steps.flatMap((step): string[] => {
		switch (step.op) {
			case "parallel":
				if (select?.strategy === "adaptive") return [t("stepWrite", { role: step.role })];
				return [t("stepWorkers", { count: String(step.count), role: step.role })];
			case "run":
				return [t(`step${capital(step.mode === "implement" ? "write" : step.mode)}`, { role: step.role })];
			case "review":
				return [t(`step${capital(step.mode)}`, { count: String(step.count), role: step.role })];
			case "check":
				return [t(step.inputs === "winner" ? "stepCheckResult" : "stepCheck")];
			case "select": {
				const { role, strategy } = step;
				if (strategy === "adaptive") {
					if ((parallel?.count ?? 1) < 2) return [];
					return [t("stepAdaptive", { count: String((parallel?.count ?? 1) - 1), role })];
				}
				if (strategy === "checks") return [t("stepSelectChecks")];
				if (strategy === "single" && step.checksFirst) return [t("stepSelectSingle", { role })];
				return [t("stepSelect", { role: step.finalRole ? `${role}, ${step.finalRole}` : role, strategy })];
			}
			case "repeat":
				return [t("stepRepeat", { rounds: String(step.rounds) })];
			case "plan":
				return [t("stepPlan", { role: step.role })];
			case "approve":
				return [t("stepApprove")];
			default:
				return [t("stepApply")];
		}
	});
}
function limitLines(recipe: Recipe, t: Message) {
	const { limits: l } = recipe;
	return [
		t("callsLine", { range: range(recipe), retries: String(l.retries) }),
		t("limits", { time: minutes(l.timeoutMs, t), tokens: l.tokens.toLocaleString("en-US"), starts: String(l.starts) }),
		l.usd === undefined ? t("noCap") : t("cap", { amount: `$${l.usd}` }),
	];
}
function checkLines(recipe: Recipe, t: Message, resolved: boolean) {
	const names = new Set(compile(recipe).steps.flatMap((step) => (step.op === "check" ? [step.suite] : [])));
	if (!names.size) return [t("noChecks")];
	const automatic = new Set(automaticSuites(recipe));
	const lines = [...names].flatMap((name) =>
		recipe.suites[name].map((argv) => {
			if (!automatic.has(name)) return clip(formatCommand(argv.map((arg) => field(arg, 240))), 320);
			return t(resolved ? "checksPython" : "checksAuto");
		}),
	);
	return [t("checks", { command: [...new Set(lines)].join(" · ") })];
}
function resultLine(recipe: Recipe, t: Message) {
	const { kind, approve, autoApply } = compile(recipe);
	if (kind === "review" || kind === "research") return t("resultRead");
	return t(autoApply ? "resultAutoApply" : approve ? "resultApprove" : "resultPreview");
}
/** What the recipe is for and what it will do, before an assignment exists. */
export function recipePage(recipe: Recipe, bundle: CatalogBundle = defaultCatalog()): string {
	const t = messages(bundle);
	return [
		aboutRecipe(recipe, bundle),
		t(`use${capital(basis(recipe))}`),
		"",
		...steps(recipe, t).map((line, i) => `${i + 1}. ${line}`),
		"",
		resultLine(recipe, t),
		...checkLines(recipe, t, false),
		...limitLines(recipe, t),
		t("uses", { agents: [...compile(recipe).roles.keys()].join(", ") || t("none") }),
	].join("\n");
}
/** What a launch will use, with each agent resolved to a model. */
export function describeRecipe(recipe: Recipe, roles?: Roles, bundle: CatalogBundle = defaultCatalog()): string {
	const t = messages(bundle);
	const lines = [
		`${recipe.name}: ${aboutRecipe(recipe, bundle)}`,
		resultLine(recipe, t),
		...checkLines(recipe, t, true),
		...limitLines(recipe, t),
	];
	for (const [id, access] of compile(recipe).roles) {
		const role = roles && Object.hasOwn(roles, id) ? roles[id] : undefined;
		const details = role
			? t("roleDetails", { model: field(role.model), effort: field(role.effort) })
			: t("missingRole");
		lines.push(t(access === "write" ? "roleWrite" : "roleRead", { id, details }));
	}
	return clip(lines.join("\n"), 4096);
}

export type RecipeSetting = "workers" | "checks" | "minutes" | "tokens";
/** The settings people change most, readable without editing JSON. Empty for an invalid draft. */
export function recipeSettings(text: string): { key: RecipeSetting; value: string }[] {
	let recipe: Recipe;
	try {
		recipe = parseRecipe(JSON.parse(text));
	} catch {
		return [];
	}
	const { parallel } = compile(recipe);
	const suites = Object.values(recipe.suites);
	const automatic = automaticSuites(recipe).length === suites.length;
	return [
		...(parallel ? [{ key: "workers" as const, value: String(parallel.count) }] : []),
		// One command can stand for the whole recipe only when it has a single one.
		...(suites.length && (automatic || new Set(suites.map((suite) => JSON.stringify(suite))).size === 1)
			? automatic || suites[0].length === 1
				? [{ key: "checks" as const, value: automatic ? "" : formatCommand(suites[0][0]) }]
				: []
			: []),
		{ key: "minutes", value: String(recipe.limits.timeoutMs / 60000) },
		{ key: "tokens", value: String(recipe.limits.tokens) },
	];
}
export function settingRange(key: RecipeSetting) {
	return {
		checks: undefined,
		workers: { min: "1", max: "8" },
		minutes: { min: "0.1", max: "1440" },
		tokens: { min: "1", max: "100,000,000" },
	}[key];
}
export function changeRecipe(text: string, key: RecipeSetting, value: string): string {
	const recipe = parseRecipe(JSON.parse(text));
	const input = value.trim();
	if (key === "checks") {
		const suite = input ? [parseCommand(input)] : builtin("solo").suites.project;
		for (const name of Object.keys(recipe.suites)) recipe.suites[name] = suite;
	} else {
		const amount = Number(input.replaceAll(",", ""));
		if (!input || !Number.isFinite(amount)) throw Error(`Enter a number for ${key}.`);
		if (key === "minutes") recipe.limits.timeoutMs = Math.round(amount * 60000);
		else if (key === "tokens") recipe.limits.tokens = amount;
		else for (const step of recipe.steps) if (step.op === "parallel") step.count = amount;
	}
	return JSON.stringify(parseRecipe(recipe), null, 2);
}

/** The step a running workflow is on, from its unfinished model calls. */
function currentStage(run: Run, t: Message) {
	const active = run.attempts.filter((a) => !a.answer && !a.error);
	const key = (active[0] ?? run.attempts.at(-1))?.key ?? "";
	if (!active.length) return t("stageChecking");
	if (key.startsWith("worker-")) {
		const plan = compile(run.recipe);
		const total = plan.select?.strategy === "adaptive" && run.attempts.every((a) => a.key === "worker-0") ? 1 : plan.n;
		const done = Object.keys(run.candidates).filter((id) => id.startsWith("worker-")).length;
		if (total > 1) return t("stageWorkers", { done: String(done), total: String(total) });
	}
	if (/^(?:worker|part|integrated|self)/.test(key)) return t("stageWriting");
	if (/^(?:judge|score|cross)/.test(key)) return t("stageComparing");
	if (/^repair/.test(key)) return t("stageRepairing");
	if (/^(?:review|decide|confirm)/.test(key)) return t("stageReviewing");
	return t("stageWorking");
}
export function describeStatus(run: Run, bundle: CatalogBundle = defaultCatalog(), withCalls = false): string {
	const t = messages(bundle);
	const status = t(`status${capital(run.status)}`);
	if (!withCalls) return status;
	const parts = [status];
	if (run.status === "running") parts.push(currentStage(run, t));
	return [...parts, t("callsUsed", { count: String(run.attempts.length) })].join(" · ");
}
function next(run: Run, t: Message): string {
	if (run.source) return t("nextReplay");
	switch (run.status) {
		case "ready":
			return t("nextReady");
		case "running":
			return t("nextRunning");
		case "paused":
			return t("nextPaused");
		case "approval":
			return t(compile(run.recipe).autoApply ? "nextApproveApply" : "nextApprove");
		case "verified":
			return t(run.destination ? "nextApply" : "nextPreview");
		case "applying":
			return t("nextApplying");
		case "applied":
			return t("nextApplied");
		case "reviewed":
			return t("nextResult");
		case "abstained":
		case "failed":
			return t("nextRetry");
		case "cancelled":
		case "accepted":
			return t("nextDone");
	}
}
const ratio = (results: Check[]) => `${results.filter((c) => c.passed).length}/${results.length}`;
/** The line of check output that names the failure, not the first line of a traceback. */
function failureLine(output: string) {
	const lines = output.split(/[\r\n]+/).filter((line) => line.trim());
	return (
		[...lines]
			.reverse()
			.find((line) => /error|exception|assert|fail|not ok|not found|timed out|cancelled/i.test(line)) ??
		lines.at(-1) ??
		""
	);
}
function checks(results: Check[], t: Message, brief = false) {
	if (!results.length) return t("noResults");
	const failed = results.find((c) => !c.passed);
	if (!failed) return t("passed", { ratio: ratio(results) });
	return t("failed", {
		ratio: ratio(results),
		output: field((brief ? failureLine(failed.output) : failed.output).trim()) || t("noOutput"),
	});
}
/** One line for a set of check results, such as "2/3 passed · failed: AssertionError". */
export const describeChecks = (results: Check[], bundle: CatalogBundle = defaultCatalog()) =>
	checks(results, messages(bundle), true);
export function describeRun(run: Run, bundle: CatalogBundle = defaultCatalog(), fullDetails = false): string {
	const t = messages(bundle);
	// Tools receive a bounded excerpt. The scrollable page is where users read the actual result.
	const detail = (value: string, max?: number) => field(value, fullDetails ? value.length : max);
	const section = (key: string, lines: string[]) => (lines.length ? ["", t(key), ...lines] : []);
	const plan = compile(run.recipe);
	const verification = { ...run.verification };
	for (const c of Object.values(run.candidates)) if (c.checks.length) verification[`common.${c.id}`] ??= c.checks;

	const status = describeStatus(run, bundle, run.status === "running");
	const final = verification.applied ?? verification.final;
	const headline = run.error
		? t("outcome", { status, detail: detail(run.error, 480) })
		: run.selected && final?.length
			? t("outcomeChecks", { status, id: field(run.selected), results: checks(final, t, true) })
			: run.status === "abstained" && run.summary
				? t("outcome", { status, detail: detail(run.summary, 640) })
				: status;
	const lines = [headline, t("next", { action: next(run, t) }), t("assignment", { task: detail(run.task, 360) })];

	const r = run.report;
	if (run.summary && !r && run.status !== "abstained")
		lines.push(...section(plan.kind === "research" ? "answer" : "summary", [detail(run.summary, 640)]));
	if (r) {
		const id = field(r.revision.id);
		const report = t("report", { id, detail: detail(r.summary) });
		const findings = fullDetails ? r.findings : r.findings.slice(0, 12);
		const clean = r.complete && !r.findings.length;
		const body = [clean ? t("noFindings") : r.exhausted ? t("exhausted", { report }) : report];
		for (const f of findings) {
			body.push(
				`${field(f.id)} (${field(f.severity)}, ${field(f.reviewer)}, ${field(f.revision)}): ${detail(f.location)} · ${detail(f.requirement)} · ${detail(f.failure)} · ${detail(f.evidence)}`,
			);
		}
		if (r.findings.length > findings.length)
			body.push(t("moreFindings", { count: String(r.findings.length - findings.length) }));
		for (const d of fullDetails ? r.dispositions : r.dispositions.slice(0, 12)) {
			const target = d.disposition === "duplicate" ? ` → ${field(d.duplicateOf)}` : "";
			body.push(`${field(d.id)}: ${field(d.disposition)}${target} · ${detail(d.rationale)}`);
		}
		for (const key of ["unresolved", "resolved", "regressions"] as const)
			if (r[key].length) body.push(t(key, { ids: detail(r[key].join(", ") || t("none"), 400) }));
		for (const item of fullDetails ? r.followUps : r.followUps.slice(0, 8))
			body.push(t("followUp", { item: detail(item) }));
		lines.push(...section("findings", body));
	}
	if (run.preview !== undefined) lines.push(...section("changes", previewLines(run.preview, fullDetails, t)));

	const attempts: string[] = [];
	for (const c of Object.values(run.candidates)) {
		if (c.id === "base") continue;
		const results = c.checks.length ? c.checks : c.id === run.selected ? (final ?? []) : [];
		const marker = c.id === run.selected ? "→" : " ";
		attempts.push(`${marker} ${field(c.id)}: ${checks(results, t, true)}`);
		if (c.ignored) attempts.push(`    ${t("ignoredEdits", { files: detail(c.ignored.join(", "), 400) })}`);
	}
	for (const [id, reason] of Object.entries(run.missing ?? {}))
		attempts.push(`  ${field(id)}: ${t("noPatch", { reason: detail(reason, 240) })}`);
	lines.push(...section("attempts", attempts));

	const decisions = run.decisions.map((d) => {
		const outcome = d.score !== undefined ? t("score", { value: String(d.score) }) : field(d.pick ?? t("abstained"));
		return t("decision", {
			order: d.order.map((id) => field(id)).join(", "),
			outcome: d.tie ? t("tie", { outcome }) : outcome,
			reason: detail(d.reason),
		});
	});
	lines.push(...section("why", decisions));
	lines.push(...section("usage", usageLines(run, t)));

	const technical = [
		...(run.source ? [t("replaySource", { source: field(run.source) })] : []),
		t("runId", { id: field(run.id), status: field(run.status) }),
		t("recipe", { name: field(run.recipe.name), revision: field(run.recipeRevision) }),
		t("owner", { id: field(run.owner.id), revision: String(run.owner.revision) }),
	];
	for (const id of plan.roles.keys()) {
		const role = run.roles[id];
		if (role) technical.push(t("runRole", { id, model: field(role.model), revision: field(role.revision) }));
	}
	for (const [name, results] of Object.entries(verification))
		technical.push(t("checkRecord", { name: field(name), results: checks(results, t) }));
	for (const c of Object.values(run.candidates)) {
		const revision = t("revision", { id: field(c.id), hash: field(c.hash) });
		technical.push(c.parent ? t("fromParent", { revision, parent: field(c.parent) }) : revision);
	}
	lines.push(...section("technical", technical));
	const evidence = lines.join("\n");
	return fullDetails ? evidence : clip(evidence, 16384);
}
function previewLines(value: string, full: boolean, t: Message): string[] {
	if (!value.trim()) return [t("noChanges")];
	if (!full) {
		const lines = clip(value, 3000).split("\n");
		return [...lines.slice(0, 60).map((line) => `  | ${field(line, 320)}`), ...(lines.length > 60 ? ["  | …"] : [])];
	}
	// Quote control characters and bidi overrides rather than silently hiding edits.
	return value.split("\n").map(
		(line) =>
			`  | ${JSON.stringify(line)
				.slice(1, -1)
				.replace(
					/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu,
					(c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
				)}`,
	);
}
function usageLines(run: Run, t: Message): string[] {
	const costs = run.attempts
		.map((a) => a.answer?.charge.cost)
		.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
	let amount = t("unknown");
	if (costs.length) {
		amount = `$${Number(costs.reduce((a, b) => a + b, 0).toPrecision(10))}`;
		if (costs.length < run.attempts.length) amount = t("partialCost", { amount });
	}
	let tokens: number | undefined = 0;
	for (const { answer } of run.attempts) {
		if (answer?.charge.input == null || answer.charge.output == null) {
			tokens = undefined;
			break;
		}
		tokens += answer.charge.input + answer.charge.output;
	}
	return [
		t("spend", { amount }),
		t("callsTotal", { count: String(run.attempts.length), limit: String(run.recipe.limits.starts) }),
		t("tokens", {
			used: tokens === undefined ? t("unknown") : tokens.toLocaleString("en-US"),
			limit: run.recipe.limits.tokens.toLocaleString("en-US"),
		}),
	];
}
