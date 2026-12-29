import { parseArgs } from "node:util";
import { z } from "zod";
import type { JouzuPaths } from "../paths.js";
import { loadRun, pruneRuns, readCandidate } from "./dispatch.js";
import { evaluate, offline, rootFor } from "./eval.js";
import { gateway } from "./inference.js";
import { FleetLibrary } from "./library.js";
import { catalog, compile, selectors } from "./recipe.js";
import { Fleet } from "./runtime.js";
import { scripted } from "./scripted.js";

export async function workflowCommand(paths: JouzuPaths, args: string[]) {
	const [op, ...rest] = args;
	if (op === "--help")
		return {
			test: "workflow test NAME",
			eval: "workflow eval --suite coding-small --workflow NAME|matrix [--split dev|held-out] [--repeats N] [--seed N]",
			replay: "workflow replay RUN_ID [--selector NAME]",
			live: "Add --live --source ID --model ID --tokens N [--effort low|high] [--timeout-ms N] [--output N] [--final-model ID] for new inference.",
			recipes: catalog,
			selectors,
		};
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
	const number = (x: unknown, max: number) => z.coerce.number().int().min(1).max(max).parse(x);
	const live = v.live
		? {
				source: z.string().min(1).parse(v.source),
				model: z.string().min(1).parse(v.model),
				effort: z.enum(["low", "high"]).parse(v.effort ?? "low"),
				budget: number(v.tokens, 100000000),
				deadlineMs: number(v["timeout-ms"] ?? 1800000, 86400000),
				output: number(v.output ?? 2048, 8192),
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
			selector = v.selector ? z.enum(selectors).parse(v.selector) : undefined;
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
	if (op !== "eval" || v.suite !== "coding-small" || positionals.length || v.selector)
		throw Error("Use workflow --help for the evaluation and replay syntax.");
	return evaluate(
		paths,
		{
			workflow: z.enum([...catalog, "matrix"]).parse(v.workflow),
			split: z.enum(["dev", "held-out"]).parse(v.split ?? "dev"),
			seed: number(v.seed ?? 351, 2147483647),
			repeats: number(v.repeats ?? 1, 20),
			live,
		},
		(line) => process.stderr.write(`${line}\n`),
	);
}
