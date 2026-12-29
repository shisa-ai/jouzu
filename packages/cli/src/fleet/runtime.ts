import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { digest } from "../subagents/roles.js";
import { discover } from "./discovery.js";
import {
	type Candidate,
	type Check,
	ChildError,
	type Config,
	capture,
	type Driver,
	identity,
	Journal,
	loadRun,
	type Run,
	rationale,
	readCandidate,
} from "./dispatch.js";
import { compile, type Plan, unittest } from "./recipe.js";
import { decide, select } from "./selection.js";
import { applyTree, diff, materialize, readTree, runCheck, snapshot, validateTree } from "./workspace.js";

export { loadRun, pruneRuns } from "./dispatch.js";

const changes = z.strictObject({ changes: z.record(z.string(), z.string().nullable()) });
const patch =
	'Return only JSON {"changes":{"path":"complete replacement file text"}} for changed files, using null for deletion. No Markdown. Preserve public interfaces and unrelated files. Edits to test files are discarded.';
const partial =
	"The project has other files that are not shown. Rely on them only as the shown files do, and never replace them.";
const strategies = [
	"Make the smallest correction.",
	"Consider failing edge cases first.",
	"Use an alternative design.",
	"Choose your own approach.",
];
const passed = (checks: Check[]) => checks.length > 0 && checks.every((c) => c.passed);
const indexes = (n: number) => Array.from({ length: n }, (_, i) => i);

export class Fleet extends Journal {
	static create(config: Config) {
		const run = new Fleet(config.root, capture(config), config.driver);
		run.save();
		return run;
	}
	static open(root: string, id: string, driver: Driver) {
		return new Fleet(root, loadRun(root, id), driver);
	}
	// Replays copy frozen inputs and public evidence, never destinations or application authority.
	static replay(config: Config, previous: Run, slots = previous.pool, semifinals = false) {
		// A failed generation slot invalidates its bracket, not a smaller predeclared
		// control whose own slots all finished and were checked.
		const missing = slots.some((id) => {
			const candidate = previous.candidates[id];
			if (!candidate || !/^worker-\d+$/.test(id)) return true;
			if (previous.pool.includes(id)) return false;
			return previous.status !== "failed" || candidate.checks.length !== compile(previous.recipe).common.length;
		});
		if (!slots.length || missing || new Set(slots).size !== slots.length) throw Error("Incomplete replay pool.");
		if (identity(config.files) !== previous.candidates.base.hash || config.task !== previous.task)
			throw Error("Replay baseline changed.");
		const plan = compile(config.recipe),
			source = compile(previous.recipe);
		// A replay may stop after the original first slot. If it needs to escalate,
		// generate() still requires every other slot and never calls a new worker.
		const firstOnly = plan.select?.strategy === "adaptive" && slots.length === 1 && slots[0] === "worker-0";
		// A slot that failed stays failed. A slot that was never tried makes the replay incomplete.
		const lost: Record<string, string> = {};
		if (plan.select?.checksFirst)
			for (const i of indexes(plan.n)) {
				const id = `worker-${i}`;
				const reason = previous.missing?.[id] ?? previous.attempts.filter((a) => a.key === id && a.error).at(-1)?.error;
				if (!slots.includes(id) && reason) lost[id] = reason;
			}
		if (
			(!firstOnly && plan.n !== slots.length + Object.keys(lost).length) ||
			(plan.common.length && digest(plan.common) !== digest(source.common))
		)
			throw Error("Incompatible replay pool or check suite.");
		if (
			semifinals &&
			(!plan.select?.finalRole ||
				slots.length !== 4 ||
				digest(slots) !== digest(previous.pool) ||
				source.select?.strategy !== "tournament")
		)
			throw Error("Incompatible frozen semifinals.");
		const decisions = semifinals
			? previous.decisions.filter((d) => d.round === "0").sort((a, b) => a.key.localeCompare(b.key))
			: [];
		if (semifinals) {
			if (
				decisions.length !== 2 ||
				decisions.some(
					(d, i) =>
						!d.pick ||
						!d.order.includes(d.pick) ||
						digest([...d.order].sort()) !== digest(slots.slice(2 * i, 2 * i + 2).sort()),
				)
			)
				throw Error("Missing semifinals.");
		}
		const inputs = slots.map((id) => ({ id, tree: readCandidate(config.root, previous, id) }));
		const result = Fleet.create({ ...config, visible: previous.visible, source: previous.id, destination: undefined });
		const s = result.state;
		for (const { id, tree } of inputs) {
			materialize(join(result.dir, id), tree);
			s.candidates[id] = structuredClone(previous.candidates[id]);
			s.pool.push(id);
		}
		if (Object.keys(lost).length) s.missing = lost;
		s.decisions = structuredClone(decisions);
		result.save();
		return result;
	}
	async execute() {
		const s = this.state;
		await this.lock(async () => {
			if (!["ready", "running", "paused"].includes(s.status)) return;
			s.status = "running";
			delete s.error;
			if (s.pausedAt) s.deadline += Math.max(0, Date.now() - s.pausedAt);
			delete s.pausedAt;
			this.save();
			const timer = setTimeout(() => this.control.abort(), Math.max(1, s.deadline - Date.now()));
			try {
				this.guard();
				this.tree("base");
				const plan = compile(s.recipe);
				const winner = await this.perform(plan);
				this.guard();
				for (const id of Object.keys(s.candidates)) this.tree(id);
				if (plan.kind === "research" || plan.kind === "review") s.status = "reviewed";
				else if (!winner) {
					s.status = "abstained";
					s.summary ??= "No selection. Inspect the candidate evidence.";
				} else {
					s.selected = winner;
					this.save();
					const checks = await this.verify("final", winner, plan.acceptance);
					for (const id of Object.keys(s.candidates)) this.tree(id);
					this.guard();
					if (!passed(checks)) {
						s.status = "abstained";
						s.summary = "Selected patch failed final checks.";
					} else {
						s.preview = diff(this.tree("base"), this.tree(winner));
						this.guard();
						s.status = plan.approve ? "approval" : "verified";
					}
				}
			} catch (e) {
				if (!["paused", "cancelled"].includes(s.status)) {
					s.error = e instanceof Error ? e.message : "Fleet execution failed.";
					s.status = "failed";
				}
			} finally {
				clearTimeout(timer);
				if (!["paused", "running"].includes(s.status)) s.finished = Date.now();
				this.save();
			}
		});
		return s;
	}
	private async verify(key: string, id: string, suite: string[][]) {
		const input = digest([id, this.state.candidates[id].hash, suite]);
		this.state.verificationInputs ??= {};
		const bindings = this.state.verificationInputs;
		if (this.state.verification[key]?.length && bindings[key] !== input) throw Error("Stale check evidence.");
		bindings[key] = input;
		this.state.verification[key] ??= [];
		const checks = this.state.verification[key];
		this.tree(id);
		for (const argv of suite.slice(checks.length)) {
			this.guard();
			const marker = argv.at(-1) === unittest ? randomUUID() : undefined;
			const result = await runCheck(
				this.tree(id),
				marker ? [...argv.slice(0, -1), `${unittest}\nprint('${marker}')`] : argv,
				this.checkBudget(),
				this.control.signal,
			);
			this.tree(id);
			this.guard();
			if (marker) {
				result.passed &&= result.output.includes(marker);
				result.output = result.output.replace(marker, "");
			}
			checks.push(result);
			this.save();
		}
		return checks;
	}
	private async candidate(
		id: string,
		role: string,
		instruction: string,
		parent = "base",
		extra: unknown = null,
		owned?: string[],
	): Promise<Candidate> {
		const s = this.state;
		if (s.candidates[id]) {
			this.tree(id);
			return s.candidates[id];
		}
		const reply = await this.call(
			id,
			role,
			[instruction, patch, ...(s.visible ? [partial] : [])].join(" "),
			[parent],
			extra,
			changes,
		);
		this.guard();
		const tree = this.tree(parent);
		// Protect check entry points even when a project names its script something
		// other than test_*.py. Arbitrary commands still need independent review.
		const checkFiles = new Set(
			Object.values(s.recipe.suites)
				.flat(2)
				.map((arg) => arg.replace(/^(?:\.\/)+/, "")),
		);
		const base = this.tree("base");
		const hidden = new Set(s.visible ? Object.keys(base).filter((path) => !s.visible?.includes(path)) : []);
		for (const { path } of s.omitted ?? []) hidden.add(path);
		const ignored: string[] = [];
		for (const [path, text] of Object.entries(reply.changes)) {
			if (owned && !owned.includes(path)) throw new ChildError(`Out-of-scope edit: ${path}`);
			// The original checks decide the result, so leave them as they were.
			if (
				checkFiles.has(path) ||
				/(?:^|\/)(?:tests?|__tests__|fixtures?|specs?)(?:\/|$)|(?:^|\/)test[^/]*\.py$|(?:^|[/._-])(?:spec|test)\./i.test(
					path,
				)
			) {
				ignored.push(path);
				continue;
			}
			if (hidden.has(path)) throw new ChildError(`Edited a file it was not shown: ${path}`);
			if (text === null) delete tree[path];
			else tree[path] = text;
		}
		try {
			validateTree(tree);
		} catch (e) {
			throw new ChildError(e instanceof Error ? e.message : "Unsupported patch.");
		}
		const path = join(this.dir, id),
			hash = identity(tree);
		if (existsSync(path)) {
			if (identity(readTree(path)) !== hash) throw Error("Unsealed candidate changed.");
		} else materialize(path, tree);
		const candidate: Candidate = { id, hash, parent, checks: [], ...(ignored.length ? { ignored } : {}) };
		if (id.startsWith("repair-")) candidate.repair = diff(this.tree(parent), tree);
		s.candidates[id] = candidate;
		this.save();
		return candidate;
	}
	private async checked(id: string, role: string, instruction: string, plan: Plan, parent = "base") {
		const c = await this.candidate(id, role, instruction, parent);
		c.checks = await this.verify(`common.${c.id}`, c.id, plan.common);
		this.save();
		return c;
	}
	private async compare(plan: Plan) {
		const { parallel, select: selector, n } = plan;
		if (!parallel || !selector) throw Error("Invalid Compare plan.");
		const s = this.state,
			{ checksFirst } = selector,
			adaptive = selector.strategy === "adaptive";
		const attempt = async (i: number) => {
			const id = `worker-${i}`;
			if (s.missing?.[id]) return undefined;
			const strategy = parallel.diversity === "strategies" ? strategies[i % 4] : "";
			try {
				return (await this.checked(id, parallel.role, `Implement the entire assignment. ${strategy}`, plan)).id;
			} catch (e) {
				if (!checksFirst || !(e instanceof ChildError)) throw e;
				s.missing ??= {};
				s.missing[id] = e.message;
				this.save();
				return undefined;
			}
		};
		let rejected: string | undefined;
		if (adaptive) {
			const first = s.source ? s.pool[0] : await attempt(0);
			if (first && passed(s.candidates[first].checks)) {
				if (passed(await this.verify("adaptive", first, plan.acceptance))) {
					s.verification.final = s.verification.adaptive;
					if (s.verificationInputs) s.verificationInputs.final = s.verificationInputs.adaptive;
					s.pool = [first];
					s.summary = "First candidate passed all checks.";
					return first;
				}
				rejected = first;
			}
		}
		if (s.source) {
			if (s.pool.length + Object.keys(s.missing ?? {}).length < n) throw Error("Missing contestant.");
			for (const id of s.pool) this.tree(id);
		} else {
			s.pool = (await this.batch(indexes(n), attempt)).filter((id) => id !== undefined);
			this.save();
		}
		if (!s.pool.length)
			throw Error(`No worker returned a usable patch. ${Object.values(s.missing ?? {})[0] ?? ""}`.trim());
		if (s.source && selector.finalRole && selector.strategy === "tournament" && s.decisions.length >= 2) {
			const winners = s.decisions.slice(0, 2).map((d) => d.pick);
			if (!winners.every((id): id is string => !!id && s.pool.includes(id))) throw Error("Invalid frozen bracket.");
			return select(this, selector, winners, 1);
		}
		const eligible = s.pool.filter((id) => id !== rejected && passed(s.candidates[id].checks));
		if (!checksFirst) return adaptive && eligible.length === 1 ? eligible[0] : select(this, selector, s.pool);
		if (!eligible.length) {
			s.summary = "No candidate passed every check.";
			return undefined;
		}
		if (eligible.length === 1)
			return decide(this, {
				key: "checks",
				round: "checks",
				order: s.pool,
				pick: eligible[0],
				reason: "The only candidate that passed every check.",
			});
		try {
			return await select(this, selector, eligible);
		} catch (e) {
			if (!(e instanceof ChildError)) throw e;
			// Every remaining candidate passed. Losing the judge does not make their patches worse.
			return decide(this, {
				key: "fallback",
				round: "checks",
				order: eligible,
				pick: eligible[0],
				reason: `The judge gave no usable answer (${e.message.replace(/\.$/, "")}). Chose the earliest candidate that passed every check.`,
			});
		}
	}
	private async perform(plan: Plan): Promise<string | undefined> {
		const s = this.state;
		if (plan.kind === "compare") return this.compare(plan);
		if (plan.kind === "divide") return this.divide(plan);
		if (plan.kind === "research") {
			await this.research(plan);
			return;
		}
		const writer = plan.steps.find((st) => st.op === "run");
		const initial =
			s.source && writer
				? s.candidates[s.pool[0]]
				: writer
					? await this.checked("worker-0", writer.role, "Implement the entire assignment.", plan)
					: s.candidates.base;
		if (writer) s.pool = [initial.id];
		if (plan.kind === "solo") return initial.id;
		if (plan.kind === "self-review") {
			const reviewer = plan.steps.find((st) => st.op === "run" && st.mode === "self-review");
			if (reviewer?.op !== "run" || reviewer.role !== writer?.role)
				throw Error("Self-review requires the implementer.");
			return (
				await this.candidate(
					"self",
					reviewer.role,
					"Review your implementation against the task and fix any failures.",
					initial.id,
				)
			).id;
		}
		const review = plan.steps.find((st) => st.op === "review"),
			repeat = plan.steps.find((st) => st.op === "repeat");
		if (!review) throw Error("Missing discovery step.");
		const report = await discover({
			initial,
			reviewers: review.count,
			rounds: repeat?.rounds ?? 0,
			reviewOnly: !writer,
			ask: (key, prompt, revision, schema) => {
				const parent = s.candidates[revision.id].parent;
				const both = key.startsWith("confirm-") && parent;
				return this.call(
					key,
					review.role,
					both ? `Inputs: current, then previous revision. ${prompt}` : prompt,
					both ? [revision.id, parent] : [revision.id],
					null,
					schema,
				);
			},
			repair: async (key, prompt, revision) => {
				if (!writer) throw Error("Review cannot edit.");
				const next = await this.checked(key, writer.role, prompt, plan, revision.id);
				if (next.hash === s.candidates[revision.id].hash) throw Error("Repair did not change the candidate.");
				return next;
			},
			save: (report) => {
				s.report = report;
				this.save();
			},
		});
		s.summary = report.summary;
		if (!report.complete) throw Error(report.summary);
		return report.revision.id;
	}
	private async divide(plan: Plan) {
		const { parallel, n, steps } = plan,
			planner = steps[0],
			integrator = steps[2];
		if (!parallel || planner.op !== "plan" || integrator.op !== "run") throw Error("Invalid Divide plan.");
		const { parts } = await this.call(
			"plan",
			planner.role,
			`Plan ${n} disjoint assignments. Return {"parts":[{"task":"...","paths":["relative path"]}]}.`,
			["base"],
			n,
			z.strictObject({
				parts: z.array(z.strictObject({ task: rationale, paths: z.array(rationale).min(1) })).length(n),
			}),
		);
		const paths = parts.flatMap((p) => p.paths);
		if (new Set(paths).size !== paths.length) throw Error("Assignments overlap.");
		validateTree(Object.fromEntries(paths.map((p) => [p, ""])));
		const ids = await this.batch(
			parts,
			async (p, i) =>
				(
					await this.candidate(
						`part-${i}`,
						parallel.role,
						`Only implement this part: ${p.task}`,
						"base",
						p.paths,
						p.paths,
					)
				).id,
		);
		const merged = { ...this.tree("base") };
		for (const [i, id] of ids.entries()) {
			const tree = this.tree(id);
			for (const path of parts[i].paths)
				if (Object.hasOwn(tree, path)) merged[path] = tree[path];
				else delete merged[path];
		}
		if (!this.state.candidates.merged) {
			materialize(join(this.dir, "merged"), merged);
			this.state.candidates.merged = { id: "merged", hash: identity(merged), checks: [] };
			this.save();
		}
		return (
			await this.candidate(
				"integrated",
				integrator.role,
				"Integrate the combined work and fix interface mismatches.",
				"merged",
				parts,
			)
		).id;
	}
	private async research({ steps }: Plan) {
		const [workers, critics, editor] = steps;
		if (workers.op !== "review" || critics.op !== "review" || editor.op !== "run")
			throw Error("Invalid Research plan.");
		const ask = async (key: string, role: string, prompt: string, extra?: unknown) =>
			(
				await this.call(
					key,
					role,
					`${prompt} Cite supplied evidence by file and location. Separate uncertainty. Return {"summary":"..."}.`,
					["base"],
					extra,
					z.strictObject({ summary: rationale }),
				)
			).summary;
		const findings = await this.batch(indexes(workers.count), (i) =>
			ask(`investigate-${i}`, workers.role, "Investigate the assignment independently."),
		);
		const challenges = await this.batch(indexes(critics.count), (i) =>
			ask(`challenge-${i}`, critics.role, "Challenge the supplied claims.", findings),
		);
		this.state.summary = await ask("synthesize", editor.role, "Synthesize findings and disputed claims.", {
			findings,
			challenges,
		});
	}
	async approve() {
		await this.finish(async () => {
			this.guard();
			if (this.state.status !== "approval") throw Error("No approval pending.");
			this.state.status = "verified";
			this.save();
		});
		if (compile(this.state.recipe).autoApply) await this.apply();
	}
	async apply() {
		await this.finish(async () => {
			const s = this.state;
			if (s.status === "applied" || s.status === "accepted") return;
			this.guard();
			if (!s.destination || s.source || !s.selected || !["verified", "applying"].includes(s.status))
				throw Error("Only a verified project preview can be applied.");
			const next = this.tree(s.selected),
				base = this.tree("base");
			for (const id of Object.keys(s.candidates)) this.tree(id);
			if (s.preview !== diff(base, next)) throw Error("Preview changed.");
			if (s.status === "verified") {
				if (identity(snapshot(s.destination)) !== identity(base)) throw Error("Destination changed.");
				s.status = "applying";
				this.save();
				this.guard();
				applyTree(s.destination, base, next);
			} else if (identity(snapshot(s.destination)) !== identity(next)) {
				this.guard();
				applyTree(s.destination, base, next, true);
			}
			if (identity(snapshot(s.destination)) !== identity(next))
				throw Error("Application incomplete. Inspect the destination.");
			const checks = await this.verify("applied", s.selected, compile(s.recipe).acceptance);
			this.guard();
			if (!passed(checks) || identity(snapshot(s.destination)) !== identity(next))
				throw Error("Applied files require inspection.");
			s.status = "applied";
			this.save();
		});
	}
	async accept() {
		await this.finish(async () => {
			const s = this.state;
			this.guard();
			if (!["verified", "applied", "reviewed"].includes(s.status) || s.source)
				throw Error("Run is not ready for acceptance.");
			for (const id of Object.keys(s.candidates)) this.tree(id);
			if (s.selected) {
				if (
					s.status === "applied" &&
					s.destination &&
					identity(snapshot(s.destination)) !== s.candidates[s.selected].hash
				)
					throw Error("Applied files changed.");
			}
			s.status = "accepted";
			this.save();
		});
	}
}
