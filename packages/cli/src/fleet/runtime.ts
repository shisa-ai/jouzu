import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { digest } from "../subagents/roles.js";
import { discover } from "./discovery.js";
import {
	type Candidate,
	type Check,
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
import { select } from "./selection.js";
import { applyTree, diff, materialize, readTree, runCheck, snapshot, validateTree } from "./workspace.js";

export { loadRun, pruneRuns } from "./dispatch.js";

const changes = z.strictObject({ changes: z.record(z.string(), z.string().nullable()) });
const patch =
	'Return only JSON {"changes":{"path":"complete replacement file text"}} for changed files, using null for deletion. No Markdown. Preserve public interfaces and unrelated files. Do not edit tests.';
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
		if (
			(!firstOnly && plan.n !== slots.length) ||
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
		const result = Fleet.create({ ...config, source: previous.id, destination: undefined });
		const s = result.state;
		for (const { id, tree } of inputs) {
			materialize(join(result.dir, id), tree);
			s.candidates[id] = structuredClone(previous.candidates[id]);
			s.pool.push(id);
		}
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
				Math.min(60000, Math.max(1, this.state.deadline - Date.now())),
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
		const reply = changes.parse(await this.call(id, role, `${instruction} ${patch}`, [parent], extra));
		this.guard();
		const tree = this.tree(parent);
		// Protect check entry points even when a project names its script something
		// other than test_*.py. Arbitrary commands still need independent review.
		const checkFiles = new Set(
			Object.values(s.recipe.suites)
				.flat(2)
				.map((arg) => arg.replace(/^(?:\.\/)+/, "")),
		);
		for (const [path, text] of Object.entries(reply.changes)) {
			if (owned && !owned.includes(path)) throw Error(`Out-of-scope edit: ${path}`);
			if (
				checkFiles.has(path) ||
				/(?:^|\/)(?:tests?|__tests__|fixtures?|specs?)(?:\/|$)|(?:^|\/)test[^/]*\.py$|(?:^|[/._-])(?:spec|test)\./i.test(
					path,
				)
			)
				throw Error(`Check files cannot be changed: ${path}`);
			if (text === null) delete tree[path];
			else tree[path] = text;
		}
		validateTree(tree);
		const path = join(this.dir, id),
			hash = identity(tree);
		if (existsSync(path)) {
			if (identity(readTree(path)) !== hash) throw Error("Unsealed candidate changed.");
		} else materialize(path, tree);
		const candidate: Candidate = { id, hash, parent, checks: [] };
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
			adaptive = selector.strategy === "adaptive";
		const generate = async (i: number) => {
			const id = `worker-${i}`;
			if (s.source) {
				const slot = s.pool[i];
				if (!slot) throw Error("Missing contestant.");
				this.tree(slot);
				return slot;
			}
			return (
				await this.checked(
					id,
					parallel.role,
					`Implement the entire assignment. ${parallel.diversity === "strategies" ? strategies[i % 4] : ""}`,
					plan,
				)
			).id;
		};
		const slots = indexes(n);
		if (adaptive) {
			const first = await generate(0);
			if (passed(s.candidates[first].checks) && passed(await this.verify("adaptive", first, plan.acceptance))) {
				s.verification.final = s.verification.adaptive;
				if (s.verificationInputs) s.verificationInputs.final = s.verificationInputs.adaptive;
				s.pool = [first];
				s.summary = "First candidate passed all checks.";
				return first;
			}
		}
		s.pool = await this.batch(slots, generate);
		this.save();
		if (adaptive) {
			const eligible = s.pool.filter((id) => passed(s.candidates[id].checks));
			if (eligible.length === 1) return eligible[0];
		}
		if (s.source && selector.finalRole && selector.strategy === "tournament" && s.decisions.length >= 2) {
			const winners = s.decisions.slice(0, 2).map((d) => d.pick);
			if (!winners.every((id): id is string => !!id && s.pool.includes(id))) throw Error("Invalid frozen bracket.");
			return select(this, selector, winners, 1);
		}
		return select(this, selector, s.pool);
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
			ask: (key, prompt, revision) => {
				const parent = s.candidates[revision.id].parent;
				if (key.startsWith("confirm-") && parent)
					return this.call(key, review.role, `Inputs: current, then previous revision. ${prompt}`, [
						revision.id,
						parent,
					]);
				return this.call(key, review.role, prompt, [revision.id]);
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
		const { parts } = z
			.strictObject({ parts: z.array(z.strictObject({ task: rationale, paths: z.array(rationale).min(1) })).length(n) })
			.parse(
				await this.call(
					"plan",
					planner.role,
					`Plan ${n} disjoint assignments. Return {"parts":[{"task":"...","paths":["relative path"]}]}.`,
					["base"],
					n,
				),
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
			z
				.strictObject({ summary: rationale })
				.parse(
					await this.call(
						key,
						role,
						`${prompt} Cite supplied evidence by file and location. Separate uncertainty. Return {"summary":"..."}.`,
						["base"],
						extra,
					),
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
		await this.lock(async () => {
			this.guard();
			if (this.state.status !== "approval") throw Error("No approval pending.");
			this.state.status = "verified";
			this.save();
		});
		if (compile(this.state.recipe).autoApply) await this.apply();
	}
	async apply() {
		await this.lock(async () => {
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
		await this.lock(async () => {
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
