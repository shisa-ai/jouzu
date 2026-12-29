import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ensurePrivateDirectory, validatePrivateDirectory, writeFilePrivateAtomic } from "../private-fs.js";
import { acquireProcessLock } from "../process-lock.js";
import { digest } from "../subagents/roles.js";
import type { DiscoveryReport } from "./discovery.js";
import type { FleetCharge } from "./metrics.js";
import { callRange, comparedInputs, compile, parseRecipe, type Recipe } from "./recipe.js";
import { materialize, type Omitted, readTree, sandboxProblem, type Tree, validateTree } from "./workspace.js";

export interface Owner {
	sessionId: string;
	branchId: string;
	id: string;
	revision: number;
}
export interface Role {
	model: string;
	effort: string;
	revision: string;
	access: "write" | "read";
	timeoutMs: number;
	context: number;
	output: number;
	instructions: string;
	usdPerMillion?: number;
}
export type Roles = Record<string, Role>;
export interface Check {
	passed: boolean;
	output: string;
	durationMs: number;
}
export interface Candidate {
	id: string;
	hash: string;
	checks: Check[];
	parent?: string;
	repair?: string;
	/** Proposed edits to check files, which were not applied. */
	ignored?: string[];
}
/** One child's reply was missing or unusable. Other candidates can still be valid. */
export class ChildError extends Error {}
export interface Decision {
	key: string;
	round: string;
	order: string[];
	pick?: string;
	reason: string;
	score?: number;
	tie?: boolean;
}
export interface Answer {
	text: string;
	charge: FleetCharge;
	served?: string;
	error?: string;
}
export interface Request {
	id: string;
	key: string;
	role: string;
	cwd: string;
	prompt: string;
	maxTokens: number;
	signal: AbortSignal;
	scope: string[];
	revision?: Candidate;
}
export interface Driver {
	start(request: Request): Promise<Answer>;
	recover(id: string): Promise<Answer>;
	bind?(owner: Owner, id: string): Promise<void>;
	check?(owner: Owner): "active" | "paused" | "cancelled";
	changed?(state: Run): void;
}
interface Attempt {
	id: string;
	key: string;
	role: string;
	attempt: number;
	input: string;
	started: number;
	reserved: number;
	bound?: boolean;
	answer?: Answer;
	error?: string;
}
export interface Run {
	version: 1;
	id: string;
	recipe: Recipe;
	recipeRevision: string;
	roles: Roles;
	owner: Owner;
	task: string;
	destination?: string;
	seed: number;
	reverse: boolean;
	created: number;
	deadline: number;
	finished?: number;
	source?: string;
	status:
		| "ready"
		| "running"
		| "paused"
		| "failed"
		| "cancelled"
		| "abstained"
		| "reviewed"
		| "approval"
		| "verified"
		| "applying"
		| "applied"
		| "accepted";
	attempts: Attempt[];
	candidates: Record<string, Candidate>;
	pool: string[];
	/** Workers that returned no usable patch, with the reason. */
	missing?: Record<string, string>;
	decisions: Decision[];
	verification: Record<string, Check[]>;
	verificationInputs?: Record<string, string>;
	selected?: string;
	preview?: string;
	summary?: string;
	report?: DiscoveryReport;
	error?: string;
	/** The files models can read and edit. Checks use the whole snapshot. Unset means every file. */
	visible?: string[];
	omitted?: Omitted[];
	pausedAt?: number;
	updated: number;
}
export interface Config {
	root: string;
	recipe: Recipe;
	roles: Roles;
	owner: Owner;
	task: string;
	files: Tree;
	visible?: string[];
	omitted?: Omitted[];
	destination?: string;
	driver: Driver;
	seed?: number;
	reverse?: boolean;
	source?: string;
}
export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const directory = (root: string, id: string) => {
	if (!uuid.test(id)) throw Error("Invalid Fleet run ID.");
	validatePrivateDirectory(root);
	const dir = join(root, id);
	validatePrivateDirectory(dir);
	return dir;
};
export const identity = (tree: Tree) => digest(Object.entries(tree).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
export function loadRun(root: string, id: string): Run {
	const path = join(directory(root, id), "state.json");
	if (!lstatSync(path).isFile()) throw Error("Fleet record unavailable.");
	const { state, hash } = JSON.parse(readFileSync(path, "utf8")) as { state: Run; hash: string };
	if (state.version !== 1 || state.id !== id || digest(state) !== hash || digest(state.recipe) !== state.recipeRevision)
		throw Error("Fleet record changed.");
	parseRecipe(state.recipe);
	return state;
}
export function runIds(root: string) {
	validatePrivateDirectory(root);
	return existsSync(root) ? readdirSync(root).filter((id) => uuid.test(id)) : [];
}
export function pruneRuns(root: string, now = Date.now()) {
	for (const id of runIds(root)) {
		try {
			const s = loadRun(root, id);
			if (!s.finished || s.finished + s.recipe.limits.retentionDays * 86400000 > now) continue;
			const lock = acquireProcessLock(join(root, `${id}.lock`));
			try {
				if (loadRun(root, id).updated === s.updated) rmSync(directory(root, id), { recursive: true });
			} finally {
				lock.release();
			}
		} catch {
			/* Skip unreadable and active runs. */
		}
	}
}
const price = z.number().positive().finite();
const count = z.number().int().nonnegative().safe().nullable();
const charge = z
	.object({
		stage: z.string(),
		input: count,
		cached: count,
		output: count,
		cost: z.number().finite().nonnegative().nullable(),
		durationMs: z.number().finite().nonnegative(),
		queueMs: z.number().finite().nonnegative(),
		retry: z.boolean().optional(),
	})
	.refine((c) => c.cached === null || c.input === null || c.cached <= c.input);

export const inputLimit = 48000;
export const visibleFiles = (files: Tree, visible?: string[]): Tree =>
	visible
		? Object.fromEntries(visible.filter((path) => Object.hasOwn(files, path)).map((path) => [path, files[path]]))
		: files;
// Budgets reserve one token per byte. Context limits use two bytes per token, which still
// overestimates source code and CJK text without rejecting prompts that fit.
const contextTokens = (bytes: number, output: number) => Math.ceil(bytes / 2) + 512 + output;

export function preflight(c: Config) {
	const recipe = parseRecipe(c.recipe);
	const plan = compile(recipe);
	const errors: string[] = [];
	if (!c.task.trim() || c.task.length > 16000) errors.push("Provide an assignment of 1–16000 characters.");
	for (const [id, access] of plan.roles) {
		const role = c.roles[id];
		if (!role?.model || role.access !== access) errors.push(`${id}: requires a ${access} role with a resolved model.`);
		if (role && recipe.limits.output > role.output) errors.push(`${id}: output exceeds the model limit.`);
		if (recipe.limits.usd !== undefined && !price.safeParse(role?.usdPerMillion).success)
			errors.push(`${id}: no enforceable price for a dollar cap.`);
	}
	if (plan.common.length || plan.acceptance.length) {
		const problem = sandboxProblem();
		if (problem) errors.push(problem);
	}
	const { min } = callRange(recipe);
	if (recipe.limits.starts < min)
		errors.push(`This recipe needs at least ${min} model calls. Its limit is ${recipe.limits.starts}.`);
	try {
		validateTree(c.files);
		const shown = visibleFiles(c.files, c.visible);
		if (c.visible && !c.visible.length) errors.push("Choose at least one file to send.");
		const bytes = Buffer.byteLength(JSON.stringify(shown));
		if (bytes > inputLimit)
			errors.push(
				`The files to send total ${bytes.toLocaleString("en-US")} bytes. The limit is ${inputLimit.toLocaleString("en-US")}. Choose fewer files. Checks still use the whole project.`,
			);
		// Find an oversized comparison before paying for the candidates it would read.
		for (const [id, count] of comparedInputs(recipe)) {
			const context = c.roles[id]?.context;
			const needed = contextTokens(bytes * count + Buffer.byteLength(c.task), recipe.limits.output);
			if (context && needed > context)
				errors.push(
					`${id}: reading ${count} ${count === 1 ? "copy" : "copies"} of these files needs about ${needed} tokens. The model accepts ${context}. Choose fewer files or a model with more context.`,
				);
		}
		const first =
			plan.kind === "compare" && plan.select?.strategy !== "adaptive" ? Math.min(plan.n, recipe.limits.concurrency) : 1;
		const reserve = first * (bytes + Buffer.byteLength(c.task) + 512 + recipe.limits.output);
		if (reserve > recipe.limits.tokens)
			errors.push(`The first step can use ${reserve} tokens. This run's limit is ${recipe.limits.tokens}.`);
	} catch (e) {
		errors.push(e instanceof Error ? e.message : String(e));
	}
	if (errors.length) throw Error(errors.join("\n"));
	return recipe;
}
export function capture(c: Config): Run {
	const recipe = preflight(c),
		created = Date.now(),
		id = randomUUID(),
		dir = directory(c.root, id);
	ensurePrivateDirectory(c.root, dir);
	materialize(join(dir, "base"), c.files);
	return {
		version: 1,
		id,
		recipe,
		recipeRevision: digest(recipe),
		roles: structuredClone(c.roles),
		owner: { ...c.owner },
		task: c.task,
		visible: c.visible,
		omitted: c.omitted?.length ? c.omitted : undefined,
		destination: c.destination,
		seed: c.seed ?? Number.parseInt(id.slice(0, 8), 16),
		reverse: c.reverse ?? false,
		source: c.source,
		created,
		deadline: created + recipe.limits.timeoutMs,
		status: "ready",
		attempts: [],
		candidates: { base: { id: "base", hash: identity(c.files), checks: [] } },
		pool: [],
		decisions: [],
		verification: {},
		updated: 0,
	};
}
export function readCandidate(root: string, s: Run, id: string): Tree {
	const c = s.candidates[id];
	if (!c || c.id !== id || !/^[-a-zA-Z0-9_.]+$/.test(id) || id.startsWith("."))
		throw Error("Missing candidate record.");
	const path = join(directory(root, s.id), id);
	validatePrivateDirectory(path);
	const tree = readTree(path);
	if (identity(tree) !== c.hash) throw Error(`Candidate ${id} changed.`);
	return tree;
}
function readReply(key: string, reply: string, schema: z.ZodType | undefined, problem: { message: string }) {
	const text = reply.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		problem.message = `Invalid JSON from ${key}.`;
		return;
	}
	if (!schema) return value;
	const parsed = schema.safeParse(value);
	if (parsed.success) return parsed.data;
	const [issue] = parsed.error.issues;
	problem.message = `Unexpected reply format from ${key}: ${[issue.path.join("."), issue.message].filter(Boolean).join(": ")}`;
	return undefined;
}
export class Journal {
	private locked = false;
	/** A person is finishing a completed run. Its deadline and owner no longer apply. */
	private finishing = false;
	readonly dir: string;
	readonly control = new AbortController();
	constructor(
		readonly root: string,
		readonly state: Run,
		readonly driver: Driver,
	) {
		this.dir = directory(root, state.id);
	}
	save() {
		const s = this.state;
		s.updated++;
		writeFilePrivateAtomic(join(this.dir, "state.json"), JSON.stringify({ state: s, hash: digest(s) }), this.root);
		this.driver.changed?.(s);
	}
	private acquire() {
		const s = this.state,
			lock = acquireProcessLock(join(this.root, `${s.id}.lock`));
		try {
			if (loadRun(this.root, s.id).updated !== s.updated) throw Error("Stale Fleet run. Reload before continuing.");
		} catch (e) {
			lock.release();
			throw e;
		}
		this.locked = true;
		return () => {
			this.locked = false;
			lock.release();
		};
	}
	async lock(action: () => Promise<void>) {
		const release = this.acquire();
		try {
			await action();
		} finally {
			release();
		}
	}
	protected async finish(action: () => Promise<void>) {
		await this.lock(async () => {
			this.finishing = true;
			try {
				await action();
			} finally {
				this.finishing = false;
			}
		});
	}
	/** Time left for one check. */
	protected checkBudget() {
		const limit = this.state.recipe.limits.checkTimeoutMs ?? 60000;
		return this.finishing ? limit : Math.min(limit, Math.max(1, this.state.deadline - Date.now()));
	}
	/** Files a child can see: its assigned selection plus anything a candidate added. */
	protected shown(id: string): Tree {
		const tree = this.tree(id);
		const { visible } = this.state;
		if (!visible) return tree;
		const base = this.tree("base");
		const allowed = new Set(visible);
		return Object.fromEntries(Object.entries(tree).filter(([path]) => allowed.has(path) || !Object.hasOwn(base, path)));
	}
	private updateControl(action: () => void) {
		const release = this.locked ? undefined : this.acquire();
		try {
			action();
		} finally {
			release?.();
		}
	}
	tree(id: string) {
		return readCandidate(this.root, this.state, id);
	}
	pause() {
		this.updateControl(() => {
			if (!["ready", "running"].includes(this.state.status)) return;
			this.state.status = "paused";
			this.state.pausedAt = Date.now();
			this.save();
		});
	}
	cancel() {
		this.updateControl(() => {
			const s = this.state;
			if (s.status === "accepted" || s.status === "cancelled") return;
			if (s.status === "applying" || s.status === "applied")
				s.error = `Cancelled during ${s.status}. Inspect the destination. Changes were not rolled back.`;
			s.status = "cancelled";
			s.finished = Date.now();
			this.control.abort();
			this.save();
		});
	}
	guard() {
		const s = this.state;
		if (this.finishing) {
			if (s.status === "cancelled" || this.control.signal.aborted) throw Error("Fleet work cancelled.");
			return;
		}
		const owner = this.driver.check?.(s.owner);
		if (owner === "cancelled") this.cancel();
		if (owner === "cancelled" || s.status === "cancelled") throw Error("Fleet work cancelled.");
		if (owner === "paused") this.pause();
		if (s.status === "paused" || owner === "paused") throw Error("Fleet work paused.");
		if (this.control.signal.aborted || Date.now() >= s.deadline) throw Error("Fleet deadline exceeded.");
	}
	async batch<T, U>(items: T[], fn: (item: T, index: number) => Promise<U>): Promise<U[]> {
		const results: U[] = [];
		let cursor = 0;
		let failure: unknown;
		await Promise.all(
			Array.from({ length: Math.min(items.length, this.state.recipe.limits.concurrency) }, async () => {
				while (cursor < items.length && !failure) {
					const index = cursor++;
					try {
						this.guard();
						results[index] = await fn(items[index], index);
					} catch (e) {
						failure ??= e;
					}
				}
			}),
		);
		if (failure) throw failure;
		return results;
	}
	private budget(next?: { role: Role; reserved: number }) {
		const {
			recipe: { limits },
			attempts,
			roles,
		} = this.state;
		if (next && attempts.length >= limits.starts) throw Error("Fleet start limit reached.");
		if (next && contextTokens(next.reserved - 512 - limits.output, limits.output) > next.role.context)
			throw new ChildError("The prompt exceeds the model's context limit.");
		const estimate = (role: Role, tokens: number) => {
			if (limits.usd === undefined) return 0;
			const rate = price.safeParse(role.usdPerMillion);
			if (!rate.success) throw Error("No enforceable price for a dollar cap.");
			return (tokens * rate.data) / 1e6;
		};
		let tokens = next?.reserved ?? 0,
			usd = next ? estimate(next.role, tokens) : 0;
		for (const a of attempts) {
			const c = a.answer?.charge;
			if (a.answer && !charge.safeParse(c).success) throw Error("Invalid child accounting.");
			if (
				c &&
				((c.output !== null && c.output > limits.output) || (c.input !== null && c.input + limits.output > a.reserved))
			)
				throw Error("Child exceeded the reserved budget.");
			// Unknown usage holds its reservation without changing the recorded charge.
			const used = c && c.input !== null && c.output !== null ? c.input + c.output : a.reserved;
			tokens += used;
			usd += c?.cost ?? estimate(roles[a.role], used);
		}
		if (tokens > limits.tokens || (limits.usd !== undefined && usd > limits.usd))
			throw Error("Fleet budget exhausted.");
	}
	async call<T = unknown>(
		key: string,
		roleId: string,
		instruction: string,
		ids: string[],
		extra: unknown = null,
		schema?: z.ZodType<T>,
	): Promise<T> {
		const s = this.state,
			role = s.roles[roleId],
			limits = s.recipe.limits;
		const inputs = ids.map((id) => ({
			files: this.shown(id),
			checks: s.candidates[id].checks.map((c) => ({ passed: c.passed, output: c.output.slice(0, 1200) })),
		}));
		const prompt = JSON.stringify({ task: s.task, role: role.instructions, instruction, inputs, extra });
		const input = digest([prompt, ids, role]);
		const reserved = Buffer.byteLength(prompt) + 512 + limits.output;
		for (let n = 0; n <= limits.retries; n++) {
			let a = s.attempts.find((x) => x.key === key && x.attempt === n);
			const fresh = !a;
			if (!a) {
				this.guard();
				this.budget({ role, reserved });
				a = { id: randomUUID(), attempt: n, key, input, role: roleId, reserved, started: Date.now() };
				s.attempts.push(a);
				this.save();
			}
			if (a.input !== input || a.role !== roleId) throw Error("Stale child inputs.");
			if (a.reserved !== reserved) throw Error("Stale child reservation.");
			if ((!a.answer && !a.error) || !a.bound) {
				const cwd = join(this.dir, `job-${a.id}`);
				if (fresh) materialize(cwd, inputs[0]?.files ?? {});
				await this.collect(a, fresh, {
					id: a.id,
					key,
					role: roleId,
					cwd,
					prompt,
					maxTokens: limits.output,
					scope: ids,
					revision: structuredClone(s.candidates[ids[0]]),
				});
			}
			this.guard();
			this.budget();
			if (!a.bound) throw Error("Fleet deadline exceeded before the wait receipt arrived.");
			if (!a.error && !a.answer) throw Error("Missing child result.");
			for (const id of ids) this.tree(id);
			if (!a.error && a.answer) {
				const problem = { message: "" };
				const value = readReply(key, a.answer.text, schema, problem);
				if (!problem.message) return value as T;
				a.error = problem.message;
				this.save();
			}
			// Without an answer, a repeated start could duplicate work whose receipt was lost.
			if (n < limits.retries && a.answer) continue;
			throw new ChildError(a.error);
		}
		throw Error("Fleet retries exhausted.");
	}
	private async collect(a: Attempt, fresh: boolean, request: Omit<Request, "signal">) {
		const s = this.state;
		const timeout = s.roles[a.role].timeoutMs;
		// Recovery uses the original child deadline. Only a receipt-only retry gets a fresh window.
		const deadline = Math.min(s.deadline, (a.answer || a.error ? Date.now() : a.started) + timeout);
		const controller = new AbortController();
		const signal = AbortSignal.any([controller.signal, this.control.signal]);
		const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
		const bounded = async <T>(operation: () => Promise<T>) => {
			const expired = () => {
				if (signal.aborted || Date.now() >= deadline) throw Error("Child timed out or cancelled.");
			};
			expired();
			let abort!: () => void;
			const stopped = new Promise<never>((_, reject) => {
				abort = () => reject(Error("Child timed out or cancelled."));
				signal.addEventListener("abort", abort, { once: true });
			});
			try {
				const result = await Promise.race([
					stopped,
					Promise.resolve().then(() => {
						expired();
						return operation();
					}),
				]);
				expired();
				return result;
			} finally {
				signal.removeEventListener("abort", abort);
			}
		};
		const receive = async () => {
			if (a.answer || a.error) return;
			try {
				const answer = await bounded(() => {
					if (!fresh) return this.driver.recover(a.id);
					this.guard();
					return this.driver.start({ ...request, signal });
				});
				const parsed = charge.safeParse(answer.charge);
				if (!parsed.success) throw Error("Invalid child accounting.");
				a.answer = { ...answer, charge: parsed.data };
				if (a.attempt) a.answer.charge.retry = true;
				if (answer.error) a.error = answer.error;
				this.budget();
			} catch (e) {
				a.error = e instanceof Error && e.message ? e.message : "Child execution failed.";
			}
			this.save();
		};
		const bind = async () => {
			if (a.bound) return;
			try {
				const bindWait = this.driver.bind;
				if (bindWait) await bounded(() => bindWait.call(this.driver, { ...s.owner }, a.id));
				a.bound = true;
			} catch {
				if (s.status === "cancelled" || Date.now() >= s.deadline || (signal.aborted && deadline === s.deadline)) return;
				s.error = `Wait receipt missing for ${a.id}. Resume to reconcile.`;
				this.pause();
			}
			this.save();
		};
		try {
			// Drain both journal writers before releasing the lock, even if a save fails.
			const results = await Promise.allSettled([receive(), bind()]);
			for (const result of results) if (result.status === "rejected") throw result.reason;
		} finally {
			clearTimeout(timer);
		}
	}
}
export const rationale = z.string().trim().min(1).max(8000);
