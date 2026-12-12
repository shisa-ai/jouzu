import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import { type AgentSession, sessionEntryToContextMessages } from "@earendil-works/pi-coding-agent";
import { compactionHistoryEnd } from "./compaction-boundary.js";
import { PiHostHooks } from "./pi-host-hooks.js";
import { PiNavigationGuard } from "./pi-navigation-guard.js";
import { FlowLedgerError, type FlowOutcome, type FlowReceiptLedger } from "./receipt-ledger.js";
import { hasFlowHandoff } from "./request-retention.js";

interface Frame {
	kind: "operation" | "command" | "navigation" | "boundary";
	active: boolean;
	nested: number;
	command?: Frame;
	owner?: PiHostBoundary;
}
// A command's async context outlives a branch boundary, but never its native session.
const sessionFrames = new WeakMap<AgentSession, AsyncLocalStorage<Frame>>();
export type PiBoundaryResult<T> = { kind: "busy" } | { kind: "idle"; value: T };
export type PiSettlement = { kind: "inactive" | "waiting" | "cancelled" | "uncertain" | "settled"; attemptId?: string };

/** Serialize idle reconciliation with supported Pi execution and context-changing entry points. */
export class PiHostBoundary {
	private readonly hooks = new PiHostHooks();
	private readonly frames: AsyncLocalStorage<Frame>;
	private active = 0;
	private closed = false;
	private stopping = false;
	private disposalRequested = false;
	private disposalOwner?: Frame;
	private stoppingPromise?: Promise<void>;
	private drained?: () => void;
	private navigated = false;
	private navigationPreparing = false;
	private navigationReleased = false;
	private barrier?: Promise<void>;
	private readonly sessionId: string;
	private readonly idleListeners = new Set<(cause: "operation" | "maintenance") => void>();
	private idleNotification?: ReturnType<typeof setImmediate>;
	private operationDrained = false;
	constructor(
		private readonly session: AgentSession,
		private readonly invokeScope?: <T>(invoke: () => Promise<T>) => Promise<T>,
	) {
		this.sessionId = session.sessionId;
		this.frames = sessionFrames.get(session) ?? new AsyncLocalStorage<Frame>();
		sessionFrames.set(session, this.frames);
		const navigation = this.frames.getStore();
		const command = navigation?.kind === "navigation" && !navigation.active ? navigation.command : undefined;
		// The old boundary relinquishes its join, not the native callback's lifetime.
		if (command?.active && !command.owner) {
			command.owner = this;
			this.active++;
		}
		const agent = session.agent;
		const prompt = agent.prompt.bind(agent);
		this.hooks.set(agent, "prompt", (input: string | AgentMessage | AgentMessage[], images?: ImageContent[]) =>
			this.execution(() => (typeof input === "string" ? prompt(input, images) : prompt(input))),
		);
		const resume = agent.continue.bind(agent),
			resumeQueued = agent.continueQueued.bind(agent);
		this.hooks.set(agent, "continue", () => this.execution(resume));
		this.hooks.set(agent, "continueQueued", (...args) => this.execution(() => resumeQueued(...args)));
		const sessionPrompt = session.prompt.bind(session);
		this.hooks.set(session, "prompt", (text, options) => {
			// Match Pi's extension-command dispatch; literal slash text and unknown commands
			// still run ordinary prompt preflight and must not acquire an idle boundary.
			const name = text.slice(1).split(" ", 1)[0];
			const command =
				options?.expandPromptTemplates !== false && text.startsWith("/") && session.extensionRunner.getCommand(name);
			return this.operation(() => sessionPrompt(text, options), command ? "command" : "operation");
		});
		this.hooks.set(session, "continueQueued", this.wrap(session.continueQueued.bind(session)));
		this.hooks.set(session, "steer", this.wrap(session.steer.bind(session)));
		this.hooks.set(session, "followUp", this.wrap(session.followUp.bind(session)));
		this.hooks.set(session, "sendUserMessage", this.wrap(session.sendUserMessage.bind(session)));
		this.hooks.set(session, "sendCustomMessage", this.wrap(session.sendCustomMessage.bind(session)));
		this.hooks.set(session, "compact", this.wrap(session.compact.bind(session)));
		const navigate = session.navigateTree.bind(session);
		this.hooks.set(
			session,
			"navigateTree",
			this.wrap(async (...args: Parameters<AgentSession["navigateTree"]>) => {
				// Reserve before extension callbacks or summary preparation can change state.
				this.navigationFrame();
				this.navigationPreparing = true;
				const leaf = session.sessionManager.getLeafId();
				try {
					return await PiNavigationGuard.run(session, () => navigate(...args));
				} finally {
					this.navigationPreparing = false;
					if (session.sessionManager.getLeafId() !== leaf) this.navigated = true;
				}
			}, "navigation"),
		);
		for (const name of ["steer", "followUp"] as const) {
			const enqueue = agent[name].bind(agent);
			this.hooks.set(agent, name, (message) => {
				this.assertWritable();
				if (this.navigationPreparing)
					throw new FlowLedgerError("busy", "Native queue mutation must wait for branch navigation.");
				if (this.barrier) throw new FlowLedgerError("busy", "Native queue mutation must wait for idle reconciliation.");
				return enqueue(message);
			});
		}
		for (const name of ["editQueuedMessage", "cancelQueuedMessage"] as const) {
			const change = agent[name].bind(agent);
			this.hooks.set(agent, name, ((...args: Parameters<typeof change>) => {
				if (name === "editQueuedMessage") this.assertWritable();
				else this.assertActive();
				if (this.navigationPreparing)
					throw new FlowLedgerError("busy", "Native queue mutation must wait for branch navigation.");
				if (this.barrier && !(this.frames.getStore()?.active && this.frames.getStore()?.kind === "boundary"))
					throw new FlowLedgerError("busy", "Native queue mutation must wait for reconciliation.");
				return (change as (...args: Parameters<typeof change>) => ReturnType<typeof change>)(...args);
			}) as (typeof agent)[typeof name]);
		}
		this.hooks.set(session, "setModel", this.wrap(session.setModel.bind(session)));
		this.hooks.set(session, "cycleModel", this.wrap(session.cycleModel.bind(session)));
		const dispose = session.dispose.bind(session);
		this.hooks.set(session, "dispose", () => {
			const frame = this.frames.getStore();
			// Refuse self-joins before Pi memoizes disposal or invalidates extensions.
			if (frame?.active && (frame.kind !== "command" || frame.nested > 0 || this.barrier))
				return Promise.reject(new FlowLedgerError("busy", "Session shutdown cannot join its own active callback."));
			if (frame?.active && this.disposalRequested && frame !== this.disposalOwner)
				return Promise.reject(
					new FlowLedgerError("busy", "Session shutdown is already in progress from another caller."),
				);
			const previous = this.disposalRequested;
			const owner = this.disposalOwner;
			this.disposalRequested = true;
			this.disposalOwner ??= frame;
			try {
				return dispose();
			} catch (error) {
				this.disposalRequested = previous;
				this.disposalOwner = owner;
				throw error;
			}
		});
	}
	private execution<T>(run: () => Promise<T>): Promise<T> {
		return this.operation(() => (this.invokeScope ? this.invokeScope(run) : run()));
	}
	private wrap<A extends unknown[], R>(
		fn: (...args: A) => Promise<R>,
		kind: "operation" | "command" | "navigation" = "operation",
	): (...args: A) => Promise<R> {
		return (...args) => this.operation(() => fn(...args), kind);
	}
	private assertActive(): void {
		if (this.closed || this.session.sessionId !== this.sessionId)
			throw new FlowLedgerError("stale", "Host boundary is closed or its session was replaced.");
	}
	private assertWritable(): void {
		this.assertActive();
		if (this.stopping) throw new FlowLedgerError("stale", "Host boundary is stopping.");
	}
	private assertOperationAvailable(): void {
		this.assertWritable();
		if (this.navigationPreparing) throw new FlowLedgerError("busy", "Host operations must wait for branch navigation.");
	}
	/** Deferred notification; listeners must revalidate admission before starting work. */
	onIdle(listener: (cause: "operation" | "maintenance") => void): () => void {
		this.assertWritable();
		this.idleListeners.add(listener);
		return () => this.idleListeners.delete(listener);
	}
	private notifyDrained(operation = false): void {
		this.operationDrained ||= operation;
		if (this.active === 0 && !this.barrier) {
			if (this.closed) this.hooks.close();
			this.drained?.();
			if (!this.closed && !this.stopping && this.idleListeners.size && !this.idleNotification) {
				this.idleNotification = setImmediate(() => {
					this.idleNotification = undefined;
					if (
						this.closed ||
						this.stopping ||
						this.navigated ||
						this.session.sessionId !== this.sessionId ||
						this.barrier ||
						!this.idle(true)
					)
						return;
					// A barrier or renewed host work only defers this notification. Keep the drained
					// operation cause until a notification can actually deliver it, so the retry that
					// follows the deferred attempt still reports why the host drained.
					const cause = this.operationDrained ? "operation" : "maintenance";
					this.operationDrained = false;
					for (const listener of this.idleListeners) listener(cause);
				});
			}
		}
	}
	private navigationFrame(): Frame {
		this.assertWritable();
		const frame = this.frames.getStore();
		if (
			frame?.kind !== "navigation" ||
			!frame.active ||
			frame.nested !== 0 ||
			(frame.command && frame.command.nested !== 1) ||
			this.active !== (frame.command?.active ? 2 : 1) ||
			this.barrier ||
			!this.session.isIdle ||
			this.session.agent.state.isStreaming ||
			this.session.isRetrying ||
			this.session.isCompacting ||
			this.session.agent.hasQueuedMessages() ||
			this.session.pendingMessageCount
		)
			throw new FlowLedgerError("busy", "Tree navigation requires an idle session with no other active host work.");
		return frame;
	}
	/** Call only from ingress beforeBranchChange, after Pi has finished preparing navigation. */
	handoffNavigation(): void {
		const frame = this.navigationFrame();
		this.stopping = true;
		this.navigationReleased = true;
		// Transfer the continuing command when the destination boundary is installed.
		// Its original finally releases that destination, not this closed boundary.
		if (frame.command?.active) {
			frame.command.owner = undefined;
			this.active--;
		}
		frame.active = false;
		frame.owner = undefined;
		this.active--;
		this.notifyDrained();
	}
	/** Fence new host writes, abort native execution, and join preflight and idle transactions. */
	abortAndJoin(): Promise<void> {
		const frame = this.frames.getStore();
		// A command runs before native input admission and may replace its own session.
		// Relinquish only this control frame; independent operations still drain. Nested
		// sends and maintenance cannot close the callback that is awaiting them.
		const command =
			frame?.kind === "command" ? frame : frame?.kind === "navigation" && !frame.active ? frame.command : undefined;
		const ownHandoff = frame?.kind === "navigation" && !frame.active && command?.nested === 1;
		if (command?.active && command.owner === this && (command.nested === 0 || ownHandoff) && !this.barrier) {
			this.stopping = true;
			this.releaseFrame(command);
		}
		if (frame?.active)
			return Promise.reject(new FlowLedgerError("busy", "Host shutdown cannot join its own active callback."));
		this.stopping = true;
		this.stoppingPromise ??= (async () => {
			try {
				if (!this.navigationReleased) await this.session.abort();
			} finally {
				if (this.active || this.barrier)
					await new Promise<void>((resolve) => {
						this.drained = resolve;
					});
				this.drained = undefined;
			}
		})();
		return this.stoppingPromise;
	}
	private releaseFrame(frame: Frame): void {
		if (!frame.active) return;
		frame.active = false;
		const owner = frame.owner;
		frame.owner = undefined;
		if (owner) {
			owner.active--;
			owner.notifyDrained(true);
		}
	}
	private async operation<T>(
		run: () => Promise<T>,
		kind: "operation" | "command" | "navigation" = "operation",
	): Promise<T> {
		this.assertOperationAvailable();
		const parent = this.frames.getStore();
		if (parent?.kind === "boundary")
			throw new FlowLedgerError("busy", "Idle reconciliation cannot start a host operation.");
		if (parent?.active) {
			parent.nested++;
			const frame: Frame | undefined =
				kind === "navigation" && parent.kind === "command"
					? { kind, active: true, nested: 0, command: parent, owner: this }
					: undefined;
			this.active++;
			try {
				return await (frame ? this.frames.run(frame, run) : run());
			} finally {
				parent.nested--;
				if (frame) this.releaseFrame(frame);
				else this.active--;
				this.notifyDrained(true);
			}
		}
		while (this.barrier) await this.barrier;
		this.assertOperationAvailable();
		const frame: Frame = { kind, active: true, nested: 0, owner: this };
		this.active++;
		try {
			return await this.frames.run(frame, run);
		} finally {
			this.releaseFrame(frame);
			this.notifyDrained(true);
		}
	}
	private idle(allowQueued = false): boolean {
		return (
			this.active === 0 &&
			this.session.isIdle &&
			!this.session.agent.state.isStreaming &&
			!this.session.isRetrying &&
			!this.session.isCompacting &&
			(allowQueued || (!this.session.agent.hasQueuedMessages() && this.session.pendingMessageCount === 0))
		);
	}
	private commandIdle(allowQueued = false): boolean {
		return (
			this.active === 1 &&
			this.session.isIdle &&
			this.session.sessionId === this.sessionId &&
			!this.closed &&
			!this.stopping &&
			!this.session.agent.state.isStreaming &&
			!this.session.isRetrying &&
			!this.session.isCompacting &&
			(allowQueued || (!this.session.agent.hasQueuedMessages() && this.session.pendingMessageCount === 0))
		);
	}
	assertAttachedBranch(): void {
		this.assertActive();
		if (this.navigated) throw new FlowLedgerError("scope", "Branch navigation requires a new flow attachment.");
	}
	/** The callback may mutate durable state, but must not start host operations or wait for new input. */
	atIdle<T>(run: () => Promise<T>): Promise<PiBoundaryResult<T>> {
		return this.atRest(run, false);
	}
	/** Reconcile native queue records while host execution and queue mutation are fenced. */
	atQueueMaintenance<T>(run: () => Promise<T>): Promise<PiBoundaryResult<T>> {
		return this.atRest(run, true);
	}
	private async atRest<T>(run: () => Promise<T>, allowQueued: boolean): Promise<PiBoundaryResult<T>> {
		this.assertActive();
		const parentFrame = this.frames.getStore();
		const inIdleCommand = parentFrame?.kind === "command" && parentFrame.active && this.active === 1;
		if (this.barrier || !(inIdleCommand ? this.commandIdle(allowQueued) : this.idle(allowQueued)))
			return { kind: "busy" };
		let release!: () => void;
		this.barrier = new Promise<void>((resolve) => {
			release = resolve;
		});
		const frame: Frame = { kind: "boundary", active: true, nested: 0 };
		try {
			const value = await this.frames.run(frame, run);
			this.assertActive();
			return { kind: "idle", value };
		} finally {
			frame.active = false;
			this.barrier = undefined;
			release();
			this.notifyDrained();
		}
	}
	/** Reconcile one expected attempt only after native execution and post-run work are inactive. */
	reconcile(ledger: FlowReceiptLedger, attemptId: string, stopped = false): Promise<PiBoundaryResult<PiSettlement>> {
		return this.atIdle(async () => {
			if (this.navigated) throw new FlowLedgerError("scope", "Branch navigation requires a new settlement attachment.");
			if (ledger.scope.sessionId !== this.sessionId)
				throw new FlowLedgerError("scope", "Settlement belongs to another session.");
			const state = await ledger.snapshot();
			if (state.generation !== ledger.generation)
				throw new FlowLedgerError("stale", "Settlement attachment was replaced.");
			if (state.activeAttemptId !== attemptId) return { kind: "inactive" };
			const attempt = state.attempts.find((item) => item.id === attemptId);
			if (!attempt) throw new FlowLedgerError("identity", "Settlement attempt is missing.");
			if (attempt.phase === "selected" || attempt.phase === "queued") return { kind: "waiting", attemptId };
			const started = hasFlowHandoff(attempt);
			if (attempt.phase === "claimed" || (attempt.phase === "prepared" && !started)) {
				await ledger.cancel(attemptId, "Host became idle before transport handoff.", stopped);
				return { kind: "cancelled", attemptId };
			}
			let current = attempt;
			if (attempt.phase === "prepared") {
				// A later request can be prepared after an earlier request in the same attempt was
				// handed off. The trailing request has no external effect yet, so withhold it and
				// settle the started attempt as failed; cancelling the whole attempt would erase the
				// earlier provider handoff.
				const request = attempt.requests.at(-1);
				if (!request || request.handedOff)
					throw new FlowLedgerError("transition", "Prepared attempt has no unhanded trailing request.");
				await ledger.withholdRequest(attemptId, request.id, "Host became idle before transport handoff.");
				const repaired = await ledger.snapshot();
				current = repaired.attempts.find((item) => item.id === attemptId) ?? current;
			}
			if (current.phase === "handed-off") {
				await ledger.uncertain(attemptId, "Host is inactive but the provider outcome is unknown.");
				return { kind: "uncertain", attemptId };
			}
			if (current.phase !== "running")
				throw new FlowLedgerError("transition", "Attempt cannot settle at this boundary.");
			if (current.reason) {
				await ledger.settle(attemptId, "failure");
				return { kind: "settled", attemptId };
			}
			let last = this.session.messages
				.slice()
				.reverse()
				.find((message) => message.role === "assistant");
			if (!last) {
				// Compaction can remove the final assistant response before idle settlement.
				// Recover it only from history covered by the active, unchanged summary.
				const manager = this.session.sessionManager;
				const branch = manager.getBranch();
				const compaction = branch
					.slice()
					.reverse()
					.find((entry) => entry.type === "compaction");
				const cutoff = compaction ? compactionHistoryEnd(branch, compaction) : -1;
				if (compaction && cutoff >= 0 && manager.buildContextEntries().some((entry) => entry.id === compaction.id)) {
					const summary = sessionEntryToContextMessages(compaction).find(
						(message) => message.role === "compactionSummary",
					);
					const entry = branch
						.slice()
						.reverse()
						.find((item) => item.type === "message" && item.message.role === "assistant");
					if (
						summary &&
						this.session.messages.some((message) => isDeepStrictEqual(message, summary)) &&
						entry?.type === "message" &&
						entry.message.role === "assistant" &&
						branch.indexOf(entry) < cutoff
					)
						last = entry.message;
				}
			}
			if (!last || !["stop", "length", "toolUse", "error", "aborted"].includes(last.stopReason))
				throw new FlowLedgerError("transition", "Host has no terminal assistant outcome.");
			const outcome: FlowOutcome =
				last.stopReason === "aborted"
					? "aborted"
					: last.stopReason === "error" || current.reason
						? "failure"
						: "success";
			await ledger.settle(attemptId, outcome);
			return { kind: "settled", attemptId };
		});
	}
	close(): void {
		this.idleListeners.clear();
		if (this.idleNotification) clearImmediate(this.idleNotification);
		this.idleNotification = undefined;
		this.closed = true;
		this.notifyDrained();
	}
}
