import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { catalogText, defaultCatalog } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import type { JouzuPaths } from "../paths.js";
import { validatePrivateDirectory, writeFilePrivateAtomic } from "../private-fs.js";
import { sanitizeTerminalText } from "../terminal-layout.js";
import type { Check, Roles, Run } from "./dispatch.js";
import { builtin, catalog, compile, parseRecipe, type Recipe, type Step } from "./recipe.js";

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
		this.validateDirectory();
		const names = new Set<string>(catalog);
		if (existsSync(this.dir))
			for (const file of readdirSync(this.dir).sort()) {
				const match = /^recipe-(.+)\.json$/.exec(file);
				if (match) names.add(match[1]);
			}
		return [...names].map((name) => this.get(name));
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

function stage(step: Step, t: Message): string {
	switch (step.op) {
		case "parallel":
			return `${step.count} × ${step.role} (${step.diversity})`;
		case "run":
			return `${step.mode}: ${step.role}`;
		case "review":
			return `${step.mode}: ${step.count} × ${step.role}`;
		case "select": {
			if (step.strategy === "checks") return t("selectChecks");
			let selection = `${step.strategy}: ${step.role}`;
			if (step.finalRole) selection = t("finalRole", { selection, role: step.finalRole });
			return step.allowAbstain ? t("mayAbstain", { selection }) : selection;
		}
		case "repeat":
			return t("repeat", { rounds: String(step.rounds) });
		case "check":
			return t("check", { inputs: step.inputs, suite: step.suite });
		case "plan":
			return t("plan", { role: step.role });
		default:
			return step.op;
	}
}
export function describeRecipe(recipe: Recipe, roles?: Roles, catalog: CatalogBundle = defaultCatalog()): string {
	const t = messages(catalog);
	const plan = compile(recipe),
		l = recipe.limits;
	const lines = [
		`${recipe.name} · ${plan.kind} · ${plan.steps.map((step) => stage(step, t)).join(" → ")}`,
		t(
			["review", "research"].includes(plan.kind)
				? "readOnly"
				: plan.autoApply
					? "autoApply"
					: plan.approve
						? "manualApproval"
						: "manualApply",
		),
		t("limits", {
			starts: String(l.starts),
			concurrency: String(l.concurrency),
			timeout: String(l.timeoutMs),
			retries: String(l.retries),
		}),
		t("budget", {
			tokens: String(l.tokens),
			output: String(l.output),
			cap: l.usd === undefined ? t("noCap") : t("cap", { amount: `$${l.usd}` }),
			days: String(l.retentionDays),
		}),
	];
	for (const [id, access] of plan.roles) {
		const role = roles && Object.hasOwn(roles, id) ? roles[id] : undefined;
		const details = role
			? t("roleDetails", { model: field(role.model), effort: field(role.effort), revision: field(role.revision) })
			: t("missingRole");
		lines.push(t("role", { id, access, details }));
	}
	const suites = new Set(plan.steps.filter((s) => s.op === "check").map((s) => s.suite));
	if (!suites.size) lines.push(t("noChecks"));
	for (const name of suites) {
		const commands = recipe.suites[name];
		lines.push(t("suite", { name, count: String(commands.length) }));
		for (const argv of commands)
			lines.push(`  ${clip(argv.map((arg) => JSON.stringify(field(arg, 240))).join(" "), 320)}`);
	}
	return clip(lines.join("\n"), 4096);
}
function next(run: Run, t: Message): string {
	if (run.source) return t("nextReplay");
	switch (run.status) {
		case "ready":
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
function checks(results: Check[], t: Message) {
	if (!results.length) return t("noResults");
	const failed = results.find((c) => !c.passed);
	const ratio = `${results.filter((c) => c.passed).length}/${results.length}`;
	return failed ? t("failed", { ratio, output: field(failed.output) }) : t("passed", { ratio });
}
export function describeRun(run: Run, catalog: CatalogBundle = defaultCatalog(), fullDetails = false): string {
	const t = messages(catalog);
	// Tools receive a bounded excerpt. The scrollable group is where users read the actual result.
	const detail = (value: string, max?: number) => field(value, fullDetails ? value.length : max);
	const costs = run.attempts
		.map((a) => a.answer?.charge.cost)
		.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
	let amount = t("unknown");
	if (costs.length) {
		amount = `$${Number(costs.reduce((a, b) => a + b, 0).toPrecision(10))}`;
		if (costs.length < run.attempts.length) amount = t("partialCost", { amount });
	}
	let tokens: number | undefined = 0;
	for (const a of run.attempts) {
		const charge = a.answer?.charge;
		if (charge?.input == null || charge.output == null) {
			tokens = undefined;
			break;
		}
		tokens += charge.input + charge.output;
	}
	const lines = [
		t("status", { id: field(run.id), status: field(run.status) }),
		t("next", { action: next(run, t) }),
		t("assignment", { task: detail(run.task, 360) }),
		t("recipe", { name: field(run.recipe.name), revision: field(run.recipeRevision) }),
		t("owner", { id: field(run.owner.id), revision: String(run.owner.revision) }),
		t("spend", { amount, coverage: `${costs.length}/${run.attempts.length}`, limit: String(run.recipe.limits.starts) }),
		t("tokens", {
			used: tokens === undefined ? t("unknown") : String(tokens),
			limit: String(run.recipe.limits.tokens),
		}),
		t("selected", { id: field(run.selected ?? t("none")) }),
	];
	if (run.source) lines.push(t("replaySource", { source: field(run.source) }));
	if (run.error) lines.push(t("runError", { detail: detail(run.error, 480) }));
	if (run.summary) lines.push(t("summary", { detail: detail(run.summary, 640) }));
	for (const id of compile(run.recipe).roles.keys()) {
		const role = run.roles[id];
		if (role) lines.push(t("runRole", { id, model: field(role.model), revision: field(role.revision) }));
	}
	const verification = { ...run.verification };
	for (const c of Object.values(run.candidates)) {
		const revision = t("revision", { id: field(c.id), hash: field(c.hash) });
		lines.push(c.parent ? t("fromParent", { revision, parent: field(c.parent) }) : revision);
		if (c.checks.length) verification[`common.${c.id}`] ??= c.checks;
	}
	for (const [name, results] of Object.entries(verification))
		lines.push(t("checks", { name: field(name), results: checks(results, t) }));
	if (!fullDetails && run.preview !== undefined) {
		const preview = clip(run.preview, 3000).split("\n");
		lines.push(t("previewTitle"), ...preview.slice(0, 60).map((line) => `  | ${field(line, 320)}`));
		if (preview.length > 60) lines.push("  | …");
	}
	for (const d of run.decisions) {
		const outcome = d.score !== undefined ? t("score", { value: String(d.score) }) : field(d.pick ?? t("abstained"));
		lines.push(
			t("decision", {
				key: field(d.key),
				order: d.order.map((id) => field(id)).join(", "),
				outcome: d.tie ? t("tie", { outcome }) : outcome,
				reason: detail(d.reason),
			}),
		);
	}
	const r = run.report;
	if (r) {
		const report = t("report", { id: field(r.revision.id), detail: detail(r.summary) });
		lines.push(r.exhausted ? t("exhausted", { report }) : report);
		for (const key of ["unresolved", "resolved", "regressions"] as const)
			lines.push(t(key, { ids: detail(r[key].join(", ") || t("none"), 400) }));
		const findings = fullDetails ? r.findings : r.findings.slice(0, 12);
		for (const f of findings)
			lines.push(
				`${field(f.id)} (${field(f.severity)}, ${field(f.reviewer)}, ${field(f.revision)}): ${detail(f.location)} · ${detail(f.requirement)} · ${detail(f.failure)} · ${detail(f.evidence)}`,
			);
		if (r.findings.length > findings.length)
			lines.push(t("moreFindings", { count: String(r.findings.length - findings.length) }));
		for (const d of fullDetails ? r.dispositions : r.dispositions.slice(0, 12)) {
			const target = d.disposition === "duplicate" ? ` → ${field(d.duplicateOf)}` : "";
			lines.push(`${field(d.id)}: ${field(d.disposition)}${target} · ${detail(d.rationale)}`);
		}
		for (const item of fullDetails ? r.followUps : r.followUps.slice(0, 8))
			lines.push(t("followUp", { item: detail(item) }));
	}
	const evidence = lines.join("\n");
	if (!fullDetails) return clip(evidence, 16384);
	if (run.preview === undefined) return evidence;
	// Quote control characters and bidi overrides rather than silently hiding edits.
	const preview = run.preview.split("\n").map(
		(line) =>
			`  | ${JSON.stringify(line)
				.slice(1, -1)
				.replace(
					/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu,
					(c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
				)}`,
	);
	return [evidence, t("previewTitle"), ...preview].join("\n");
}
