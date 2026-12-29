import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { JouzuPaths } from "../paths.js";
import { writeFilePrivateAtomic } from "../private-fs.js";
import { digest } from "../subagents/roles.js";
import { type CodingProblem, codingSmall } from "./coding-small.js";
import { type Config, loadRun, type Run, readCandidate } from "./dispatch.js";
import { gateway, type Live, system } from "./inference.js";
import { type FleetCharge, type FleetRow, fleetReport } from "./metrics.js";
import { type Builtin, builtin, compile, type Selector } from "./recipe.js";
import { Fleet } from "./runtime.js";
import { scripted, stage } from "./scripted.js";
import { runCheck, type Tree } from "./workspace.js";

export const arms = [
	"tournament",
	"solo",
	"pair",
	"checks",
	"single",
	"cross-test",
	"stronger-final",
	"reversed",
	"adaptive",
	"self-review",
	"converge",
	"extended-solo",
	"checks-first",
] as const;
export interface Experiment {
	workflow: Builtin | "matrix";
	split: "dev" | "held-out";
	repeats: number;
	seed: number;
	live?: Live;
}
export const rootFor = (paths: JouzuPaths) => join(paths.stateDir, "fleet");
export function offline(root: string, id: string, selector?: Selector) {
	const state = loadRun(root, id);
	if (
		!state.finished ||
		!["approval", "verified", "reviewed", "applied", "accepted", "abstained"].includes(state.status)
	)
		throw Error("No completed decision record.");
	if (selector && selector !== compile(state.recipe).select?.strategy)
		throw Error("Selector differs from the recording. Use explicit live replay for new judgments.");
	for (const key of Object.keys(state.candidates)) readCandidate(root, state, key);
	return {
		id,
		mode: "recorded",
		status: state.status,
		pool: state.pool.map((slot) => ({ slot, hash: state.candidates[slot].hash })),
		decisions: state.decisions,
		selected: state.selected,
		summary: state.summary,
		verification: state.verification,
		preview: state.preview,
	};
}
export async function grade(tree: Tree, problem: CodingProblem) {
	if (Object.keys(tree).length !== 1 || !Object.hasOwn(tree, "solution.py")) return false;
	const marker = randomUUID(),
		argv = problem.grade.slice();
	argv[argv.length - 1] += `\nprint('${marker}')`;
	const result = await runCheck(tree, argv, 10000, new AbortController().signal);
	return result.passed && result.output.trimEnd().endsWith(marker);
}
export function charges(s: Run): FleetCharge[] {
	return s.attempts.map(
		(a) =>
			a.answer?.charge ?? {
				stage: stage(a.key),
				input: null,
				cached: null,
				output: null,
				cost: null,
				durationMs: Math.max(0, (s.finished ?? Date.now()) - a.started),
				queueMs: 0,
			},
	);
}
function configFor(
	root: string,
	p: CodingProblem,
	arm: string,
	seed: number,
	live?: Live,
	provider?: ReturnType<typeof gateway>,
	matrix = false,
): Config {
	const name =
		arm === "extended-solo"
			? "solo"
			: ["tournament", "single", "checks", "cross-test", "stronger-final", "reversed", "checks-first"].includes(arm)
				? "compare"
				: (arm as Builtin);
	const recipe = builtin(name, p.checks);
	const { select } = compile(recipe);
	// Matrix arms isolate one selection method on a complete pool. Only checks-first uses
	// the recipe as shipped, apart from the required pick.
	if (matrix) recipe.limits.retries = 0;
	if (matrix && select) {
		select.allowAbstain = false;
		if (arm !== "checks-first") select.checksFirst = false;
		if (["tournament", "pair", "stronger-final", "reversed"].includes(arm)) select.strategy = "tournament";
		if (arm === "stronger-final") select.finalRole = "final";
		if (["checks", "single", "cross-test"].includes(arm)) select.strategy = arm as Selector;
	}
	recipe.limits.output = (live?.output ?? 2048) * (arm === "extended-solo" ? 7 : 1);
	const common = { seed, reverse: arm === "reversed" };
	if (!provider) return { ...scripted(root, recipe, p), ...common };
	return {
		root,
		task: p.task,
		files: p.files,
		roles: provider.roles,
		driver: provider.driver,
		recipe,
		owner: { sessionId: "evaluation", branchId: p.id, id: String(seed), revision: 1 },
		...common,
	};
}
export interface RecordRow extends FleetRow {
	run?: string;
	source?: string;
	hashes?: Record<string, string>;
	status?: string;
	reason?: string;
	wallMs?: number;
	artifacts?: Record<string, { pass: boolean; hash: string }>;
}
function rowFor(
	p: CodingProblem,
	repeat: number,
	arm: string,
	s: Run,
	base: Run | undefined,
	grades: Record<string, boolean>,
	gradeMs: number,
): RecordRow {
	const label = (id: string) => `${base?.candidates[id] ? base.id : s.id}/${id}`;
	const selected = s.selected ? label(s.selected) : undefined;
	const escalationFailed = arm === "adaptive" && s.error === "Missing contestant.";
	const ids = new Set(escalationFailed ? [] : s.pool);
	if (s.selected) ids.add(s.selected);
	const own = charges(s);
	const needs = (key: string) =>
		s.pool.includes(key) ||
		!!s.missing?.[key] ||
		(escalationFailed && key.startsWith("worker-")) ||
		(arm === "stronger-final" && key.startsWith("judge.0."));
	const borrowed = base?.attempts.filter((a) => needs(a.key)) ?? [];
	const reuse = base
		? charges(base)
				.filter((_, i) => needs(base.attempts[i].key))
				.map((c) => ({ ...c, reused: true }))
		: [];
	const cost = [...reuse, ...own];
	const workerTimes = borrowed
		.filter((a) => a.key.startsWith("worker-"))
		.map(
			(a) =>
				a.started +
				(a.answer?.charge.durationMs ?? 0) +
				(a.answer?.charge.queueMs ?? 0) +
				(base?.candidates[a.key]?.checks.reduce((v, c) => v + c.durationMs, 0) ?? 0),
		);
	const generationMs = base && workerTimes.length ? Math.max(...workerTimes) - base.created : 0;
	const semifinalMs =
		arm === "stronger-final"
			? Math.max(0, ...reuse.filter((c) => c.stage === "judge").map((c) => c.durationMs + c.queueMs))
			: 0;
	const wallMs = (s.finished ?? Date.now()) - s.created;
	const delivered = s.status === "verified" && s.selected !== undefined && grades[s.selected] === true;
	return {
		task: p.id,
		repeat,
		arm,
		run: s.id,
		source: base?.id,
		status: s.status,
		reason: s.error ?? s.summary,
		artifacts: Object.fromEntries(
			Object.entries(grades).map(([id, pass]) => [label(id), { pass, hash: s.candidates[id].hash }]),
		),
		passed: delivered,
		selected,
		grades: Object.fromEntries([...ids].map((id) => [label(id), grades[id]])),
		hashes: Object.fromEntries([...ids].map((id) => [label(id), s.candidates[id].hash])),
		abstained: s.status === "abstained" && !s.selected,
		verificationFailed: s.status === "abstained" && !!s.selected,
		refinement: ["self-review", "converge", "divide"].includes(arm),
		failure:
			s.status === "failed" && (!s.report?.unresolved.length || s.error !== s.report.summary) ? s.error : undefined,
		decisions: s.decisions.map((d) => ({
			round: d.round,
			order: d.order.map(label),
			pick: d.pick ? label(d.pick) : undefined,
		})),
		repair: s.report
			? {
					resolved: s.report.resolved.length,
					unresolved: s.report.unresolved.length,
					regressions: s.report.regressions.length,
					exhausted: s.report.exhausted,
				}
			: undefined,
		charges: cost,
		elapsedMs: generationMs + semifinalMs + wallMs + gradeMs,
		wallMs,
	};
}
// A missing semifinal still consumed inference. Attribute it only to the final-only
// comparison that would have reused it, never to unrelated selectors or smaller controls.
export function unavailableRow(
	task: string,
	repeat: number,
	arm: string,
	count: number,
	source: Run | undefined,
	failure: string,
): RecordRow {
	const n = arm === "adaptive" && !source?.candidates["worker-0"] ? 1 : count;
	const reuse: FleetCharge[] = [];
	let elapsedMs = 0;
	if (source) {
		const recorded = charges(source);
		for (const [i, a] of source.attempts.entries()) {
			if (
				!(a.key.startsWith("worker-") && Number(a.key.slice(7)) < n) &&
				!(arm === "stronger-final" && a.key.startsWith("judge.0."))
			)
				continue;
			const c = recorded[i];
			reuse.push({ ...c, reused: true });
			elapsedMs = Math.max(elapsedMs, a.started - source.created + c.durationMs + c.queueMs);
		}
	}
	return {
		task,
		repeat,
		arm,
		passed: false,
		grades: {},
		failure,
		elapsedMs,
		source: source?.id,
		refinement: ["self-review", "converge", "divide"].includes(arm),
		charges: reuse,
		decisions: [],
	};
}
export async function evaluate(paths: JouzuPaths, options: Experiment, progress?: (line: string) => void) {
	const root = rootFor(paths),
		provider = options.live ? gateway(paths, options.live, options.workflow === "matrix") : undefined;
	const suite = codingSmall.filter((p) => p.split === options.split),
		id = randomUUID(),
		started = Date.now();
	const selectedArms = options.workflow === "matrix" ? arms : [options.workflow];
	const manifest = {
		version: 1,
		id,
		started,
		options,
		arms: selectedArms,
		catalogRevision: provider?.catalogRevision,
		roles: provider?.roles,
		order: "task-major within repeat, first pass then repeated prefixes",
		cache: "provider managed; no forced hits or eviction",
		system: digest(system),
		runtime: process.version,
		platform: process.platform,
		supervisor: "deterministic",
		tools: [],
		tasks: suite.map((p) => ({
			task: p.id,
			revision: digest(p),
			checks: digest(p.checks),
			recipes: selectedArms.map((a) =>
				digest(configFor(root, p, a, options.seed, options.live, provider, options.workflow === "matrix").recipe),
			),
		})),
		policy: {
			soloSlot: 0,
			pairSlots: [0, 1],
			retries: options.workflow === "matrix" ? 0 : 1,
			minimumGain: 0.1,
			maxElapsedRatio: 3,
			maxSpendRatio: 7,
			adopt: "lower 95% bound above zero, gain and both budgets met",
			stop: "all assignments or hard cap; score missing outputs as failures",
		},
	};
	const rows: RecordRow[] = [];
	const dir = join(root, "reports");
	const save = (complete: boolean) => {
		const data = { manifest, complete, usage: provider?.usage(), rows, report: fleetReport(rows, options.seed) };
		writeFilePrivateAtomic(join(dir, `${id}.json`), JSON.stringify(data, null, 2), root);
		return data;
	};
	save(false);
	for (let repeat = 0; repeat < options.repeats; repeat++)
		for (const [i, p] of suite.entries()) {
			const seed = options.seed + repeat * suite.length + i;
			let pool: Run | undefined;
			const results = new Map<string, Run>();
			for (const arm of selectedArms) {
				const config = configFor(root, p, arm, seed, options.live, provider, options.workflow === "matrix");
				const reuse = options.workflow === "matrix" && arm !== "tournament" && arm !== "extended-solo";
				try {
					let slots = Array.from({ length: compile(config.recipe).n }, (_, i) => `worker-${i}`);
					if (arm === "checks-first" && pool) slots = slots.filter((id) => pool?.candidates[id]);
					if (reuse && (!pool || !slots.every((id) => pool?.candidates[id]))) {
						if (arm !== "adaptive" || !pool?.candidates["worker-0"]) throw Error("Incomplete generation pool.");
						slots.splice(1);
					}
					const run =
						reuse && pool ? Fleet.replay(config, pool, slots, arm === "stronger-final") : Fleet.create(config);
					const s = await run.execute();
					if (arm === "tournament") pool = s;
					results.set(arm, s);
					progress?.(`${p.id}/${repeat} ${arm}: ${s.status} ${s.id} (${s.attempts.length} starts)`);
				} catch (e) {
					rows.push(
						unavailableRow(
							p.id,
							repeat,
							arm,
							compile(config.recipe).n,
							reuse ? pool : undefined,
							e instanceof Error ? e.message : "Evaluation failed",
						),
					);
					progress?.(`${p.id}/${repeat} ${arm}: unavailable`);
				}
			}
			// No grade is computed until all decisions on this assignment have been sealed.
			const graded = new Map<string, { pass: boolean; ms: number }>();
			for (const [arm, s] of results) {
				const grades: Record<string, boolean> = {};
				let gradeMs = 0;
				for (const c of Object.values(s.candidates)) {
					if (c.id === "base") continue;
					const tree = readCandidate(root, s, c.id);
					const start = Date.now();
					const result = graded.get(c.hash) ?? { pass: await grade(tree, p), ms: Date.now() - start };
					graded.set(c.hash, result);
					grades[c.id] = result.pass;
					if (c.id === s.selected) gradeMs = result.ms;
				}
				rows.push(rowFor(p, repeat, arm, s, s.source ? pool : undefined, grades, gradeMs));
			}
			save(false);
		}
	return save(true);
}
