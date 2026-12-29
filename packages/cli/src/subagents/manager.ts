import { type ChildProcess, execFileSync, fork, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	appendFileSync,
	closeSync,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { CatalogMessageId, catalogText, defaultCatalog } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import type { NotificationRecord } from "../notifications/inbox.js";
import { pathDigest } from "../path-digest.js";
import type { JouzuPaths } from "../paths.js";
import { ensurePrivateDirectory, writeFilePrivateAtomic } from "../private-fs.js";
import { acquireProcessLock, type ProcessLock, ProcessLockError } from "../process-lock.js";
import type { ChildContext } from "./context.js";
import { parseLanguageLimitation, roleLanguageContract, snapshotLanguageContract } from "./language.js";
import type { WorkerCommand, WorkerEvent, WorkerLaunch } from "./protocol.js";
import { captureReviewCandidate, type ReviewCandidate } from "./review.js";
import {
	type AgentRole,
	type AgentThinkingLevel,
	DEFAULT_WORKSPACE_WRITERS,
	digest,
	isSameModelSelector,
	parseAgentConfig,
	parseConcurrency,
	parseWorkspaceWriters,
	THINKING_LEVELS,
	type WorkspaceWriterPolicy,
} from "./roles.js";
import { readSessionTrace, type TracePage, type TraceQuery } from "./trace.js";
import { addWorkerUsage, type RunUsage } from "./usage.js";

export type RunStatus = "queued" | "starting" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
export interface AgentRun {
	sideBranchId?: string;
	sideDestination?: string;
	sideReference?: { entryId: string | null; capturedAt: string; truncated: boolean };
	purpose?: WorkerLaunch["purpose"];
	id: string;
	completion?: Omit<NotificationRecord, "id">;
	parentSessionId: string;
	parentEntryId?: string;
	previousRunId?: string;
	role: AgentRole;
	roleRevision: string;
	model: { provider: string; id: string; name?: string };
	thinkingLevel?: AgentThinkingLevel;
	review?: { candidate: ReviewCandidate; status: "pending" | "unchanged" | "changed" | "unverified" };
	cwd: string;
	task: string;
	status: RunStatus;
	createdAt: string;
	updatedAt: string;
	sessionFile?: string;
	childSessionId?: string;
	context?: Omit<ChildContext, "entries">;
	scheduleWarning?: string;
	cancelledSchedules?: number;
	parentContextFile?: string;
	currentTool?: string;
	limits?: { contextWindow: number; maxTokens: number; compactAboveTokens?: number };
	result?: string;
	/** Evidence received before exit, not proof of successful completion. */
	fleetReceipt?: { status: "completed" | "failed" | "cancelled"; text: string };
	usage: RunUsage;
}
export interface WorkerHandle {
	send(command: WorkerCommand): void;
	stop(): Promise<void>;
}
export type WorkerFactory = (
	launch: WorkerLaunch,
	emit: (event: WorkerEvent) => void,
	exit: (success: boolean) => void,
	/** The session bundle, so a factory-rendered failure sentence localizes. */
	catalog?: CatalogBundle,
) => WorkerHandle;

const ACTIVE = new Set<RunStatus>(["queued", "starting", "running"]);
export function isActiveRun(run: AgentRun): boolean {
	return ACTIVE.has(run.status);
}
export function roleCanWrite(role: AgentRole): boolean {
	return role.tools.some((name) => ["write", "edit", "bash", "powershell"].includes(name));
}
export function workerEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const name of [
		"PATH",
		"HOME",
		"USERPROFILE",
		"SYSTEMROOT",
		"SystemRoot",
		"WINDIR",
		"COMSPEC",
		"PATHEXT",
		"TEMP",
		"TMP",
		"TMPDIR",
		"LANG",
		"LC_ALL",
		"SHELL",
	])
		if (source[name]) env[name] = source[name];
	return { ...env, PI_SKIP_VERSION_CHECK: "1", NO_COLOR: "1" };
}
function killTree(child: ChildProcess): Promise<void> {
	return new Promise((done) => {
		if (!child.pid) return done();
		if (process.platform === "win32") {
			const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
				windowsHide: true,
				stdio: "ignore",
				shell: false,
			});
			killer.once("error", () => {
				child.kill("SIGKILL");
				done();
			});
			killer.once("close", () => done());
		} else {
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {
				try {
					child.kill("SIGKILL");
				} catch {}
			}
			done();
		}
	});
}
export const processWorker: WorkerFactory = (launch, emit, onExit, catalog = defaultCatalog()) => {
	if (launch.purpose === "fleet") throw new Error("Fleet requires a dedicated worker factory.");
	const child = fork(new URL("./worker.js", import.meta.url), [], {
		cwd: launch.cwd,
		env: workerEnvironment(),
		execArgv: [],
		stdio: ["ignore", "ignore", "ignore", "ipc"],
		// On Windows, libuv otherwise kills the worker with its parent before the IPC disconnect
		// handler can abort the tool and stop the shell's descendants.
		detached: true,
		windowsHide: true,
	});
	let exited = false;
	let resolveExit: () => void;
	const closed = new Promise<void>((done) => {
		resolveExit = done;
	});
	child.on("message", (event: WorkerEvent) => emit(event));
	const finish = (ok: boolean) => {
		if (exited) return;
		exited = true;
		void killTree(child).finally(() => {
			resolveExit();
			onExit(ok);
		});
	};
	child.once("error", () => finish(false));
	child.once("exit", (code) => finish(code === 0));
	child.send({ type: "start", launch } satisfies WorkerCommand, (error) => {
		if (error) finish(false);
	});
	return {
		send(command) {
			if (exited || !child.connected) throw new Error(catalogText(catalog, CatalogMessageId.subagentAgentNotRunning));
			child.send(command, (error) => {
				if (error) finish(false);
			});
		},
		async stop() {
			if (exited) return closed;
			// Pi aborts active tools before exiting. Preserve a descendant list for forced cleanup.
			let descendants: number[] = [];
			if (process.platform !== "win32" && child.pid) {
				try {
					const pairs = execFileSync("ps", ["-eo", "pid=,ppid="], { encoding: "utf8", timeout: 2000 })
						.trim()
						.split("\n")
						.map((line) => line.trim().split(/\s+/).map(Number));
					const parents = new Set([child.pid]);
					for (let changed = true; changed; ) {
						changed = false;
						for (const [pid, parent] of pairs)
							if (parents.has(parent) && !parents.has(pid)) {
								parents.add(pid);
								changed = true;
							}
					}
					descendants = [...parents].filter((pid) => pid !== child.pid);
				} catch {}
			}
			if (child.connected) child.send({ type: "stop" } satisfies WorkerCommand, () => {});
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([
				closed,
				new Promise<void>((done) => {
					timer = setTimeout(done, 3000);
				}),
			]);
			clearTimeout(timer);
			for (const pid of descendants.reverse()) {
				try {
					process.kill(pid, "SIGKILL");
				} catch {}
			}
			if (!exited) await killTree(child);
			await closed;
		},
	};
};
function ownedJson(path: string): AgentRun {
	const stat = lstatSync(path);
	if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1_000_000)
		throw new Error("Storage: invalid agent run record.");
	const run = JSON.parse(readFileSync(path, "utf8")) as AgentRun;
	parseAgentConfig({ schemaVersion: 1, maxConcurrent: 1, roles: [run.role] });
	if (
		(run.purpose !== undefined && run.purpose !== "side-conversation" && run.purpose !== "fleet") ||
		!run.model ||
		typeof run.model.id !== "string" ||
		typeof run.model.provider !== "string" ||
		(run.thinkingLevel !== undefined && !THINKING_LEVELS.includes(run.thinkingLevel)) ||
		typeof run.cwd !== "string" ||
		typeof run.createdAt !== "string" ||
		typeof run.task !== "string" ||
		!run.usage ||
		!["queued", "starting", "running", "completed", "failed", "cancelled", "interrupted"].includes(run.status) ||
		run.roleRevision !== digest(run.role)
	)
		throw new Error("Invalid agent run record.");
	if (run.completion !== undefined) {
		const receipt = run.completion;
		if (
			!receipt ||
			typeof receipt.revision !== "string" ||
			!/^[a-f0-9-]{36}$/.test(receipt.revision) ||
			typeof receipt.handled !== "boolean" ||
			(receipt.batchId !== undefined &&
				(typeof receipt.batchId !== "string" || !/^[a-f0-9-]{36}$/.test(receipt.batchId))) ||
			(receipt.contentHash !== undefined &&
				(typeof receipt.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(receipt.contentHash)))
		)
			throw new Error("Storage: invalid agent completion record.");
	}
	return run;
}
export class SubagentManager {
	private readonly root: string;
	private readonly runs = new Map<string, AgentRun>();
	private readonly pending = new Map<string, { launch: WorkerLaunch; factory: WorkerFactory }>();
	private readonly workers = new Map<string, WorkerHandle>();
	private readonly cooldowns = new Map<string, number>();
	deferProvider(provider: string, until: number): void {
		if (until <= (this.cooldowns.get(provider) ?? 0)) return;
		this.cooldowns.set(provider, until);
		for (const [id, worker] of this.workers) {
			if (this.runs.get(id)?.model.provider !== provider) continue;
			try {
				worker.send({ type: "cooldown", until: until + Math.floor(Math.random() * 500) });
			} catch {
				/* Already exiting. */
			}
		}
	}
	private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly results = new Map<string, WorkerEvent & { type: "result" }>();
	private readonly listeners = new Set<() => void>();
	private readonly releases = new Map<string, ProcessLock>();
	private releaseOwner?: ProcessLock;
	private queueTimer?: ReturnType<typeof setTimeout>;
	private disposed = false;
	private pumping = false;
	private storageError?: string;
	private releaseError?: Error;
	private maxConcurrent: number;
	private workspaceWriters: WorkspaceWriterPolicy = DEFAULT_WORKSPACE_WRITERS;
	constructor(
		private readonly paths: JouzuPaths,
		readonly parentSessionId: string,
		maxConcurrent: number,
		private readonly factory: WorkerFactory = processWorker,
		private readonly onComplete?: (run: AgentRun) => void,
		private readonly catalog: CatalogBundle = defaultCatalog(),
	) {
		this.maxConcurrent = parseConcurrency(maxConcurrent);
		this.root = join(paths.stateDir, "subagents", pathDigest(parentSessionId));
		if (!existsSync(this.root)) return;
		for (const id of readdirSync(this.root)) {
			if (!/^[a-f0-9-]{36}$/.test(id)) continue;
			try {
				if (lstatSync(join(this.root, id)).isSymbolicLink()) throw new Error("Invalid run directory.");
				const run = ownedJson(join(this.root, id, "run.json"));
				if (run.id === id && run.parentSessionId === parentSessionId) this.runs.set(id, run);
			} catch {
				// The record's own invariant sentence never reaches a user: this catch replaces it
				// with the recovery sentence below, which is the only text the manager rethrows.
				this.storageError = catalogText(this.catalog, CatalogMessageId.subagentStorageRecordUnreadable);
			}
		}
	}
	/** Render a human-facing failure sentence from this manager's session bundle. */
	private msg(id: CatalogMessageId, args?: Readonly<Record<string, string | number>>): string {
		return catalogText(this.catalog, id, args);
	}
	private directory(id: string): string {
		const path = join(this.root, id);
		if (existsSync(path) && lstatSync(path).isSymbolicLink())
			throw new Error(this.msg(CatalogMessageId.subagentInvalidRunDirectory));
		return path;
	}
	attach(): void {
		// A session that never started an agent has nothing to own or recover, and writes nothing until
		// its first launch, which takes ownership itself.
		if (!existsSync(this.root)) return;
		this.acquireOwner();
	}
	/**
	 * Concurrency and workspace-writer settings are saved from Workflow while
	 * the session runs, so a raised limit starts queued work immediately.
	 */
	setConcurrency(maxConcurrent: number): void {
		this.maxConcurrent = parseConcurrency(maxConcurrent);
		this.pump();
	}
	setWorkspaceWriters(policy: WorkspaceWriterPolicy): void {
		this.workspaceWriters = parseWorkspaceWriters(policy);
		this.pump();
	}
	private acquireOwner(): void {
		if (this.disposed) throw new Error(this.msg(CatalogMessageId.subagentSessionClosed));
		if (this.storageError) throw new Error(this.storageError);
		if (this.releaseOwner) return;
		ensurePrivateDirectory(this.paths.stateDir, this.root);
		// Ownership is a held database reservation, so a killed process releases
		// it and a leftover file never blocks this session.
		try {
			this.releaseOwner = acquireProcessLock(join(this.root, "owner.sqlite"));
		} catch (error) {
			if (error instanceof ProcessLockError && error.reason === "busy")
				throw new Error(this.msg(CatalogMessageId.subagentAgentsOwnedByAnotherProcess));
			throw error;
		}
		for (const run of this.runs.values())
			if (isActiveRun(run)) {
				run.status = "interrupted";
				run.result = "Previous execution could not be verified. Inspect the workspace before resuming.";
				this.finalize(run);
			}
	}
	private persist(run: AgentRun): void {
		run.updatedAt = new Date().toISOString();
		writeFilePrivateAtomic(join(this.directory(run.id), "run.json"), `${JSON.stringify(run)}\n`, this.root);
	}
	private event(run: AgentRun, event: unknown): void {
		const path = join(this.directory(run.id), "events.jsonl");
		if (existsSync(path) && lstatSync(path).isSymbolicLink())
			throw new Error(this.msg(CatalogMessageId.subagentInvalidEventFile));
		appendFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), ...(event as object) })}\n`, {
			mode: 0o600,
		});
	}
	private changed(): void {
		for (const listener of this.listeners) {
			try {
				listener();
			} catch {}
		}
	}
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	list(): AgentRun[] {
		return [...this.runs.values()]
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
			.map((run) => structuredClone(run));
	}
	get(id: string): AgentRun {
		const run = this.runs.get(id);
		if (!run) throw new Error(this.msg(CatalogMessageId.subagentRunNotFoundInSession));
		return structuredClone(run);
	}
	saveNotification(id: string, change: Partial<NotificationRecord>): void {
		this.acquireOwner();
		const run = this.runs.get(id);
		if (!run?.completion) throw new Error(this.msg(CatalogMessageId.subagentCompletionRecordNotFound));
		const next = structuredClone(run);
		next.completion = { ...run.completion, ...change };
		writeFilePrivateAtomic(join(this.directory(id), "run.json"), `${JSON.stringify(next)}\n`, this.root);
		this.runs.set(id, next);
		this.changed();
	}
	read(id: string, offset = 0, limit = 12_000): { text: string; nextOffset: number | null; totalBytes: number } {
		this.get(id);
		if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 32_000)
			throw new Error(this.msg(CatalogMessageId.subagentReadBounds));
		const path = join(this.directory(id), "events.jsonl");
		if (!existsSync(path)) return { text: "No output yet.", nextOffset: null, totalBytes: 0 };
		const stat = lstatSync(path);
		if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(this.msg(CatalogMessageId.subagentInvalidEventFile));
		if (offset > stat.size) throw new Error(this.msg(CatalogMessageId.subagentReadPastEnd));
		const fd = openSync(path, "r");
		try {
			const data = Buffer.alloc(Math.min(Math.max(limit, 4) + 3, stat.size - offset));
			const read = readSync(fd, data, 0, data.length, offset);
			let bytes = Math.min(Math.max(limit, 4), read);
			// Include a complete UTF-8 character at the page boundary.
			while (bytes < read && (data[bytes] & 0xc0) === 0x80) bytes++;
			if (offset && read && (data[0] & 0xc0) === 0x80)
				throw new Error(this.msg(CatalogMessageId.subagentReadCharacterBoundary));
			return {
				text: data.subarray(0, bytes).toString("utf8"),
				nextOffset: offset + bytes < stat.size ? offset + bytes : null,
				totalBytes: stat.size,
			};
		} finally {
			closeSync(fd);
		}
	}
	async trace(id: string, options?: TraceQuery): Promise<TracePage> {
		const run = this.get(id);
		if (!run.sessionFile)
			return { records: [], nextOffset: null, totalBytes: 0, notice: "No saved child messages yet." };
		if (!existsSync(run.sessionFile) || !this.containsSession(run.sessionFile))
			throw new Error(this.msg(CatalogMessageId.subagentChildSessionUnavailable));
		return readSessionTrace(run.sessionFile, options, this.catalog);
	}
	launch(launch: Omit<WorkerLaunch, "directory">, parentEntryId?: string, previousRunId?: string): AgentRun {
		if (launch.purpose === "fleet") throw new Error("Use launchFleet for Fleet runs.");
		if (!launch.task.trim() || launch.task.length > 32_000)
			throw new Error(this.msg(CatalogMessageId.subagentTaskLength));
		return this.enqueue(randomUUID(), launch, this.factory, parentEntryId, previousRunId);
	}
	launchFleet(id: string, launch: Omit<WorkerLaunch, "directory" | "purpose">, factory: WorkerFactory): AgentRun {
		if (typeof id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))
			throw new Error("Invalid Fleet run UUID.");
		if (typeof factory !== "function" || factory === processWorker)
			throw new Error("Fleet requires a dedicated worker factory.");
		if (launch.context || launch.parentContextFile || launch.sideContext || launch.sessionFile)
			throw new Error("Fleet requires fresh input without session context.");
		if (!launch.task.trim() || Buffer.byteLength(launch.task) > 256 * 1024)
			throw new Error("Fleet input must contain text and fit within 256 KiB.");
		return this.enqueue(id, { ...launch, purpose: "fleet" }, factory);
	}
	private enqueue(
		id: string,
		launch: Omit<WorkerLaunch, "directory">,
		factory: WorkerFactory,
		parentEntryId?: string,
		previousRunId?: string,
	): AgentRun {
		this.acquireOwner();
		if (launch.role.placement === "main") throw new Error(this.msg(CatalogMessageId.subagentChildPlacementRequired));
		if (this.pending.size >= 32) throw new Error(this.msg(CatalogMessageId.subagentQueueFull));
		const fleet = launch.purpose === "fleet";
		if (this.runs.has(id)) throw new Error("Agent run ID already exists.");
		const now = new Date().toISOString();
		const run: AgentRun = {
			id,
			...(launch.purpose
				? {
						purpose: launch.purpose,
						sideDestination: launch.sideContext?.destination,
						sideBranchId: launch.sideContext?.branchId,
						sideReference: launch.sideContext
							? {
									entryId: launch.sideContext.entryId,
									capturedAt: launch.sideContext.capturedAt,
									truncated: launch.sideContext.truncated,
								}
							: undefined,
					}
				: {}),
			parentSessionId: this.parentSessionId,
			parentEntryId,
			previousRunId,
			role: structuredClone(launch.role),
			roleRevision: digest(launch.role),
			thinkingLevel: launch.thinkingLevel,
			model: { provider: launch.model.provider, id: launch.model.id, name: launch.model.name },
			limits: {
				contextWindow: launch.model.contextWindow,
				maxTokens: launch.model.maxTokens,
				compactAboveTokens: launch.purpose
					? undefined
					: launch.model.contextWindow - SettingsManager.inMemory().getCompactionSettings(launch.model).reserveTokens,
			},
			cwd: realpathSync(launch.cwd),
			task: fleet ? `Fleet ${digest(launch.task)}` : launch.task,
			status: "queued",
			createdAt: now,
			updatedAt: now,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: null, costComplete: true },
		};
		let sessionFile: string | undefined;
		if (previousRunId) {
			if (launch.context) throw new Error(this.msg(CatalogMessageId.subagentResumeParentContextKeep));
			const previous = this.get(previousRunId);
			if (isActiveRun(previous)) throw new Error(this.msg(CatalogMessageId.subagentResumeActiveRun));
			if (
				previous.purpose !== run.purpose ||
				previous.sideBranchId !== run.sideBranchId ||
				previous.sideDestination !== run.sideDestination ||
				previous.cwd !== run.cwd ||
				previous.roleRevision !== run.roleRevision ||
				(!isSameModelSelector(previous.role.model) &&
					(previous.model.id !== run.model.id || previous.model.provider !== run.model.provider))
			)
				throw new Error(this.msg(CatalogMessageId.subagentResumeIdentityRequired));
			sessionFile = previous.sessionFile;
			run.context = previous.context;
			run.parentContextFile = previous.parentContextFile;
			if (run.parentContextFile && (!existsSync(run.parentContextFile) || !this.containsSession(run.parentContextFile)))
				throw new Error(this.msg(CatalogMessageId.subagentParentContextUnavailable));
			// A side request that stopped before the worker opened a transcript still
			// belongs to the thread. Its successor can create the first transcript.
			if (!sessionFile) {
				if (run.purpose !== "side-conversation" || previous.status === "completed")
					throw new Error(this.msg(CatalogMessageId.subagentChildSessionMissing));
				if ([...this.runs.values()].some((other) => other.previousRunId === previousRunId && isActiveRun(other)))
					throw new Error(this.msg(CatalogMessageId.subagentChildFollowUpActive));
			} else {
				if (
					[...this.runs.values()].some(
						(other) =>
							isActiveRun(other) &&
							(other.sessionFile === sessionFile || this.pending.get(other.id)?.launch.sessionFile === sessionFile),
					)
				)
					throw new Error(this.msg(CatalogMessageId.subagentChildFollowUpActive));
				if (!existsSync(sessionFile) || !this.containsSession(sessionFile))
					throw new Error(this.msg(CatalogMessageId.subagentChildSessionMissing));
			}
		}
		run.sessionFile = sessionFile;
		if (!fleet && run.role.judging) run.review = { candidate: captureReviewCandidate(run.cwd), status: "pending" };
		// A manager constructed before another owner ran may not have loaded its records.
		if (fleet) mkdirSync(this.directory(id), { mode: 0o700 });
		else ensurePrivateDirectory(this.root, this.directory(id));
		if (!previousRunId && launch.context) {
			const { entries, ...context } = structuredClone(launch.context);
			run.context = context;
			if (context.parentLookup || context.mode !== "fresh") {
				const snapshot = `${[
					JSON.stringify({ type: "session", version: 3, id: context.parentSessionId, cwd: run.cwd }),
					...entries.map((entry) => JSON.stringify(entry)),
				].join("\n")}\n`;
				if (Buffer.byteLength(snapshot) > 32_000_000)
					throw new Error(this.msg(CatalogMessageId.subagentParentSnapshotTooLarge));
				run.parentContextFile = join(this.directory(id), "parent-context.jsonl");
				writeFilePrivateAtomic(run.parentContextFile, snapshot, this.root);
			}
		}
		this.persist(run);
		this.event(run, { type: "task", text: run.task, roleRevision: run.roleRevision });
		this.runs.set(id, run);
		const workerLaunch: WorkerLaunch = {
			...launch,
			role: structuredClone(fleet ? { ...run.role, tools: [] } : run.role),
			model: structuredClone(launch.model),
			auth: structuredClone(launch.auth),
			// Snapshot the role's language contract at launch. A parent-side change
			// after this point cannot reach the running child.
			languageContract: snapshotLanguageContract(
				launch.languageContract ?? roleLanguageContract(run.role, undefined, launch.profile),
			),
			task: run.review
				? `${launch.task}\n\nReview candidate for workspace ${JSON.stringify(run.cwd)}: ${JSON.stringify(run.review.candidate)}. This identity covers only that workspace, not sibling repositories or the full assignment. Inspect the assigned scope independently. Return findings with severity, file/line, failure conditions and evidence, then coverage and checks you could not perform. A response is not approval to ship.`
				: launch.task,
			cwd: run.cwd,
			parentContextFile: run.parentContextFile,
			context: launch.context
				? structuredClone(launch.context)
				: run.context
					? { ...run.context, entries: [] }
					: undefined,
			directory: sessionFile ? dirname(sessionFile) : this.directory(id),
			sessionFile,
		};
		this.pending.set(id, { launch: workerLaunch, factory });
		this.pump();
		this.changed();
		return this.get(id);
	}
	private containsSession(path: string): boolean {
		const rel = relative(realpathSync(this.root), realpathSync(path));
		return (
			!!rel &&
			!isAbsolute(rel) &&
			rel !== ".." &&
			!rel.startsWith(`..${sep}`) &&
			lstatSync(path).isFile() &&
			!lstatSync(path).isSymbolicLink()
		);
	}
	private pump(): void {
		if (this.pumping || this.disposed) return;
		this.pumping = true;
		try {
			for (const [id, { launch, factory }] of this.pending) {
				if (this.workers.size >= this.maxConcurrent) break;
				const run = this.runs.get(id);
				if (!run) continue;
				if (this.releaseError) {
					this.pending.delete(id);
					run.status = "failed";
					run.result = this.releaseError.message;
					this.finalize(run);
					continue;
				}
				const sameWorkspace = [...this.workers.keys()]
					.map((key) => this.runs.get(key))
					.filter((other): other is AgentRun => other !== undefined)
					.filter((other) => other.cwd === run.cwd && other.purpose !== "side-conversation");
				// "parallel" is the user's explicit choice to let writers share one
				// workspace, so the per-workspace guard and the cross-session writer
				// lock below are both skipped.
				const serializeWriters = this.workspaceWriters === "serialize";
				if (
					run.purpose !== "side-conversation" &&
					serializeWriters &&
					(sameWorkspace.some((other) => roleCanWrite(other.role)) || (roleCanWrite(run.role) && sameWorkspace.length))
				)
					continue;
				let lock: ProcessLock | undefined;
				try {
					// Serialize workspace writers across parent sessions as well.
					if (serializeWriters && roleCanWrite(run.role))
						lock = acquireProcessLock(join(this.paths.stateDir, "subagent-writers", `${pathDigest(run.cwd)}.sqlite`));
				} catch (error) {
					if (error instanceof ProcessLockError && error.reason === "busy") continue;
					this.pending.delete(id);
					run.status = "failed";
					run.result = `Workspace lock failed: ${error instanceof Error ? error.message : String(error)}`;
					this.finalize(run);
					continue;
				}
				if (lock) this.releases.set(id, lock);
				this.pending.delete(id);
				// Fleet workers have no session transcript and never send ready.
				run.status = run.purpose === "fleet" ? "running" : "starting";
				this.persist(run);
				try {
					const handle = factory(
						{ ...launch, cooldownUntil: this.cooldowns.get(run.model.provider) },
						(event) => this.receive(id, event),
						(ok) => this.exited(id, ok),
						this.catalog,
					);
					// An in-process factory may already have called exit before returning.
					if (!isActiveRun(run)) continue;
					this.workers.set(id, handle);
					this.timers.set(
						id,
						setTimeout(() => {
							void this.stop(id, "Agent timed out. Work is incomplete.", "failed").catch(() => {});
						}, run.role.timeoutSeconds * 1000),
					);
				} catch {
					this.exited(id, false);
				}
			}
		} finally {
			this.pumping = false;
		}
		if (this.pending.size && !this.queueTimer)
			this.queueTimer = setTimeout(() => {
				this.queueTimer = undefined;
				this.pump();
			}, 500);
	}
	private receive(id: string, event: WorkerEvent): void {
		const run = this.runs.get(id);
		if (!run || !isActiveRun(run)) return;
		if (run.purpose === "fleet" && (this.results.has(id) || (event.type !== "usage" && event.type !== "result")))
			return;
		try {
			if (event.type === "ready") {
				run.status = "running";
				run.sessionFile = event.sessionFile;
				run.childSessionId = event.sessionId;
				const until = this.cooldowns.get(run.model.provider);
				if (until && until > Date.now()) this.workers.get(id)?.send({ type: "cooldown", until });
			}
			if (event.type === "schedule_warning") run.scheduleWarning = event.text;
			if (event.type === "schedules_cancelled") run.cancelledSchedules = event.count;
			if (event.type === "retry") {
				run.currentTool = `${event.limited ? "429 · " : ""}retry ${event.attempt}/2`;
				if (event.limited) this.deferProvider(run.model.provider, event.until);
			}
			if (event.type === "activity") run.currentTool = event.tool;
			if (event.type === "usage") addWorkerUsage(run.usage, event);
			if (event.type === "result") {
				this.results.set(id, event);
				if (run.purpose === "fleet") run.fleetReceipt = { status: event.status, text: event.text };
			}
			this.event(run, event);
			this.persist(run);
			this.changed();
		} catch {
			void this.stop(id, "Storage failed while recording this agent. Work is incomplete.", "failed").catch(() => {});
		}
	}
	private exited(id: string, success: boolean): void {
		const run = this.runs.get(id);
		if (!run || (!this.workers.has(id) && !isActiveRun(run))) return;
		clearTimeout(this.timers.get(id));
		this.timers.delete(id);
		this.workers.delete(id);
		this.releaseHeld(this.releases.get(id));
		this.releases.delete(id);
		const result = this.results.get(id);
		this.results.delete(id);
		if (this.releaseError) {
			run.status = "failed";
			run.result = this.releaseError.message;
		} else if (isActiveRun(run)) {
			run.status = success && result ? result.status : "failed";
			if (success && result) delete run.fleetReceipt;
			run.result =
				success && result
					? result.text
					: "Agent exited before a complete result was recorded. Inspect its output before retrying.";
		}
		this.finalize(run);
	}
	private finalize(run: AgentRun): void {
		const limitation = run.purpose !== "fleet" && parseLanguageLimitation(run.result);
		if (limitation) {
			const notice = `The child reported a language limitation (contract ${limitation.contractId}): ${limitation.detail}`;
			if (!run.result?.includes(notice)) run.result = [notice, run.result].filter(Boolean).join("\n");
		}
		if (run.scheduleWarning && !run.result?.includes(run.scheduleWarning))
			run.result = [run.scheduleWarning, run.result].filter(Boolean).join("\n");
		if (run.cancelledSchedules) {
			const notice = `${run.cancelledSchedules} pending child schedule${run.cancelledSchedules === 1 ? "" : "s"} cancelled. Ask the parent to schedule any remaining future work.`;
			if (!run.result?.includes(notice)) run.result = [notice, run.result].filter(Boolean).join("\n");
		}
		if (run.review) {
			const after = captureReviewCandidate(run.cwd);
			run.review.status =
				!after.identity || !run.review.candidate.identity
					? "unverified"
					: after.identity === run.review.candidate.identity
						? "unchanged"
						: "changed";
			if (run.review.status !== "unchanged")
				run.result = `Review candidate ${run.review.status}; this result does not establish the final workspace state.\n${run.result ?? ""}`;
		}
		run.currentTool = undefined;
		if (run.purpose !== "side-conversation")
			run.completion ??= { revision: randomUUID(), handled: run.purpose === "fleet" };
		try {
			this.persist(run);
			this.event(run, { type: "terminal", status: run.status });
		} catch {
			this.storageError = this.msg(CatalogMessageId.subagentStorageSaveFailed);
		}
		this.changed();
		if (!this.disposed && !run.purpose) this.onComplete?.(structuredClone(run));
		this.pump();
	}
	steer(id: string, text: string): string {
		this.acquireOwner();
		if (this.get(id).purpose === "fleet") throw new Error(this.msg(CatalogMessageId.subagentRunNotFoundInSession));
		if (!text.trim() || text.length > 16_000) throw new Error(this.msg(CatalogMessageId.subagentMessageLength));
		const worker = this.workers.get(id);
		if (!worker) throw new Error(this.msg(CatalogMessageId.subagentNotRunningUseResume));
		const receipt = randomUUID();
		const run = this.runs.get(id);
		if (run) this.event(run, { type: "steer", id: receipt, status: "accepted", text });
		worker.send({ type: "steer", id: receipt, text });
		return receipt;
	}
	async stop(
		id: string,
		reason = "Agent cancelled. Inspect its changes before continuing.",
		status: "cancelled" | "failed" = "cancelled",
	): Promise<void> {
		if (!this.releaseOwner) this.acquireOwner();
		const run = this.runs.get(id);
		if (!run) throw new Error(this.msg(CatalogMessageId.subagentRunNotFound));
		if (!isActiveRun(run)) return;
		const previousStatus = run.status;
		const previousResult = run.result;
		run.status = status;
		run.result = reason;
		this.pending.delete(id);
		const worker = this.workers.get(id);
		if (worker) {
			try {
				await worker.stop();
				if (run.purpose === "fleet" && this.workers.has(id)) this.exited(id, false);
			} catch (error) {
				// Keep a failed stop visible and retryable if the child has not exited.
				if (this.workers.has(id)) {
					run.status = previousStatus;
					run.result = previousResult;
					this.persist(run);
					this.changed();
				}
				throw error;
			}
		} else {
			this.finalize(run);
		}
	}
	async stopAll(reason: string, delegatedOnly = false): Promise<void> {
		// Clear the entire queue before stopping any worker: completion pumps pending work.
		const included = (id: string) => !delegatedOnly || this.runs.get(id)?.purpose !== "side-conversation";
		const pending = [...this.pending.keys()].filter(included);
		for (const id of pending) this.pending.delete(id);
		const ids = [...pending, ...[...this.workers.keys()].filter(included)];
		const results = await Promise.allSettled(ids.map((id) => this.stop(id, reason)));
		if (results.some((result) => result.status === "rejected"))
			throw new Error(this.msg(CatalogMessageId.subagentStopIncomplete));
	}
	async dispose(): Promise<void> {
		if (this.disposed) {
			if (this.releaseError) throw this.releaseError;
			return;
		}
		this.disposed = true;
		clearTimeout(this.queueTimer);
		for (const id of this.pending.keys()) {
			const run = this.runs.get(id);
			if (!run) continue;
			run.status = "interrupted";
			run.result = "Parent session closed before this agent started.";
			if (run.purpose === "fleet") {
				this.finalize(run);
				continue;
			}
			if (!run.purpose) run.completion ??= { revision: randomUUID(), handled: false };
			try {
				this.persist(run);
			} catch {}
		}
		this.pending.clear();
		for (const id of this.workers.keys()) {
			const run = this.runs.get(id);
			if (!run) continue;
			run.status = "interrupted";
			run.result = "Parent session closed. Inspect changes before resuming.";
		}
		await Promise.allSettled([...this.workers.values()].map((worker) => worker.stop()));
		for (const id of this.workers.keys()) {
			if (this.runs.get(id)?.purpose === "fleet") this.exited(id, false);
		}
		for (const timer of this.timers.values()) clearTimeout(timer);
		this.releaseHeld(this.releaseOwner);
		this.releaseOwner = undefined;
		this.listeners.clear();
		if (this.releaseError) throw this.releaseError;
	}
	/** Keep finalization running, but report a failed close and refuse further work. */
	private releaseHeld(lock: ProcessLock | undefined): void {
		try {
			lock?.release();
		} catch (cause) {
			this.releaseError ??= new Error(
				this.msg(CatalogMessageId.subagentLockReleaseFailed, {
					detail: cause instanceof Error ? cause.message : String(cause),
				}),
				{ cause },
			);
			this.storageError = this.releaseError.message;
		}
	}
}
