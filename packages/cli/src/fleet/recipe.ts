import { z } from "zod";

const name = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/);
const count = z.number().int().min(1).max(8);
const argv = z
	.array(
		z
			.string()
			.max(16384)
			.refine((x) => !x.includes("\0")),
	)
	.min(1)
	.max(64)
	.refine((a) => !!a[0]?.trim() && !a[0].startsWith("-"));
const suite = z.array(argv).min(1).max(16);
export const selectors = ["checks", "single", "tournament", "all-pairs", "scores", "cross-test", "adaptive"] as const;
const writer = { role: name.default("coder") };
const reader = { role: name.default("reviewer") };
const step = z.discriminatedUnion("op", [
	z.strictObject({
		op: z.literal("parallel"),
		...writer,
		count,
		diversity: z.enum(["same", "strategies"]).default("same"),
	}),
	z.strictObject({
		op: z.literal("run"),
		...writer,
		mode: z.enum(["implement", "integrate", "self-review", "synthesize"]),
	}),
	z.strictObject({ op: z.literal("check"), inputs: z.enum(["candidates", "winner"]), suite: name }),
	z.strictObject({
		op: z.literal("select"),
		inputs: z.literal("candidates"),
		...reader,
		strategy: z.enum(selectors),
		allowAbstain: z.boolean().default(true),
		// Drop candidates that fail a check, and workers that return nothing usable, before judging.
		checksFirst: z.boolean().default(true),
		finalRole: name.optional(),
	}),
	z.strictObject({
		op: z.literal("review"),
		...reader,
		count,
		mode: z.enum(["discovery", "investigate", "challenge"]),
	}),
	z.strictObject({ op: z.literal("repeat"), rounds: z.number().int().min(1).max(4) }),
	z.strictObject({ op: z.literal("plan"), ...reader }),
	z.strictObject({ op: z.literal("approve") }),
	z.strictObject({ op: z.literal("apply") }),
]);
const schema = z.strictObject({
	version: z.literal(1),
	name,
	limits: z.strictObject({
		concurrency: count.default(4),
		timeoutMs: z.number().int().min(1000).max(86400000).default(1800000),
		starts: z.number().int().min(1).max(128).default(24),
		tokens: z.number().int().min(1).max(100000000).default(500000),
		output: z.number().int().min(64).max(65536).default(4096),
		retries: z.number().int().min(0).max(3).default(1),
		checkTimeoutMs: z.number().int().min(1000).max(1800000).default(120000),
		usd: z.number().positive().optional(),
		retentionDays: z.number().int().min(1).max(90).default(7),
	}),
	suites: z.record(name, suite),
	steps: z.array(step).min(1).max(12),
});
export type Recipe = z.infer<typeof schema>;
export type Step = Recipe["steps"][number];
export type Selector = (typeof selectors)[number];
export type Plan = ReturnType<typeof compile>;
export function parseRecipe(value: unknown): Recipe {
	const result = schema.safeParse(value);
	if (!result.success) throw Error(result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
	compile(result.data);
	return result.data;
}
// A closed grammar gives each step exactly one producer. No back edges except the bounded repair step.
export function compile(r: Recipe) {
	const steps = [...r.steps];
	const autoApply = steps.at(-1)?.op === "apply";
	if (autoApply) steps.pop();
	const approve = steps.at(-1)?.op === "approve";
	if (approve) steps.pop();
	const signature = steps
		.map((s) => (s.op === "run" || s.op === "review" ? s.mode : s.op === "check" ? s.inputs : s.op))
		.join(" ");
	const kinds: Record<string, "compare" | "converge" | "review" | "research" | "divide" | "self-review" | "solo"> = {
		"parallel candidates select winner": "compare",
		"implement candidates discovery repeat winner": "converge",
		discovery: "review",
		"plan parallel integrate winner": "divide",
		"investigate challenge synthesize": "research",
		"implement candidates self-review winner": "self-review",
		"implement winner": "solo",
	};
	const kind = kinds[signature];
	if (!kind || (autoApply && !approve) || (approve && (kind === "review" || kind === "research")))
		throw Error("Invalid Fleet step order, references or approval policy.");
	const roles = new Map<string, "read" | "write">();
	for (const s of steps) {
		if (s.op === "check" && !Object.hasOwn(r.suites, s.suite)) throw Error(`Missing check suite: ${s.suite}`);
		if (!("role" in s) || (s.op === "select" && s.strategy === "checks")) continue;
		const purpose = s.op === "parallel" || (s.op === "run" && s.mode !== "synthesize") ? "write" : "read";
		for (const role of s.op === "select" && s.finalRole ? [s.role, s.finalRole] : [s.role]) {
			if (roles.has(role) && roles.get(role) !== purpose) throw Error(`Role ${role} cannot both write and judge.`);
			roles.set(role, purpose);
		}
	}
	if (kind === "self-review" && new Set(steps.flatMap((s) => (s.op === "run" ? [s.role] : []))).size !== 1)
		throw Error("Self-review requires the implementer.");
	const parallel = steps.find((s) => s.op === "parallel");
	const select = steps.find((s) => s.op === "select");
	const n = parallel?.count ?? 1;
	if (select?.strategy === "tournament" && ![2, 4, 8].includes(n)) throw Error("A tournament needs 2, 4 or 8 workers.");
	if (select?.finalRole && select.strategy !== "tournament") throw Error("A final role requires a tournament.");
	const checks = (inputs: "candidates" | "winner") => {
		const s = steps.find((s) => s.op === "check" && s.inputs === inputs);
		return s?.op === "check" ? r.suites[s.suite] : [];
	};
	return {
		kind,
		steps,
		parallel,
		select,
		roles,
		approve,
		autoApply,
		n,
		common: checks("candidates"),
		acceptance: checks("winner"),
	};
}
/** Model calls without retries: the fewest a finished run needs and the most it can make. */
export function callRange(recipe: Recipe): { min: number; max: number } {
	const { kind, n, select, steps } = compile(recipe);
	const reviews = steps.reduce((total, step) => total + (step.op === "review" ? step.count : 0), 0);
	if (kind === "compare" && select) {
		const judges = {
			checks: 0,
			single: 1,
			adaptive: 1,
			"cross-test": 2,
			tournament: n - 1,
			scores: n,
			"all-pairs": (n * (n - 1)) / 2,
		}[select.strategy];
		if (select.strategy === "adaptive") return { min: 1, max: n + (n > 1 ? judges : 0) };
		return { min: select.checksFirst || n === 1 ? n : n + judges, max: n === 1 ? 1 : n + judges };
	}
	if (kind === "converge") {
		const rounds = steps.find((step) => step.op === "repeat")?.rounds ?? 0;
		// Write, review and sort findings. Each round then repairs, confirms and sorts any regressions.
		return { min: 1 + reviews, max: 2 + reviews + 3 * rounds };
	}
	if (kind === "review") return { min: reviews, max: reviews + 1 };
	const calls = { solo: 1, "self-review": 2, divide: n + 2, research: reviews + 1 }[kind as "solo"];
	return { min: calls, max: calls };
}
/** The most project copies each role reads in one call. */
export function comparedInputs(recipe: Recipe): Map<string, number> {
	const { kind, n, select, roles, steps } = compile(recipe);
	const inputs = new Map([...roles.keys()].map((id) => [id, 1]));
	if (select && select.strategy !== "checks") {
		const pair = select.strategy === "tournament" || select.strategy === "all-pairs";
		const count = select.strategy === "scores" ? 1 : pair ? Math.min(2, n) : n;
		for (const id of [select.role, select.finalRole]) if (id) inputs.set(id, count);
	}
	if (kind === "converge") for (const step of steps) if (step.op === "review") inputs.set(step.role, 2);
	return inputs;
}
/** In the order to try them. */
export const catalog = [
	"adaptive",
	"compare",
	"review",
	"converge",
	"pair",
	"divide",
	"research",
	"self-review",
	"solo",
] as const;
export type Builtin = (typeof catalog)[number];
export const unittest =
	"import unittest,sys;sys.path.insert(0,'.');s=unittest.defaultTestLoader.discover('.');assert s.countTestCases() and unittest.TextTestRunner().run(s).wasSuccessful()";
const unittestCheck = ["python3", "-I", "-B", "-c", unittest];
/**
 * Pick check commands from the project's own test files. Returns undefined when there are
 * none to run, so a run never reports success from an empty test suite.
 */
export function detectChecks(files: Record<string, string>): string[][] | undefined {
	const paths = Object.keys(files);
	// unittest searches the project root and the packages below it, but no other folders.
	const discovered = (path: string) =>
		path.split("/").every((_, i, parts) => !i || Object.hasOwn(files, [...parts.slice(0, i), "__init__.py"].join("/")));
	const python = paths.some((path) => /(?:^|\/)test[^/]*\.py$/.test(path) && discovered(path));
	const node = paths.some(
		(path) =>
			(/(?:[._-]test|(?:^|\/)test(?:-[^/]*)?)\.[cm]?js$/.test(path) || /(?:^|\/)test\/.*\.[cm]?js$/.test(path)) &&
			/["']node:test["']/.test(files[path]),
	);
	const suite = [...(python ? [unittestCheck] : []), ...(node ? [["node", "--test"]] : [])];
	return suite.length ? suite : undefined;
}
/** Suites that still hold the built-in check, for which the project decides the command. */
export const automaticSuites = (recipe: Recipe) =>
	Object.keys(recipe.suites).filter((name) => JSON.stringify(recipe.suites[name]) === JSON.stringify([unittestCheck]));
/** Split one command into arguments. Quotes group words. No shell expansion or operators. */
export function parseCommand(command: string): string[] {
	const words: string[] = [];
	let word: string | undefined;
	let quote = "";
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (c === quote) quote = "";
		else if (quote === '"' && c === "\\" && /["\\]/.test(command[i + 1] ?? "")) word += command[++i];
		else if (quote) word += c;
		else if (c === '"' || c === "'") {
			quote = c;
			word ??= "";
		} else if (/\s/.test(c)) {
			if (word !== undefined) words.push(word);
			word = undefined;
		} else if (/[|&;<>]/.test(c))
			throw Error("Checks run without a shell. Enter one command, or put the steps in a script.");
		else word = (word ?? "") + c;
	}
	if (word !== undefined) words.push(word);
	if (quote || !words[0]) throw Error("Enter one check command, such as: node --test");
	return words;
}
/** Render an argument list so that parseCommand returns the same arguments. */
export const formatCommand = (argv: string[]) =>
	argv.map((arg) => (/^[^\s"'\\|&;<>]+$/.test(arg) ? arg : `"${arg.replace(/["\\]/g, "\\$&")}"`)).join(" ");
export function builtin(recipe: Builtin, checks: string[][] = [unittestCheck]): Recipe {
	const parallel = { op: "parallel", count: recipe === "pair" ? 2 : 4 },
		implement = { op: "run", mode: "implement" },
		common = { op: "check", inputs: "candidates", suite: "project" },
		winner = { op: "check", inputs: "winner", suite: "project" },
		discovery = { op: "review", count: 3, mode: "discovery" };
	const compare = [
		parallel,
		common,
		{ op: "select", inputs: "candidates", strategy: recipe === "adaptive" ? "adaptive" : "single" },
		winner,
	];
	const steps = {
		compare,
		pair: compare,
		adaptive: compare,
		review: [discovery],
		converge: [implement, common, discovery, { op: "repeat", rounds: 2 }, winner],
		divide: [{ op: "plan" }, parallel, { op: "run", mode: "integrate" }, winner],
		research: [
			{ op: "review", mode: "investigate", count: 3 },
			{ op: "review", mode: "challenge", count: 1 },
			{ op: "run", mode: "synthesize", role: "reviewer" },
		],
		solo: [implement, winner],
		"self-review": [implement, common, { op: "run", mode: "self-review" }, winner],
	}[recipe];
	return parseRecipe({ version: 1, name: recipe, limits: {}, suites: { project: checks }, steps });
}
