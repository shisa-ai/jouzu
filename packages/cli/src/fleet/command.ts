import { join } from "node:path";
import { parseArgs } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { z } from "zod";
import { catalogText, defaultCatalog } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import type { JouzuPaths } from "../paths.js";
import { loadRun, pruneRuns, readCandidate } from "./dispatch.js";
import { evaluate, offline, rootFor } from "./eval.js";
import { gateway } from "./inference.js";
import { aboutRecipe, describeCalls, FleetLibrary } from "./library.js";
import { builtin, catalog, compile, selectors } from "./recipe.js";
import { Fleet } from "./runtime.js";
import { scripted } from "./scripted.js";

type Message = (key: string, args?: Record<string, string>) => string;

function help(t: Message, bundle?: CatalogBundle) {
	const recipes = catalog.map((name) => {
		const recipe = builtin(name);
		return `  ${name.padEnd(12)} ${aboutRecipe(recipe, bundle)} (${describeCalls(recipe, bundle)})`;
	});
	return [
		t("cliIntro"),
		"",
		"  jouzu workflow test NAME [--json]",
		`      ${t("cliTest")}`,
		"  jouzu workflow replay RUN_ID [--selector NAME] [--json]",
		`      ${t("cliReplay")}`,
		"  jouzu workflow eval --suite coding-small --workflow NAME|matrix [--split dev|held-out] [--repeats N] [--seed N] [--json]",
		`      ${t("cliEval")}`,
		"",
		t("cliLive"),
		"  --live --source ID --model ID --tokens N [--effort low|high] [--timeout-ms N] [--output N] [--final-model ID]",
		"",
		t("cliRecipes"),
		...recipes,
		"",
		t("cliSelectors", { names: selectors.join(", ") }),
	].join("\n");
}

type Offline = ReturnType<typeof offline>;
type Evaluation = Awaited<ReturnType<typeof evaluate>>;

function describeOffline(result: Offline, t: Message) {
	const status = t(`status${result.status[0].toUpperCase()}${result.status.slice(1)}`);
	const lines = [t("cliRun", { id: result.id, status })];
	if (result.selected) lines.push(t("cliSelected", { id: result.selected }));
	const final = result.verification.applied ?? result.verification.final;
	if (final?.length) lines.push(t("passed", { ratio: `${final.filter((c) => c.passed).length}/${final.length}` }));
	for (const d of result.decisions)
		lines.push(t("decision", { order: d.order.join(", "), outcome: d.pick ?? t("abstained"), reason: d.reason }));
	if (result.summary) lines.push(result.summary);
	if (result.preview?.trim()) lines.push("", result.preview.trimEnd());
	return lines.join("\n");
}
function describeEvaluation({ manifest, rows, report }: Evaluation, root: string, t: Message) {
	const { live } = manifest.options;
	const cost = (value: number | null) => {
		if (value !== null) return `$${Number(value.toPrecision(4))}`;
		return live ? t("unknown") : "-";
	};
	const table = [
		["cliRecipe", "cliPassed", "cliRate", "cliCalls", "cliCost"].map((key) => t(key)),
		...Object.entries(report.arms).map(([name, arm]) => [
			name,
			`${arm.successes}/${arm.assigned}`,
			arm.passRate === null ? "-" : `${Math.round(arm.passRate * 100)}%`,
			String(rows.filter((r) => r.arm === name).reduce((total, r) => total + r.charges.length, 0)),
			cost(arm.usage.cost),
		]),
	];
	const widths = table[0].map((_, i) => Math.max(...table.map((row) => visibleWidth(row[i]))));
	const line = (row: string[]) =>
		row
			.map((cell, i) => {
				const space = " ".repeat(widths[i] - visibleWidth(cell));
				return i ? space + cell : cell + space;
			})
			.join("  ")
			.trimEnd();
	return [
		live ? t("cliLiveResults", { model: live.model }) : t("cliSimulated"),
		"",
		...table.map(line),
		"",
		t("cliReport", { path: join(root, "reports", `${manifest.id}.json`) }),
	].join("\n");
}
/** Text for people, or JSON with --json. */
export async function workflowOutput(paths: JouzuPaths, args: string[], bundle?: CatalogBundle): Promise<string> {
	const t: Message = (key, values) =>
		catalogText(bundle ?? defaultCatalog(), `jouzu.cli.workflow.fleet.${key}`, values);
	const json = args.includes("--json");
	const rest = args.filter((arg) => arg !== "--json");
	if (!rest.length || rest.includes("--help") || rest.includes("-h")) return help(t, bundle);
	if (!["test", "replay", "eval"].includes(rest[0])) throw Error(t("cliUnknown", { name: rest[0] }));
	const result: Offline | Evaluation = await workflowCommand(paths, rest);
	if (json) return JSON.stringify(result, null, 2);
	return "manifest" in result ? describeEvaluation(result, rootFor(paths), t) : describeOffline(result, t);
}
export async function workflowCommand(paths: JouzuPaths, args: string[]) {
	const [op, ...rest] = args;
	const str = { type: "string" as const };
	const { values: v, positionals } = parseArgs({
		args: rest,
		allowPositionals: true,
		strict: true,
		options: {
			workflow: str,
			suite: str,
			split: str,
			repeats: str,
			seed: str,
			live: { type: "boolean" },
			source: str,
			model: str,
			"final-model": str,
			tokens: str,
			"timeout-ms": str,
			output: str,
			effort: str,
			selector: str,
		},
	});
	const root = rootFor(paths);
	pruneRuns(root);
	const option = <T>(name: string, schema: z.ZodType<T>, value: unknown): T => {
		const parsed = schema.safeParse(value);
		if (parsed.success) return parsed.data;
		if (value === undefined) throw Error(`--${name} is required. See jouzu workflow --help.`);
		throw Error(`--${name}: ${parsed.error.issues[0].message}`);
	};
	const number = (name: string, x: unknown, max: number) =>
		option(
			name,
			z.preprocess((n) => (n === undefined ? n : Number(n)), z.number().int().min(1).max(max)),
			x,
		);
	const live = v.live
		? {
				source: option("source", z.string().min(1), v.source),
				model: option("model", z.string().min(1), v.model),
				effort: option("effort", z.enum(["low", "high"]), v.effort ?? "low"),
				budget: number("tokens", v.tokens, 100000000),
				deadlineMs: number("timeout-ms", v["timeout-ms"] ?? 1800000, 86400000),
				output: number("output", v.output ?? 2048, 8192),
				final: v["final-model"],
			}
		: undefined;
	if (
		!live &&
		["source", "model", "final-model", "effort", "tokens", "timeout-ms", "output"].some((k) => Object.hasOwn(v, k))
	)
		throw Error("Provider options require --live and a token budget.");
	if (op === "test" && positionals.length === 1 && !Object.keys(v).length) {
		const recipe = new FleetLibrary(paths).get(positionals[0]);
		const result = await Fleet.create(scripted(root, recipe)).execute();
		if (!["verified", "reviewed", "approval"].includes(result.status)) throw Error(result.error ?? result.summary);
		return offline(root, result.id);
	}
	if (op === "replay" && positionals.length === 1) {
		if ([v.workflow, v.suite, v.split, v.repeats, v.seed, v["final-model"]].some((x) => x !== undefined))
			throw Error("Replay takes a run ID, selector and optional live inference settings.");
		const id = positionals[0],
			selector = v.selector ? option("selector", z.enum(selectors), v.selector) : undefined;
		if (!live) return offline(root, id, selector);
		const previous = loadRun(root, id);
		const recipe = structuredClone(previous.recipe);
		const step = compile(recipe).select;
		if (!step || !selector) throw Error("Specify a selector and a Compare run.");
		step.strategy = selector;
		delete step.finalRole;
		recipe.limits.output = live.output;
		const { roles, driver } = gateway(paths, live);
		const result = await Fleet.replay(
			{
				root,
				recipe,
				roles,
				driver,
				files: readCandidate(root, previous, "base"),
				task: previous.task,
				owner: { sessionId: "evaluation", branchId: "replay", id, revision: 1 },
				seed: previous.seed,
			},
			previous,
		).execute();
		if (result.status === "failed") throw Error(result.error);
		return offline(root, result.id);
	}
	if (v["final-model"] !== undefined && v.workflow !== "matrix")
		throw Error("--final-model requires --workflow matrix.");
	if (v.workflow === "review" || v.workflow === "research")
		throw Error("Coding grades require a patch. Use workflow test for a read-only recipe.");
	if (op === "eval" && v.suite !== "coding-small") throw Error("--suite: the only suite is coding-small.");
	if (op !== "eval" || positionals.length || v.selector)
		throw Error(`Unexpected arguments for workflow ${op}. See jouzu workflow --help.`);
	return evaluate(
		paths,
		{
			workflow: option("workflow", z.enum([...catalog, "matrix"]), v.workflow),
			split: option("split", z.enum(["dev", "held-out"]), v.split ?? "dev"),
			seed: number("seed", v.seed ?? 351, 2147483647),
			repeats: number("repeats", v.repeats ?? 1, 20),
			live,
		},
		(line) => process.stderr.write(`${line}\n`),
	);
}
