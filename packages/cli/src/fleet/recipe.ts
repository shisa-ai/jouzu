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
		retries: z.number().int().min(0).max(3).default(0),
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
export const catalog = [
	"compare",
	"pair",
	"review",
	"converge",
	"divide",
	"research",
	"adaptive",
	"solo",
	"self-review",
] as const;
export type Builtin = (typeof catalog)[number];
export const unittest =
	"import unittest,sys;sys.path.insert(0,'.');s=unittest.defaultTestLoader.discover('.');assert s.countTestCases() and unittest.TextTestRunner().run(s).wasSuccessful()";
export function builtin(recipe: Builtin, checks: string[][] = [["python3", "-I", "-B", "-c", unittest]]): Recipe {
	const parallel = { op: "parallel", count: recipe === "pair" ? 2 : 4 },
		implement = { op: "run", mode: "implement" },
		common = { op: "check", inputs: "candidates", suite: "project" },
		winner = { op: "check", inputs: "winner", suite: "project" },
		discovery = { op: "review", count: 3, mode: "discovery" };
	const compare = [
		parallel,
		common,
		{ op: "select", inputs: "candidates", strategy: recipe === "adaptive" ? "adaptive" : "tournament" },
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
