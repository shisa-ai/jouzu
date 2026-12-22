import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentSession, CreateAgentSessionOptions } from "@earendil-works/pi-coding-agent";
import { CatalogMessageId, catalogText, defaultCatalog } from "../cli-messages.js";
import { clearSideContext } from "../side-context.js";
import type { CatalogBundle } from "../locale-catalog.js";
import { retiredMemberHash } from "./attempt-retention.js";
import { type FlowProducer, retainedByReceipt } from "./controller.js";
import { flowInputHoldReason, flowRecoveryHoldReason } from "./flow-hold-reasons.js";
import {
	admissionPause,
	INTERRUPTED_PAUSE,
	isAdmissionPause,
	providerPause,
	storagePause,
} from "./flow-pause.js";
import type { FlowInputItem } from "./model-input.js";
import {
	awaitingNativeInput,
	decideNativeAdmission,
	isNativeUserInput,
	isNativeUserQueueSubmission,
	isUserInstruction,
	replayableContinuation,
	undispatchedRecord,
} from "./native-admission.js";
import { PiHostHooks } from "./pi-host-hooks.js";
import {
	type PiFlowBranchResources,
	type PiFlowClearExpectation,
	type PiFlowSessionOptions,
	PiFlowSessionService,
} from "./pi-session-service.js";
import { settlePrintWork } from "./print-settle.js";
import { FlowLedgerError, type FlowLedgerState } from "./receipt-ledger.js";
import { storageFailureDetail } from "./storage-failure.js";
import type { FlowNativeInput } from "./submission-store.js";
import { activeAdmissionHolds } from "./submission-view.js";
import { UserInputAdapters, userInputError } from "./user-input-adapters.js";
import { captureUserWorkParticipants, retainUserWork } from "./user-work.js";
import type { FlowWorkStatus } from "./wait-authority.js";
import { type FlowWaitClock, systemWaitClock } from "./wait-deadlines.js";
import { createFlowWaitDecisionProducer } from "./wait-decisions.js";
import { FlowWaitHealthMonitor } from "./wait-health-monitor.js";
import type { FlowWaitHandle } from "./wait-state.js";
import { observedWaitToolReceipt } from "./wait-tool-response.js";

type Ingress = NonNullable<CreateAgentSessionOptions["flowIngress"]>;
type Submission = Parameters<Ingress["submit"]>[0];
/** Host-boundary automatic release; `false` is the explicit disabled spelling. */
interface AutomaticRelease {
	onError(error: unknown): void;
	clock?: FlowWaitClock;
	retireHistory?: boolean;
}
export interface PiFlowIngressOptions extends Omit<PiFlowSessionOptions, "admitNativeQueue" | "decorateNativeContext"> {
	agentDir?: string;
	/**
	 * Opt in to host-boundary release; failures require visible host reporting. `false` disables automatic
	 * release explicitly, the same as omitting it: no release is scheduled and no error callback exists.
	 */
	autoRelease?: AutomaticRelease | false;
	/** Called when an interrupted turn newly pauses automated work, so the user can be told once. */
	onAutomatedPause?(): void;
	/**
	 * Called when a submission the user asked for is refused admission. A hold the user cannot see is
	 * a stall: the message produced no turn, and nothing in the session says why.
	 */
	onHeldUserInput?(input: { id: string; reason: string }): void;
	/** Semantic admission override; omission uses conservative unadapted-send admission. */
	admit?(
		submission: Submission,
		branch: PiFlowBranchResources,
		phase: "submission" | "queue",
		input?: FlowNativeInput,
	): Promise<boolean>;
}
interface Pending {
	branch: PiFlowBranchResources;
	submission: Submission;
	revision: number;
	dispatch: () => Promise<void>;
	running?: Promise<boolean>;
}

/** Own Pi's ingress lifecycle and retained one-use callbacks. Persistence never reconstructs a send. */
export class PiSessionFlowIngress implements Ingress {
	readonly version = 1 as const;
	private service?: PiFlowSessionService;
	private session?: AgentSession;
	private readonly retiredRuntimes = new WeakSet<NonNullable<AgentSession["extensionRunner"]>>();
	private automatedPauseReason?: string;
	/**
	 * Counts pause requests and releases, not just the current reason: a repeated pause with the same
	 * text is still a newer instruction than a decision made before it, and an asynchronous decision
	 * may only end the pause it saw. Kept apart from the reason so no caller has to compare text.
	 */
	private pauseRevision = 0;
	private opening?: Promise<void>;
	private closing?: Promise<void>;
	private disposed = false;
	private fenced = false;
	private replacementRequested = false;
	/** Owned host hooks, restored in reverse order when this ingress closes. */
	private readonly hooks = new PiHostHooks();
	/** Flow control is off: submissions pass through, nothing is queued, and nothing is scheduled. */
	private suspended = false;
	private readonly pending = new Map<string, Pending>();
	private readonly waitContexts = new Map<
		string,
		{ branch: PiFlowBranchResources; args: unknown[]; used: boolean; completed: boolean }
	>();
	private readonly frames = new AsyncLocalStorage<{ active: boolean; id?: string }>();
	/** Host admission decisions run here: a reset must not join the admission operation that invoked it. */
	private readonly admitting = new AsyncLocalStorage<boolean>();
	/** Created before branch adapters so producer wakes inherit no native invocation authority. */
	private readonly scheduling = new AsyncResource("jouzu-flow-scheduling", { requireManualDestroy: true });
	private readonly active = new Set<Promise<unknown>>();
	private producerWake?: Promise<void>;
	private producerWakeRequested = false;
	private activeUserInput = 0;
	private retainedUserInput = new Set<string>();
	/** Continuations a prior attachment left undispatched, captured when this one opened. */
	private replayIds?: Set<string>;
	private unsubscribeIdle?: () => void;
	private unsubscribeWaits?: () => void;
	private stopHealth?: () => Promise<void>;
	private scheduledRelease?: ReturnType<typeof setImmediate>;
	private releaseRequested = false;
	private semanticReleaseRequested = false;
	private automaticReleaseRunning = false;
	private releasing?: Promise<{ released: string[]; held: string[] }>;
	/** Settles once Pi has taken, or the release has ended, the latest external input released so far. */
	private externalOrder: Promise<void> = Promise.resolve();
	private readonly external: UserInputAdapters;
	private readonly catalog: CatalogBundle;
	/** Normalized automatic release, so a disabled `false` never reaches an optional callback call. */
	private readonly automatic?: AutomaticRelease;
	constructor(private readonly options: PiFlowIngressOptions) {
		this.automatic = options.autoRelease || undefined;
		this.external = new UserInputAdapters({
			agentDir: options.agentDir,
			branch: () => this.branch(),
			enabled: () => this.enabled() && !this.fenced,
			liveQueue: () => this.liveQueue() ?? new Map(),
			catalog: () => this.catalog,
			pending: (id) => this.pending.has(id),
			onError: (error) => this.automatic?.onError(error),
			retain: (submission, digest, epoch, dispatch) =>
				this.track(async () => {
					const branch = this.branch();
					if (this.suspended || this.fenced)
						throw userInputError("flow-suspended", "External input admission is paused.");
					const saved = await branch.attachment.submissions.retainExternal(submission, digest, epoch).catch((error) => {
						// The target epoch rotated between validation and this transaction, so the record the caller
						// prepared belongs to a journal lifetime that no longer exists.
						if (error instanceof FlowLedgerError && error.code === "stale")
							throw userInputError("stale-target", "External input target changed before retention.");
						throw error;
					});
					if (this.suspended || this.fenced || this.branch() !== branch) {
						await branch.attachment.submissions.cancelExternal(saved.id, "flow-suspended");
						throw userInputError("stale-target", "External input admission changed.");
					}
					this.retainedUserInput.add(saved.id);
					this.pending.set(saved.id, { branch, submission, revision: saved.revision, dispatch });
					// Retention is a journal transaction and can wait. Authority is asked again after that wait,
					// so a grant withdrawn or a grants file broken while the record was being retained is decided
					// before any pause is released. A repairable fault keeps the callback for a later retry; a
					// revocation cancels it with the same evidence admission would record.
					const pauseRevision = this.pauseRevision;
					if ((await this.externalAuthority(submission, branch, "submission")) !== "allowed") return;
					// The authority read can outlive a newer user or lifecycle decision. A suspension, fence, or
					// branch change cancels this input with the same evidence the post-retention check records;
					// a newer pause (even the same text) is a newer instruction than this input.
					if (this.suspended || this.fenced || this.branch() !== branch) {
						if (await branch.attachment.submissions.cancelExternal(saved.id, "flow-suspended")) {
							this.pending.delete(saved.id);
							this.retainedUserInput.delete(saved.id);
						}
						throw userInputError("stale-target", "External input admission changed.");
					}
					if (this.pauseRevision === pauseRevision) this.resumeAutomated();
					// Admission uses the authority decision just read, so a second read cannot contradict the
					// pause decision made above.
					await this.admit(submission, branch, "submission", undefined, true);
					// release owns model execution; admission returns without joining the provider.
					if (!this.suspended && this.pending.has(saved.id))
						void this.release(saved.id, saved.revision).catch((error) => this.automatic?.onError(error));
				}),
		});
		this.options = {
			...options,
			userWorkParticipants: captureUserWorkParticipants(options.userWorkParticipants),
		};
		this.catalog = options.catalog ?? defaultCatalog();
	}

	attach(session: AgentSession): Promise<void> {
		if (this.disposed || this.opening || this.service)
			return Promise.reject(new FlowLedgerError("stale", "Flow ingress is already attached or closed."));
		this.session = session;
		// An in-place reload replaces the extension runtime that registered external adapters, and the host
		// fences every callback that runtime prepared. End those callbacks before Pi invalidates the runtime
		// so the record keeps no dispatch intent and an authorized retry can reattach it.
		const reload = session.reload.bind(session);
		this.hooks.set(session, "reload", async (options?: Parameters<AgentSession["reload"]>[0]) => {
			// Admission cannot drain itself. Refuse before the cleanup catch so native reload cannot
			// invalidate the runtime while that runtime is still deciding this submission.
			if (this.admitting.getStore())
				throw new FlowLedgerError("busy", "Flow reload cannot run from its own admission decision.");
			try {
				await this.endExtensionRuntime();
			} catch (error) {
				// Reload still has to run: the alternative is a session whose extensions cannot be replaced.
				this.automatic?.onError(error);
			}
			return reload(options);
		});
		const bindExtensions = session.bindExtensions.bind(session);
		this.hooks.set(session, "bindExtensions", (bindings) => {
			const actions = bindings.commandContextActions;
			if (!actions) return bindExtensions(bindings);
			// Reserve replacement before Pi emits session_shutdown. The host boundary's
			// disposal guard runs too late to protect handlers from competing teardown.
			// Keep this session-scoped: branch navigation replaces the host boundary.
			return bindExtensions({
				...bindings,
				commandContextActions: {
					...actions,
					newSession: this.wrapReplacement(actions.newSession),
					fork: this.wrapReplacement(actions.fork),
					switchSession: this.wrapReplacement(actions.switchSession),
					reload: this.wrapReplacement(actions.reload),
				},
			});
		});
		this.opening = (async () => {
			const service = await PiFlowSessionService.open(session, {
				...this.options,
				// Request-level holds follow the same switch as interception and scheduling.
				flowEnabled: () => this.enabled(),
				policy: () => {
					const policy = this.options.policy();
					return {
						...policy,
						userPending: policy.userPending || this.activeUserInput > 0 || this.retainedUserInput.size > 0,
						automatedPaused: policy.automatedPaused || this.automatedPauseReason !== undefined,
					};
				},
				turn: {
					failed: (error) => {
						if (
							error instanceof FlowLedgerError &&
							["capacity", "identity", "schema", "stale", "transition"].includes(error.code)
						) {
							if (this.pauseAutomated(admissionPause(error.code))) this.options.onAutomatedPause?.();
							return;
						}
						this.noteStorageFailure(error);
					},
					// An interrupt is not observable directly, so an aborted turn stands for it.
					aborted: () => {
						if (this.pauseAutomated(INTERRUPTED_PAUSE)) this.options.onAutomatedPause?.();
					},
					// Host recovery has ended. Hold further automatic turns until the user intervenes.
					providerFailed: (detail) => {
						const storage = storageFailureDetail(detail);
						if (this.pauseAutomated(storage !== undefined ? storagePause(storage) : providerPause(detail)))
							this.options.onAutomatedPause?.();
					},
				},
				decorateNativeContext: async (messages, sources, signal) => {
					const branch = this.branch();
					const receipts = await branch.attachment.waits.toolReceipts();
					const observedTools = [
						...new Set([
							...messages.filter((message) => observedWaitToolReceipt(message, receipts)),
							...branch.controller.observationProjections(messages),
						]),
					].slice(-64);
					const unchanged = () => (observedTools.length ? { messages, projections: observedTools } : messages);
					// Queue receipts identify consumed user input; text and delivery lanes do not.
					if (messages.at(-1)?.role !== "user" || !sources.some((source) => source.queue)) return unchanged();
					const records = await branch.attachment.submissions.forOperations([
						...new Set(sources.filter((source) => source.queue).map((source) => source.operationId)),
					]);
					const user = sources.some((source) => {
						if (!source.queue || source.index !== messages.length - 1) return false;
						const record = records.find((record) => record.dispatch?.operationId === source.operationId);
						return (
							record &&
							isNativeUserInput(record.submission) &&
							record.dispatch?.inputs?.some(
								(input) => input.queue?.id === source.queue?.id && input.queue?.revision === source.queue?.revision,
							)
						);
					});
					if (!user) return unchanged();
					const content = await this.userWaitContext(branch, true, true);
					if (content === undefined) return unchanged();
					signal?.throwIfAborted();
					if (this.branch() !== branch) throw new FlowLedgerError("stale", "Queued user context branch changed.");
					const projection = {
						role: "custom" as const,
						customType: "jouzu-wait-context",
						content,
						display: false,
						timestamp: 0,
					};
					const composed = JSON.parse(content) as { waitDecisions: unknown[]; liveWaits?: { token?: unknown }[] };
					return {
						messages: [...messages, projection],
						projections: [...observedTools, ...(composed.waitDecisions.length ? [projection] : [])],
						// Report the live tokens this context carries, so retention reads the relationship
						// instead of searching the projection for one.
						waitTokens: (composed.liveWaits ?? [])
							.map((wait) => wait?.token)
							.filter((token): token is string => typeof token === "string" && token.length > 0),
					};
				},
				admitNativeQueue: (record, input) =>
					this.track(async () => {
						const branch = this.branch();
						const allowed = await this.admit(
							structuredClone(record.submission),
							branch,
							"queue",
							structuredClone(input),
						);
						if (this.branch() !== branch)
							throw new FlowLedgerError("stale", "Queued input branch changed during admission.");
						return allowed && !branch.attachment.nativeRequests.recoveryBlocked;
					}, record.id),
			});
			this.service = service;
			await this.refreshUserInput();
			await this.startScheduling();
			await this.scheduleReplay();
		})();
		return this.opening;
	}
	registerUserInputAdapter: NonNullable<Ingress["registerUserInputAdapter"]> = (host, options) => {
		const runner = this.session?.extensionRunner;
		if (runner && this.retiredRuntimes.has(runner))
			return Promise.reject(userInputError("stale-target", "External input runtime is retiring."));
		return this.external.register(host, options);
	};

	/**
	 * Revalidate live authority for one prepared external dispatch, immediately before native input.
	 *
	 * The grant decision is asked again rather than inherited from admission, and the expected target
	 * epoch must still be the journal's: a destructive reset rotates it without replacing the attachment,
	 * so an old binding would otherwise dispatch into the new journal lifetime.
	 */
	async authorizeExternal(submission: Submission, epoch: string): Promise<void> {
		await this.external.authorizeSubmission(submission, epoch);
	}

	/**
	 * The extension runtime that registered external adapters is ending, as an in-place reload replaces it.
	 *
	 * A prepared callback is fenced by the runtime that created it, so it cannot dispatch once the host
	 * invalidates that runtime. Recording dispatch intent first would leave the message permanently
	 * non-retryable although it never reached native input. Ending the callback now keeps the record with no
	 * dispatch intent, so it stays inspectable and an authorized retry from the new runtime can reattach it.
	 *
	 * A registered command can await reload without owning a native input dispatch. The replacement
	 * runtime registers the same adapter identity from its own
	 * `session_start`, and a registration that survived would fail as already registered. The drain covers
	 * external admission rather than the current command dispatch. An admission decision itself must
	 * still refuse retirement, since waiting for that drain would join its own operation.
	 */
	endExtensionRuntime(): Promise<void> {
		if (this.admitting.getStore())
			return Promise.reject(new FlowLedgerError("busy", "Flow runtime cannot end from its own admission decision."));
		if (this.disposed || this.fenced || !this.service) return Promise.resolve();
		const branch = this.branch();
		return this.track(async () => {
			// Native shutdown still runs on the old runner after registry retirement. It cannot
			// reserve a registration for the replacement runner's session_start.
			const runner = this.session?.extensionRunner;
			if (runner) this.retiredRuntimes.add(runner);
			await this.external.drain();
			this.external.endRuntime();
			let ended = 0;
			for (const [id, pending] of [...this.pending]) {
				if (!pending.submission.externalUser || pending.branch !== branch) continue;
				try {
					await branch.attachment.submissions.endCallback(id, pending.revision);
				} catch (error) {
					// A record that changed under a concurrent release keeps that release's own evidence.
					if (!(error instanceof FlowLedgerError) || error.code !== "stale") throw error;
					continue;
				}
				this.pending.delete(id);
				this.retainedUserInput.delete(id);
				ended++;
			}
			if (ended) await this.refreshUserInput();
		});
	}

	private wrapReplacement<A extends unknown[], R>(run: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
		return async (...args) => {
			this.branch();
			if (this.replacementRequested)
				throw new FlowLedgerError("busy", "Session shutdown is already in progress from another caller.");
			this.replacementRequested = true;
			try {
				return await run(...args);
			} finally {
				// Cancellation and failures before teardown must leave the current session usable.
				this.replacementRequested = false;
			}
		};
	}
	/** Register with this branch's controller; notifications return through the ingress owner. */
	registerProducer(producer: FlowProducer) {
		const branch = this.branch();
		return branch.controller.register(producer, () => {
			if (this.branch() !== branch)
				return Promise.reject(new FlowLedgerError("stale", "Producer belongs to another flow branch."));
			return this.wakeProducers();
		});
	}
	/** Flow control is on: this session still intercepts, queues, and schedules. */
	enabled(): boolean {
		return !this.disposed && !this.suspended;
	}

	/**
	 * Turn flow control off for this session. Retained sends are dispatched natively, scheduling stops,
	 * live waits end, and the producers' own delivery paths take over. The branch attachment stays open:
	 * nothing is torn down, so `resume` needs no re-attach and no producer re-handshake.
	 */
	async suspend(): Promise<{ flushed: number; waits: number }> {
		if (this.admitting.getStore())
			throw new FlowLedgerError("busy", "Flow suspension cannot run from its own admission decision.");
		if (this.disposed) throw new FlowLedgerError("stale", "Flow ingress is closed.");
		if (this.suspended) return { flushed: 0, waits: 0 };
		this.suspended = true;
		if (this.session) clearSideContext(this.session);
		this.stopReleaseNotifications();
		await this.external.drain();
		for (const [id, pending] of this.pending) {
			if (!pending.submission.externalUser) continue;
			if (await pending.branch.attachment.submissions.cancelExternal(id, "flow-suspended")) {
				this.pending.delete(id);
				this.retainedUserInput.delete(id);
			}
		}
		const flushed = await this.flushRetained();
		const waits = await this.cancelParkedWaits();
		// Off is a reset of the session spigot, so a pause that was holding it is spent rather than kept.
		this.resumeAutomated();
		try {
			await this.options.detachProducers?.();
		} catch (error) {
			this.automatic?.onError(error);
		}
		return { flushed, waits };
	}

	/** Turn flow control back on for this session, deriving what runs from the retained journal. */
	async resume(): Promise<void> {
		if (this.disposed) throw new FlowLedgerError("stale", "Flow ingress is closed.");
		if (!this.suspended) return;
		this.suspended = false;
		await this.refreshUserInput();
		await this.options.reattachProducers?.();
		await this.startScheduling(true);
		this.requestRelease();
	}

	/** End live waits, which have no native equivalent: flow control owns them and is no longer running. */
	private async cancelParkedWaits(): Promise<number> {
		if (!this.service) return 0;
		const waiting = (await this.service.parkedWaits()).filter((wait) => wait.state === "waiting");
		for (const wait of waiting) {
			try {
				await this.cancelWait(wait.token, "Flow control was turned off.");
			} catch (error) {
				this.automatic?.onError(error);
			}
		}
		return waiting.length;
	}

	/**
	 * Hand retained sends back to Pi. Nothing is admitted, composed, or journalled: the callback is the
	 * host's own dispatch, which is exactly what would have run had flow control never intercepted it.
	 * A release already under way owns its entry, so this waits for it rather than dispatching twice.
	 */
	private async flushRetained(): Promise<number> {
		let flushed = 0;
		for (const [id, pending] of [...this.pending.entries()]) {
			if (pending.submission.externalUser) continue;
			if (pending.running) {
				try {
					await pending.running;
				} catch (error) {
					this.automatic?.onError(error);
				}
			}
			if (this.pending.get(id) !== pending) continue;
			this.pending.delete(id);
			try {
				await pending.dispatch();
				flushed++;
			} catch (error) {
				this.automatic?.onError(error);
			}
		}
		this.retainedUserInput.clear();
		return flushed;
	}
	/** Called by the single-shot host before output and disposal, never by disposal itself. */
	async settlePrint(signal: AbortSignal): Promise<void> {
		if (this.session) await settlePrintWork(this.session, this, signal);
	}

	/** Join submitted callbacks and their native dispatch before a headless owner closes. */
	async joinPendingOperations(): Promise<void> {
		if (this.frames.getStore()?.active)
			throw new FlowLedgerError("busy", "Flow ingress cannot join its own operation.");
		while (this.active.size) await Promise.all([...this.active]);
		await this.releaseReady();
		while (this.active.size) await Promise.all([...this.active]);
	}

	/**
	 * Issue again a continuation a prior lifetime retained and never dispatched.
	 *
	 * A retained send is a live native call, which storage cannot replay, so the message is issued again
	 * and the ordinary admission path decides when it runs. The superseded record is retired once the
	 * replacement exists: a continuation the session already accepted is otherwise issued at every later
	 * open, and one nothing re-issues is the stall this exists to prevent.
	 *
	 * Each record is issued on its own: a record that cannot be issued or retired is reported and tried
	 * again at the next open, rather than stopping the records behind it.
	 */
	private async replayContinuations(): Promise<void> {
		const ids = this.replayIds;
		this.replayIds = undefined;
		if (!ids?.size) return;
		const branch = this.branch();
		const session = this.session;
		if (!session) return;
		for (const record of await branch.attachment.submissions.snapshot(false)) {
			if (this.branch() !== branch) throw new FlowLedgerError("stale", "Flow replay branch changed.");
			// Re-read every condition: a record captured at the open may have been cancelled or dispatched since.
			if (!ids.has(record.id) || record.status !== "retained" || record.unavailable) continue;
			if (!undispatchedRecord(record) || !replayableContinuation(record.submission)) continue;
			// The remaining continuations must not stall because one record could not be issued or retired:
			// a record left unretired is issued again at the next open, which is a duplicate rather than the
			// silent stall that leaving every later record unissued would be.
			try {
				const submission = record.submission;
				switch (submission.api) {
					case "sendCustomMessage":
						await session.sendCustomMessage(
							submission.args[0] as Parameters<AgentSession["sendCustomMessage"]>[0],
							submission.args[1] as Parameters<AgentSession["sendCustomMessage"]>[1],
						);
						break;
					case "sendUserMessage":
						await session.sendUserMessage(
							submission.args[0] as Parameters<AgentSession["sendUserMessage"]>[0],
							submission.args[1] as Parameters<AgentSession["sendUserMessage"]>[1],
						);
						break;
					case "prompt":
						await session.prompt(
							submission.args[0] as string,
							submission.args[1] as Parameters<AgentSession["prompt"]>[1],
						);
						break;
					case "followUp":
						await session.followUp(
							submission.args[0] as string,
							submission.args[1] as Parameters<AgentSession["followUp"]>[1],
							submission.args[2] as Parameters<AgentSession["followUp"]>[2],
						);
						break;
					default:
						continue;
				}
				await branch.attachment.submissions.cancelPending(record.id, record.revision);
			} catch (error) {
				this.automatic?.onError(error);
			}
		}
	}

	/**
	 * Capture the continuations this attachment inherited, so a send accepted here is never reissued as
	 * its own duplicate. A record from this lifetime has a live callback and the ordinary release path.
	 */
	private async scheduleReplay(): Promise<void> {
		const inherited = (await this.branch().attachment.submissions.snapshot(false)).filter(
			(record) =>
				record.status === "retained" &&
				!record.unavailable &&
				undispatchedRecord(record) &&
				replayableContinuation(record.submission),
		);
		this.replayIds = inherited.length ? new Set(inherited.map((record) => record.id)) : undefined;
		if (!this.replayIds) return;
		if (this.automatic) {
			this.queueRelease(true);
			return;
		}
		// A host without automatic release still gets its retained continuations back at the same boundary.
		setImmediate(() => {
			if (!this.replayIds?.size || this.disposed || this.fenced || this.suspended) return;
			this.track(() => this.replayContinuations()).catch((error: unknown) => this.automatic?.onError(error));
		});
	}

	/** Join producer changes, releasing retained user callbacks before semantic selection. */
	wakeProducers(): Promise<void> {
		const branch = this.branch();
		if (this.suspended) return Promise.resolve();
		if (this.frames.getStore()?.active)
			return Promise.reject(new FlowLedgerError("busy", "Producer scheduling cannot join its own ingress operation."));
		this.producerWakeRequested = true;
		if (this.producerWake) return this.producerWake;
		const run = this.scheduling.runInAsyncScope(() =>
			this.track(async () => {
				do {
					this.producerWakeRequested = false;
					if (this.branch() !== branch) throw new FlowLedgerError("stale", "Producer scheduling branch changed.");
					const users = [...this.pending.entries()].filter(
						([, pending]) => pending.branch === branch && isUserInstruction(pending.submission),
					);
					for (const [id, pending] of users) {
						if (this.pending.get(id) !== pending) continue;
						if (!(await this.release(id, pending.revision))) break;
					}
					if (this.branch() !== branch) throw new FlowLedgerError("stale", "Producer scheduling branch changed.");
					await this.refreshUserInput();
					await branch.controller.wake();
				} while (this.producerWakeRequested);
			}),
		);
		this.producerWake = run;
		void run
			.finally(() => {
				if (this.producerWake === run) this.producerWake = undefined;
			})
			.catch(() => {});
		return run;
	}

	/**
	 * Queue identities the host still holds. An unclaimed retained entry missing from this set was
	 * discarded by the host rather than delivered, which is the only local evidence that it will
	 * never arrive. Reading it costs nothing and is safe under the serialized boundary: during a
	 * claim pass an entry is briefly absent, but the host is starting a run then, so the idle gate
	 * below still holds automated input.
	 */
	private liveQueueIds(): ReadonlySet<string> | undefined {
		try {
			const queued = this.session?.agent?.inspectQueuedMessages?.();
			return Array.isArray(queued) ? new Set(queued.map((item) => item.id)) : undefined;
		} catch {
			// No view of the queue means no evidence of discard, so fall back to the conservative read.
			return undefined;
		}
	}

	/**
	 * Why the session's automated work is held as a whole, or undefined when it is not.
	 *
	 * Interrupting a turn means stop, so nothing automated starts behind the interrupt until the
	 * user's next turn is under way. This is session state rather than each work's own lifecycle:
	 * it clears itself, where a paused campaign waits for the user to resume it by name.
	 */
	automatedPause(): string | undefined {
		return this.automatedPauseReason;
	}
	/** Returns whether this changed anything, so a caller can report it only when it did. */
	pauseAutomated(reason: string): boolean {
		this.pauseRevision++;
		if (this.automatedPauseReason !== undefined) return false;
		this.automatedPauseReason = reason;
		return true;
	}
	resumeAutomated(): boolean {
		if (this.automatedPauseReason === undefined) return false;
		this.automatedPauseReason = undefined;
		this.pauseRevision++;
		// Releasing is the caller's business; producers are woken by the ordinary boundary.
		return true;
	}

	private async refreshUserInput(): Promise<void> {
		const records = await this.branch().attachment.submissions.snapshot(false);
		const liveQueue = this.liveQueueIds();
		this.retainedUserInput = new Set(
			records
				.filter((record) => isUserInstruction(record.submission) && awaitingNativeInput(record, liveQueue))
				.map((record) => record.id),
		);
	}

	/**
	 * Subscribe the boundary callbacks that drive releases. `resume` re-runs this after `suspend`
	 * unsubscribed them; deadline scheduling and the recovered-decision wake are one-time work that
	 * belongs to the first call, since neither was stopped.
	 */
	private async startScheduling(resumed = false): Promise<void> {
		const automatic = this.automatic;
		if (!automatic) return;
		const branch = this.branch();
		let ready = false;
		this.unsubscribeIdle = branch.host.onIdle((cause) => this.queueRelease(cause === "operation"));
		const changed = () => {
			if (ready) this.queueRelease(true);
		};
		const unsubscribeWaits = branch.attachment.waits.onChanged(changed, automatic.onError);
		const unsubscribeProducers = branch.attachment.waitProducers.onChanged(changed, automatic.onError);
		this.unsubscribeWaits = () => {
			unsubscribeWaits();
			unsubscribeProducers();
		};
		if (!resumed) await branch.attachment.waits.startDeadlines(automatic.onError, automatic.clock);
		// The monitor lives here rather than in the store because it needs the producer registry to
		// resolve a requested policy, and the store must not depend on its own producers.
		const health = new FlowWaitHealthMonitor({
			store: branch.attachment.waits,
			policy: (handle: FlowWaitHandle, workId: string) =>
				branch.attachment.waitProducers.healthPolicy(
					handle.producer,
					{ workId, handle: handle.handle, execution: handle.execution },
					handle.health as string,
				),
			probe: (handle: FlowWaitHandle, signal: AbortSignal) =>
				branch.attachment.waitProducers.probeExecution(handle.producer, handle.execution, signal),
			clock: automatic.clock ?? systemWaitClock,
			onError: automatic.onError,
		});
		this.stopHealth = () => health.stop();
		const unsubscribeHealth = branch.attachment.waits.onChanged(health.changed, automatic.onError);
		const stopWaits = this.unsubscribeWaits;
		this.unsubscribeWaits = () => {
			unsubscribeHealth();
			stopWaits?.();
		};
		await health.refresh();
		ready = true;
		// Recovered terminal decisions may predate subscription and need no new producer callback.
		this.queueRelease(true);
	}

	/** Policy changes and drained host operations use one deferred scheduling entry point. */
	requestRelease(): void {
		this.queueRelease(true);
	}
	private queueRelease(semantic: boolean): void {
		const automatic = this.automatic;
		if (!automatic || this.disposed || this.fenced || this.suspended) return;
		this.releaseRequested = true;
		this.semanticReleaseRequested ||= semantic;
		if (this.scheduledRelease || this.automaticReleaseRunning) return;
		this.scheduledRelease = this.scheduling.runInAsyncScope(() =>
			setImmediate(() => {
				this.scheduledRelease = undefined;
				if (this.disposed || this.fenced) return;
				this.releaseRequested = false;
				const wakeSemantic = this.semanticReleaseRequested;
				this.semanticReleaseRequested = false;
				this.automaticReleaseRunning = true;
				const joinedExisting = !!this.releasing;
				// Drain the scheduler on close without making it an admission frame: its wake/release
				// calls create their own frames and reject recursive admission.
				void this.trackLifetime(
					Promise.resolve().then(async () => {
						// Drain an already admitted native pass before considering another dispatch.
						await this.releasing;
						if (wakeSemantic && automatic?.retireHistory && !this.disposed && !this.fenced) {
							try {
								await this.service?.retireFlowHistory();
							} catch (error) {
								// A failed history join prevents retirement, not an independent wake. Delivery still
								// checks its own evidence and recovery gates. Storage errors remain fatal to this pass.
								if (error instanceof FlowLedgerError && (error.code === "capacity" || error.code === "identity"))
									automatic?.onError(error);
								else if (!(error instanceof FlowLedgerError) || !["busy", "stale"].includes(error.code)) throw error;
							}
						}
						if (wakeSemantic && !this.disposed && !this.fenced && this.branch().controller.view().producers.length)
							await this.wakeProducers();
						// Producer scheduling releases retained users first, then applies semantic rank ordering.
						if (this.disposed || this.fenced) return { released: [], held: [] };
						// Continuations a prior lifetime retained are issued here, at the boundary that also applies
						// the gates, so a restart cannot leave accepted work undelivered and invisible.
						if (this.replayIds?.size) await this.replayContinuations();
						if (this.disposed || this.fenced) return { released: [], held: [] };
						return this.releaseReady();
					}),
				)
					.then((result) => {
						if (joinedExisting || (result.released.length && result.held.length)) this.releaseRequested = true;
					})
					.finally(() => {
						this.automaticReleaseRunning = false;
						if (this.releaseRequested) this.queueRelease(false);
					})
					.catch((error: unknown) => {
						if ((this.disposed || this.fenced) && error instanceof FlowLedgerError && error.code === "stale") return;
						automatic?.onError(error);
					});
			}),
		);
	}
	private stopReleaseNotifications(): void {
		this.releaseRequested = false;
		this.semanticReleaseRequested = false;
		this.unsubscribeIdle?.();
		this.unsubscribeIdle = undefined;
		this.unsubscribeWaits?.();
		this.unsubscribeWaits = undefined;
		// Callbacks stop at once; the scan drains with the rest of the attachment's storage work.
		const stopHealth = this.stopHealth;
		this.stopHealth = undefined;
		if (stopHealth) this.track(stopHealth).catch(() => undefined);
		if (this.scheduledRelease) clearImmediate(this.scheduledRelease);
		this.scheduledRelease = undefined;
	}

	/** Read persisted admission reasons; inspection cannot reconstruct an executable send. */
	async heldInputs(): Promise<{ id: string; reason: string }[]> {
		const records = await this.branch().attachment.submissions.snapshot(false);
		const liveQueue = this.liveQueue();
		return records.flatMap((record) =>
			record.unavailable && record.status !== "cancelled"
				? [{ id: record.id, reason: catalogText(this.catalog, CatalogMessageId.flowSubmissionUnavailable) }]
				: activeAdmissionHolds(record, liveQueue).map((hold) => ({ id: record.id, reason: hold.reason })),
		);
	}

	/**
	 * Queue identities and revisions the host still holds. A queue-phase admission hold clears only when
	 * that exact entry is claimed or removed, so a hold for an entry the host no longer holds can never
	 * clear and must not keep reporting input the host has already discarded.
	 */
	private liveQueue(): ReadonlyMap<string, number> | undefined {
		try {
			const queued = this.session?.agent?.inspectQueuedMessages?.();
			return Array.isArray(queued) ? new Map(queued.map((item) => [item.id, item.revision])) : undefined;
		} catch {
			return undefined;
		}
	}

	/** Versioned read-only management snapshot; neither inspection nor receipt presence authorizes replay. */
	inspect() {
		return this.track(async () => {
			const branch = this.branch();
			const submissions = await branch.attachment.submissionViews(this.liveQueue());
			if (this.branch() !== branch) throw new FlowLedgerError("stale", "Flow inspection branch changed.");
			const state = await branch.attachment.ledger.snapshot();
			if (this.branch() !== branch) throw new FlowLedgerError("stale", "Flow inspection branch changed.");
			// An attempt interrupted between transmission and its outcome needs the user's decision, so
			// it is reported alongside what is held.
			const uncertain = state.attempts
				.filter((attempt) => attempt.phase === "uncertain")
				.map((attempt) => ({
					id: attempt.id,
					reason: attempt.reason ?? catalogText(this.catalog, CatalogMessageId.flowIngressProviderOutcomeUnknown),
				}));
			const { unresolved } = await this.requestHolds(branch);
			if (this.branch() !== branch) throw new FlowLedgerError("stale", "Flow inspection branch changed.");
			return { version: 1 as const, scope: { ...branch.scope }, submissions, uncertain, unresolved };
		});
	}
	/**
	 * What in the request store holds model admission and the user can decide. A request running here
	 * has no outcome yet and is left out.
	 */
	private async requestHolds(branch: PiFlowBranchResources) {
		const { withheld, unresolved } = await branch.attachment.nativeRequests.recoveryHolds();
		return { withheld, unresolved: unresolved.filter((id) => !branch.requests.isRunning(id)) };
	}
	private manage<T>(run: (service: PiFlowSessionService) => Promise<T>): Promise<T> {
		this.branch();
		const service = this.service;
		if (!service) return Promise.reject(new FlowLedgerError("stale", "Flow management has no attached session."));
		return this.track(() => run(service)).then((result) => {
			this.queueRelease(true);
			return result;
		});
	}
	archiveSubmissionHistory() {
		return this.manage((service) => service.archiveSubmissionHistory());
	}
	retireRequestHistory() {
		return this.manage((service) => service.retireRequestHistory());
	}
	retireLedgerHistory(keep?: number) {
		return this.manage((service) => service.retireLedgerHistory(keep));
	}
	retireResultHistory(keepManifests?: number, keepBranches?: number) {
		return this.manage((service) => service.retireResultHistory(keepManifests, keepBranches));
	}
	retireWaitHistory(includeUserWork = false) {
		return this.manage((service) => service.retireWaitHistory(includeUserWork));
	}

	changeWorkStatus(id: string, status: FlowWorkStatus, reason: string) {
		return this.manage((service) =>
			service.changeWorkStatus(id, status, reason, this.automatic?.clock?.now() ?? Date.now()),
		);
	}
	changeWork(id: string, owner: string, revision: number, status: FlowWorkStatus, reason: string) {
		return this.manage((service) =>
			service.changeWork(id, owner, revision, status, reason, this.automatic?.clock?.now() ?? Date.now()),
		);
	}
	cancelNativeQueue(id: string, revision: number): Promise<void> {
		return this.manage(async (service) => {
			await service.cancelNativeQueue(id, revision);
			await this.refreshUserInput();
		});
	}
	cancelNativeContext(id: string, revision: number, inputIndex: number): Promise<void> {
		return this.manage((service) => service.cancelNativeContext(id, revision, inputIndex));
	}
	reconcileNativeQueueEdit(id: string, revision: number): Promise<void> {
		return this.repairNative((service) => service.reconcileNativeQueueEdit(id, revision));
	}
	resolveUncertainAttempt(id: string, resolution: "retry" | "discard") {
		return this.repairNative((service) => service.resolveUncertainAttempt(id, resolution));
	}
	clearFlow(expected?: PiFlowClearExpectation) {
		return this.manage(async (service) => {
			const result = await service.clearFlow(expected);
			this.resumeAutomated();
			return result;
		});
	}
	resetFlow() {
		// Reset drains external admission. A host admission decision that awaits reset would join its own
		// drain: reset waits for the submit's admission promise while that submit waits for the reset.
		if (this.admitting.getStore())
			return Promise.reject(new FlowLedgerError("busy", "Flow reset cannot run from its own admission decision."));
		return this.manage(async (service) => {
			const branch = service.branch();
			// Destructive reset rotates the target epoch. Close external admission first and drain what
			// already validated the previous target, so no old-target submission retains into the new
			// journal. Prepared callbacks are additionally fenced by their captured epoch at dispatch.
			await this.external.beginReset();
			let result: Awaited<ReturnType<typeof service.resetFlow>>;
			try {
				result = await service.resetFlow(() => {
					for (const [id, pending] of this.pending) {
						if (pending.branch !== branch) continue;
						this.pending.delete(id);
						this.retainedUserInput.delete(id);
					}
					for (const [id, context] of this.waitContexts)
						if (context.branch === branch) this.waitContexts.delete(id);
					this.replayIds?.clear();
					// The reset rotated the target epoch, so every published binding now names a target that
					// cannot accept input. Withdraw them; each adapter binds the new target for a fresh message.
					this.external.invalidateTargets();
				});
			} finally {
				this.external.endReset();
			}
			this.resumeAutomated();
			return result;
		});
	}

	private repairNative<T>(action: (service: PiFlowSessionService) => Promise<T>): Promise<T> {
		return this.manage(async (service) => {
			const result = await action(service);
			if (this.automatedPauseReason && isAdmissionPause(this.automatedPauseReason)) this.resumeAutomated();
			return result;
		});
	}

	retryNativeRequest(id: string, expectedHash: string): Promise<void> {
		return this.repairNative((service) => service.retryNativeRequest(id, expectedHash));
	}
	cancelWait(token: string, reason: string) {
		return this.manage((service) =>
			service.cancelWait(token, reason, this.automatic?.clock?.now() ?? Date.now()),
		);
	}
	cancelNativeSources(id: string, expectedHash: string, indices: number[]): Promise<void> {
		return this.repairNative((service) => service.cancelNativeSources(id, expectedHash, indices));
	}

	cancelNativeProjections(id: string, expectedHash: string, indices: number[]): Promise<void> {
		return this.repairNative((service) => service.cancelNativeProjections(id, expectedHash, indices));
	}

	private nativeRecoveryBlocked(
		submission: Submission,
		branch: PiFlowBranchResources,
		phase: "submission" | "queue",
	): boolean {
		return phase === "submission" && this.session && isNativeUserQueueSubmission(submission, this.session)
			? branch.requests.queueingBlocked
			: branch.attachment.nativeRequests.recoveryBlocked;
	}
	private async holdExternalAuthorization(
		branch: PiFlowBranchResources,
		id: string,
		phase: "submission" | "queue",
		input?: FlowNativeInput,
	): Promise<void> {
		const [record] = await branch.attachment.submissions.forIds([id]);
		if (!record) return;
		await branch.attachment.submissions.recordAdmission(
			id,
			record.revision,
			{ phase, ...(input?.queue ? { queue: input.queue } : {}) },
			flowInputHoldReason("external-authorization"),
		);
	}

	/**
	 * Revalidate authority for one retained external record, recording the evidence admission would.
	 *
	 * Only a revocation withdraws authority for this input. Every other refusal — an unusable grants file
	 * (`invalid-config`), an unreadable directory, a changed target — is a repairable condition: hold it
	 * and admit it once the operator fixes it. Cancelling there would discard the person's message
	 * permanently for a fault that ends when the file is repaired.
	 */
	private async externalAuthority(
		submission: Submission,
		branch: PiFlowBranchResources,
		phase: "submission" | "queue",
		input?: FlowNativeInput,
	): Promise<"allowed" | "held" | "cancelled"> {
		try {
			await this.external.authorizeSubmission(submission);
			return "allowed";
		} catch (error) {
			if ((error as { code?: unknown }).code !== "unauthorized") {
				await this.holdExternalAuthorization(branch, submission.id, phase, input);
				return "held";
			}
			if (
				phase === "submission" &&
				(await branch.attachment.submissions.cancelExternal(submission.id, "unauthorized"))
			) {
				this.pending.delete(submission.id);
				this.retainedUserInput.delete(submission.id);
			}
			// A revoked entry left at the head of the native queue is re-offered on every drain and
			// blocks every later entry, including the user's own input. Remove that exact identity and
			// keep its cancellation evidence; no admission decision grants it authority.
			if (phase === "queue" && input?.queue) await this.cancelRevokedQueue(branch, input.queue);
			return "cancelled";
		}
	}
	private async admit(
		submission: Submission,
		branch: PiFlowBranchResources,
		phase: "submission" | "queue",
		input?: FlowNativeInput,
		externalAuthorized = false,
	): Promise<boolean> {
		if (!this.session) throw new FlowLedgerError("stale", "Flow ingress has no host session.");
		if (submission.externalUser) {
			if (phase === "submission" && this.suspended) return false;
			if (!externalAuthorized && (await this.externalAuthority(submission, branch, phase, input)) !== "allowed")
				return false;
		}
		const session = this.session;
		const records = await branch.attachment.submissions.snapshot(false);
		const state = await branch.attachment.ledger.snapshot();
		const policy = this.options.policy();
		const waits = branch.attachment.waits.gate();
		const recoveryBlocked =
			waits.updating ||
			branch.attachment.waitProducers.updating ||
			policy.recoveryBlocked ||
			this.nativeRecoveryBlocked(submission, branch, phase) ||
			branch.recovery.unresolved > 0 ||
			branch.sourceRecovery.unresolved > 0 ||
			branch.waitSourceRecovery.missing.length > 0;
		const outcomeUnresolved = state.attempts.some((attempt) => attempt.phase === "uncertain");
		let decision = decideNativeAdmission(
			submission,
			records,
			{
				...policy,
				waitingWorkIds: [...new Set([...policy.waitingWorkIds, ...waits.waitingWorkIds])],
				recoveryBlocked,
				outcomeUnresolved,
				automatedPaused: policy.automatedPaused || this.automatedPauseReason !== undefined,
			},
			this.session,
			phase,
			input,
			this.liveQueueIds(),
		);
		const admitHost = this.options.admit;
		if (admitHost && !recoveryBlocked && !outcomeUnresolved) {
			try {
				decision = (await this.admitting.run(true, () =>
					admitHost(
						structuredClone(submission),
						branch,
						phase,
						input ? structuredClone(input) : undefined,
					),
				))
					? { allowed: true }
					: { allowed: false, reason: catalogText(this.catalog, CatalogMessageId.flowIngressHostAdmission) };
			} catch (error) {
				await branch.attachment.submissions.recordAdmission(
					submission.id,
					records.find((record) => record.id === submission.id)?.revision ?? 0,
					{ phase, ...(input?.queue ? { queue: input.queue } : {}) },
					flowInputHoldReason("host-policy-failed"),
				);
				throw error;
			}
		}
		// A boolean host override supplies no authority to bypass a durable dependency wait.
		const durableWaitDecision = () => {
			if (this.automaticReleaseRunning && this.semanticReleaseRequested && !isUserInstruction(submission))
				return {
					allowed: false,
					reason: catalogText(this.catalog, CatalogMessageId.flowIngressSemanticAdmission),
				} as const;
			const currentWaits = branch.attachment.waits.gate();
			if (
				!currentWaits.updating &&
				!branch.attachment.waitProducers.updating &&
				currentWaits.waitingWorkIds.length === 0
			)
				return { allowed: true } as const;
			return decideNativeAdmission(
				submission,
				records,
				{
					userPending: false,
					recoveryBlocked: currentWaits.updating || branch.attachment.waitProducers.updating,
					waitingWorkIds: currentWaits.waitingWorkIds,
				},
				session,
				phase,
				input,
				this.liveQueueIds(),
			);
		};
		const waitDecision = durableWaitDecision();
		if (!waitDecision.allowed) decision = waitDecision;
		if (this.nativeRecoveryBlocked(submission, branch, phase))
			decision = {
				allowed: false,
				reason: catalogText(this.catalog, CatalogMessageId.flowIngressRecoveryReconciliation),
			};
		const current = records.find((record) => record.id === submission.id);
		if (!current) return false;
		const saved = await branch.attachment.submissions.recordAdmission(
			submission.id,
			current.revision,
			{ phase, ...(input?.queue ? { queue: input.queue } : {}) },
			decision.allowed ? undefined : decision.reason,
		);
		if (!saved && phase === "submission")
			throw new FlowLedgerError("stale", "Retained input changed during admission.");
		// Only the first refusal is reported: a hold that lasts is reported once, and the status view
		// keeps showing it for as long as it holds. Reporting a submission the user did not make would
		// make every automated hold a notification, so user instruction is what qualifies.
		if (saved && !decision.allowed && phase === "submission" && isUserInstruction(submission))
			this.options.onHeldUserInput?.({ id: submission.id, reason: decision.reason });
		return (
			saved &&
			decision.allowed &&
			durableWaitDecision().allowed &&
			!this.nativeRecoveryBlocked(submission, branch, phase)
		);
	}

	/**
	 * Remove one revoked queued input at its exact live revision.
	 *
	 * The owned cancellation path keeps the intent durable before the native removal and the removal
	 * receipt after it, so the record reports a confirmed cancellation instead of being re-offered on every
	 * drain. A failure is reported, not retried as authority: the entry stays queued, and nothing admits it.
	 */
	private async cancelRevokedQueue(branch: PiFlowBranchResources, queue: { id: string; revision: number }) {
		try {
			await branch.native.cancelQueue(queue.id, queue.revision);
		} catch (error) {
			this.automatic?.onError(error);
		}
	}

	/**
	 * Why a recovery decision is holding this session, or undefined when nothing is.
	 *
	 * This is the session-wide part of the conditions admission applies, asked without a submission to
	 * admit: a session that reopens behind an unresolved decision otherwise looks idle, and a hold the
	 * user cannot see is a stall rather than a decision they can make.
	 */
	recoveryHold(): Promise<string | undefined> {
		const branch = this.branch();
		return this.track(async () =>
			this.recoveryHoldReason(branch, this.options.policy(), await branch.attachment.ledger.snapshot()),
		);
	}
	/** Whether a recovery decision still holds model admission; a hold that cannot be read is kept. */
	private async recoveryHolds(): Promise<boolean> {
		try {
			// A running request holds admission too, although it is nothing to report as a hold.
			if (this.branch().attachment.nativeRequests.recoveryBlocked) return true;
			return (await this.recoveryHold()) !== undefined;
		} catch {
			// A branch whose recovery state cannot be read is not evidence that recovery finished.
			return true;
		}
	}
	private async recoveryHoldReason(
		branch: PiFlowBranchResources,
		policy: { recoveryBlocked: boolean },
		state: FlowLedgerState,
	): Promise<string | undefined> {
		const waits = branch.attachment.waits.gate();
		if (policy.recoveryBlocked) return flowRecoveryHoldReason("host-recovery");
		const { withheld, unresolved } = await this.requestHolds(branch);
		if (withheld.length) return flowRecoveryHoldReason("request-decision");
		if (unresolved.length || state.attempts.some((attempt) => attempt.phase === "uncertain"))
			return flowRecoveryHoldReason("interrupted-outcome");
		if (waits.updating || branch.attachment.waitProducers.updating) return flowRecoveryHoldReason("wait-reconciliation");
		if (
			branch.recovery.unresolved > 0 ||
			branch.sourceRecovery.unresolved > 0 ||
			branch.waitSourceRecovery.missing.length > 0
		)
			return flowRecoveryHoldReason("saved-decision");
		return undefined;
	}

	branch(): PiFlowBranchResources {
		if (this.disposed || this.fenced || !this.service)
			throw new FlowLedgerError("stale", "Flow ingress is not attached to an active branch.");
		return this.service.branch();
	}
	private noteStorageFailure(error: unknown): void {
		if (this.suspended || this.disposed || this.automatedPauseReason !== undefined) return;
		const detail = storageFailureDetail(error);
		if (detail === undefined) return;
		if (this.pauseAutomated(storagePause(detail))) this.options.onAutomatedPause?.();
	}
	private track<T>(run: () => Promise<T>, id?: string): Promise<T> {
		const frame = { active: true, id };
		const operation = this.frames.run(frame, async () => {
			try {
				return await run();
			} catch (error) {
				this.noteStorageFailure(error);
				throw error;
			}
		});
		void operation
			.finally(() => {
				frame.active = false;
			})
			.catch(() => {});
		return this.trackLifetime(operation);
	}
	private trackLifetime<T>(operation: Promise<T>): Promise<T> {
		this.active.add(operation);
		void operation
			.finally(() => {
				this.active.delete(operation);
			})
			.catch(() => {});
		return operation;
	}
	async runCommand(submission: Submission, run: () => Promise<void>): Promise<void> {
		if (this.suspended) return run();
		// Side Q&A owns no main input and must not hold automatic work while its panel is open.
		if (/^\/btw(?:\s|$)/.test((submission.args[0] as string).trim())) return run();
		const branch = this.branch();
		try {
			// User priority covers every await and parse below, so its release cannot be skipped by a read
			// or parse failure.
			this.activeUserInput++;
			// Control commands retain user priority without owning input or a disposal join. Inspection
			// commands leave an explicit automation pause in place, and starting a local command is not
			// consent to resume automated work while recovery still holds model admission: the pause keeps
			// automated turns out of a state the user has not resolved yet. Explicit recovery actions and
			// model-bound sends end it through their own paths.
			const inspection = /^\/(?:flow|about)(?:\s|$)/.test((submission.args[0] as string).trim());
			// Only an existing pause is this command's to end, so an unpaused session pays for no read.
			const paused = !inspection && this.automatedPause() !== undefined;
			const revision = this.pauseRevision;
			const held = paused && (await this.recoveryHolds());
			if (paused) {
				// The read above is asynchronous. A replaced branch or a disposed ingress invalidates the
				// session this command would use, and a pause requested meanwhile is a newer instruction
				// than this command. Neither may be overridden by a decision taken before the read.
				if (this.branch() !== branch)
					throw new FlowLedgerError("stale", "Flow command branch changed during its recovery read.");
				if (!held && this.pauseRevision === revision) this.resumeAutomated();
			}
			// The handler stays outside the ingress's own operations: Pi's command path owns its lifetime,
			// including a handler that replaces or disposes this session.
			await run();
		} finally {
			this.activeUserInput--;
			this.requestRelease();
		}
	}
	submit(submission: Submission, dispatch: () => Promise<void>): Promise<void> {
		// External input has its own authenticated path. Refused before the suspended pass-through, so a
		// session with flow control off cannot dispatch host-adapter text as an ordinary send.
		if (submission.externalUser)
			return Promise.reject(userInputError("unauthorized", "External input requires the registered adapter path."));
		// Flow control is off: the host's own dispatch runs, unread and unrecorded.
		if (this.suspended) return dispatch();
		const captured = structuredClone(submission);
		// A command's own send is the user's instruction arriving through a command, so it takes the same
		// priority as typed input: it releases an interrupt's hold and holds automated work behind it.
		const user = isUserInstruction(captured);
		if (user) this.activeUserInput++;
		// Every send passes through here, so this is where the user speaking again releases an
		// interrupt's hold. Automated work still waits for an idle boundary, which is what keeps it
		// out of the very turn being submitted: the hold ends, the queue does not jump. A registered
		// host command already ran before this point, so text that arrives here is model input, not a
		// control: leading whitespace, an invalid separator, an unregistered name, a steer or follow-up,
		// an extension's own message, or a prompt with template expansion off.
		if (user) this.resumeAutomated();
		return this.track(async () => {
			const branch = this.branch();
			const [previous] = await branch.attachment.submissions.forIds([captured.id]);
			if (previous) {
				if (!isDeepStrictEqual(previous.submission, captured))
					throw new FlowLedgerError("identity", "Submission identity was reused with different content.");
				return;
			}
			await branch.attachment.submissions.archiveCompleted();
			const saved = await branch.attachment.submissions.retain(captured);
			if (this.branch() !== branch) throw new FlowLedgerError("stale", "Flow submission branch changed.");
			if (saved.duplicate || saved.status === "cancelled") return;
			const contextId = (captured.args[0] as { details?: { waitContextId?: string } } | undefined)?.details
				?.waitContextId;
			const context = contextId ? this.waitContexts.get(contextId) : undefined;
			if (
				context &&
				captured.api === "sendCustomMessage" &&
				context.branch === branch &&
				isDeepStrictEqual(context.args, captured.args)
			) {
				if (context.used) throw new FlowLedgerError("stale", "Wait context callback was already used.");
				context.used = true;
				await branch.native.dispatch(saved.id, saved.revision, captured.id, dispatch);
				context.completed = true;
				return;
			}
			if (user) this.retainedUserInput.add(saved.id);
			this.pending.set(saved.id, { branch, submission: captured, revision: saved.revision, dispatch });
			try {
				await this.release(saved.id, saved.revision);
			} catch (error) {
				// Pi revokes a callback when its submission handler throws. Retain its history,
				// but do not let an undispatched input with no callback hold future wakes.
				this.pending.delete(saved.id);
				await branch.attachment.submissions.endCallback(saved.id, saved.revision);
				await this.refreshUserInput();
				this.requestRelease();
				throw error;
			}
		}).finally(() => {
			if (user) this.activeUserInput--;
		});
	}
	private async userWaitContext(
		branch: PiFlowBranchResources,
		includeDecisions = true,
		forceEmpty = false,
	): Promise<string | undefined> {
		const session = this.session!;
		const signal = new AbortController().signal;
		const capturedAt = this.automatic?.clock?.now() ?? Date.now();
		if (!Number.isSafeInteger(capturedAt) || capturedAt < 0)
			throw new FlowLedgerError("schema", "Invalid wait context time.");
		const waits = await branch.attachment.waits.snapshot();
		const live = waits
			.filter((wait) => wait.state === "waiting")
			.map((wait) => ({
				token: wait.token,
				work: wait.workId,
				reason: wait.reason,
				mode: wait.mode,
				on: wait.on,
				unmet: wait.unmet,
				createdAt: wait.createdAt,
				expiresAt: wait.expiresAt,
				elapsedMs: Math.max(0, capturedAt - wait.createdAt),
				health: "deadline-only",
			}));
		const source = createFlowWaitDecisionProducer(
			{ snapshot: async () => structuredClone(waits), toolReceipts: () => branch.attachment.waits.toolReceipts() },
			{
				submissions: branch.attachment.submissions,
				requests: branch.attachment.nativeRequests,
			},
		);
		const ledger = await branch.attachment.ledger.snapshot();
		const offered = await source.snapshot(signal);
		ledger.retiredAttempts = await branch.attachment.ledger.retired({
			members: offered.map((item) => retiredMemberHash(item.id, item.revision)),
		});
		const candidates = offered.filter((intent) => !retainedByReceipt(intent, ledger));
		let clearPrevious = false;
		if ((!forceEmpty || !waits.length) && !candidates.length && !live.length) {
			for (const message of [...session.agent.state.messages].reverse()) {
				if (
					message.role !== "custom" ||
					message.customType !== "jouzu-wait-context" ||
					typeof message.content !== "string"
				)
					continue;
				try {
					const prior = JSON.parse(message.content);
					clearPrevious =
						(Array.isArray(prior.liveWaits) && prior.liveWaits.length > 0) ||
						(Number.isSafeInteger(prior.remainingLiveWaits) && prior.remainingLiveWaits > 0);
				} catch {
					/* Ordinary context is not a wait snapshot. */
				}
				break;
			}
			if (!clearPrevious) return undefined;
		}
		const selected: FlowInputItem[] = [];
		const selectedLive: typeof live = [];
		const encode = (items: FlowInputItem[], liveItems = selectedLive) =>
			JSON.stringify({
				capturedAt,
				scope: branch.scope,
				guidance:
					"Use the latest wait snapshot for this branch. Status questions do not renew deadlines. Continue only work independent of live dependencies.",
				liveWaits: liveItems,
				remainingLiveWaits: live.length - liveItems.length,
				waitDecisions: items,
				remainingWaitDecisions: candidates.length - items.length,
			});
		for (const wait of live) {
			if (Buffer.byteLength(encode(selected, [...selectedLive, wait])) <= this.options.maxInputBytes)
				selectedLive.push(wait);
		}
		for (const intent of includeDecisions ? candidates : []) {
			if (this.branch() !== branch) throw new FlowLedgerError("stale", "User wait context branch changed.");
			const item = await source.build(intent, signal);
			if (Buffer.byteLength(encode([...selected, item])) <= this.options.maxInputBytes) selected.push(item);
		}
		const content = encode(selected);
		if (Buffer.byteLength(content) > this.options.maxInputBytes)
			throw new FlowLedgerError("capacity", "Wait context summary exceeds the input limit.");
		if (this.branch() !== branch) throw new FlowLedgerError("stale", "User wait context branch changed.");
		return content;
	}
	private async appendUserWaitContext(branch: PiFlowBranchResources): Promise<boolean> {
		const session = this.session;
		if (!session?.isIdle || session.isStreaming || session.isRetrying || session.isCompacting) return false;
		const content = await this.userWaitContext(branch);
		if (content === undefined) return false;
		const id = randomUUID();
		const message = { customType: "jouzu-wait-context", content, display: false, details: { waitContextId: id } };
		const options = { triggerTurn: false };
		const context = { branch, args: structuredClone([message, options]), used: false, completed: false };
		this.waitContexts.set(id, context);
		try {
			await session.sendCustomMessage(message, options);
			if (!context.completed) throw new FlowLedgerError("identity", "Wait context lacks a completed native append.");
			return true;
		} finally {
			this.waitContexts.delete(id);
		}
	}

	/** Release only a live retained callback after the host's ordinary admission policy succeeds. */
	release(id: string, revision: number): Promise<boolean> {
		const branch = this.branch();
		const pending = this.pending.get(id);
		if (!pending || pending.revision !== revision || pending.branch !== branch)
			return Promise.reject(new FlowLedgerError("stale", "Retained send has no matching live dispatch callback."));
		if (this.frames.getStore()?.active && this.frames.getStore()?.id === id)
			return Promise.reject(new FlowLedgerError("busy", "Flow admission cannot release its own pending send."));
		if (pending.running) return pending.running;
		// External input reaches Pi in the order it was submitted. Each release waits until Pi has taken the
		// previous one, so a later input cannot start the turn while an earlier one is still being admitted
		// or authorized, and an input stays behind an earlier one that is still held.
		let accepted: (() => void) | undefined;
		const previous = pending.submission.externalUser ? this.externalOrder : undefined;
		if (previous)
			this.externalOrder = new Promise<void>((resolve) => {
				accepted = resolve;
			});
		const run = this.track(async () => {
			if (previous) {
				await previous;
				if (this.externalHeldBefore(id, branch)) return false;
			}
			if (!(await this.admit(structuredClone(pending.submission), branch, "submission"))) return false;
			if (this.branch() !== branch || this.pending.get(id) !== pending)
				throw new FlowLedgerError("stale", "Retained send changed during admission.");
			if (this.nativeRecoveryBlocked(pending.submission, branch, "submission")) return false;
			// Remove before dispatch so a reentrant release cannot consume the callback twice.
			// User work claims stay with typed input: a command's send is admitted with user priority, but
			// it is not the user's own invocation, so it does not own the waits its turn registers.
			const user = isNativeUserInput(pending.submission);
			if (user && pending.submission.api === "prompt" && (await this.appendUserWaitContext(branch))) {
				if (!(await this.admit(structuredClone(pending.submission), branch, "submission"))) return false;
			}
			if (this.branch() !== branch || this.pending.get(id) !== pending)
				throw new FlowLedgerError("stale", "User dispatch changed during context preparation.");
			const work =
				user && !pending.submission.externalUser
					? await retainUserWork(branch.attachment, id, revision, this.options.userWorkParticipants)
					: undefined;
			if (this.branch() !== branch || this.pending.get(id) !== pending)
				throw new FlowLedgerError("stale", "User dispatch changed during work registration.");
			const ownsWork = (): boolean =>
				user && pending.submission.api === "prompt" && this.session?.isIdle === true && !this.session.isStreaming;
			let startsWork = ownsWork();
			// A prior prompt can own work while its asynchronous authority check precedes Pi's streaming flag.
			if (startsWork && branch.workContext.busy) return false;
			if (pending.submission.externalUser) {
				try {
					await this.external.authorizeSubmission(pending.submission);
				} catch (error) {
					// A revocation ends the callback. A repairable authorization fault holds it instead: the
					// pending callback stays live, and a later release retries after the grants file is repaired.
					if ((error as { code?: unknown }).code !== "unauthorized") {
						await this.holdExternalAuthorization(branch, id, "submission");
						return false;
					}
					await branch.attachment.submissions.cancelExternal(id, "unauthorized");
					this.pending.delete(id);
					this.retainedUserInput.delete(id);
					return false;
				}
				if (this.suspended || this.pending.get(id) !== pending || this.branch() !== branch) return false;
			}
			// Authorization reads the grants file asynchronously, so work ownership is read again from the
			// live host: a release or typed prompt that started a turn while it waited now owns the host.
			// Deciding from the value read before that wait would start a second invocation, which the work
			// context refuses, and the refusal would end a callback that never dispatched.
			startsWork = ownsWork();
			if (startsWork && branch.workContext.busy) return false;
			if (user) this.activeUserInput++;
			this.pending.delete(id);
			try {
				const dispatch = () =>
					branch.native.dispatch(id, revision, pending.submission.id, pending.dispatch, accepted);
				if (startsWork)
					await branch.workContext.run(work, async () => {
						// External input held by authority or another invocation has not started work.
						// Reserve the invocation before this asynchronous claim so an abandoned release
						// cannot leave an active claim for a cancelled or later reattached revision.
						if (pending.submission.externalUser) {
							const selected = await retainUserWork(
								branch.attachment,
								id,
								revision,
								this.options.userWorkParticipants,
							);
							await branch.workContext.selectToolWork(selected);
						}
						return dispatch();
					});
				// Queued external input acquires attribution when its exact queue receipt is consumed.
				else await dispatch();
				await this.refreshUserInput();
				return true;
			} catch (error) {
				// A callback ended by a concurrent runtime retirement refuses dispatch intent before native
				// input, so this release delivers nothing and the record keeps its ended-callback evidence.
				if (error instanceof FlowLedgerError && error.code === "transition") return false;
				// Deferred release can outlive submit(), but the dispatch callback is still one-use.
				await branch.attachment.submissions.endCallback(id, revision);
				await this.refreshUserInput();
				this.requestRelease();
				throw error;
			} finally {
				if (user) this.activeUserInput--;
			}
		}, id);
		pending.running = run;
		void run
			.finally(() => {
				pending.running = undefined;
				accepted?.();
			})
			.catch(() => {});
		return run;
	}
	/** An earlier external input on this branch is still retained, so a later one keeps its place. */
	private externalHeldBefore(id: string, branch: PiFlowBranchResources): boolean {
		for (const [earlier, pending] of this.pending) {
			if (earlier === id) return false;
			if (pending.branch === branch && pending.submission.externalUser) return true;
		}
		return false;
	}
	/** Release at most one eligible live callback; new arrivals belong to a later pass. */
	releaseReady(): Promise<{ released: string[]; held: string[] }> {
		if (this.suspended) return Promise.resolve({ released: [], held: [] });
		const branch = this.branch();
		if (this.frames.getStore()?.active)
			return Promise.reject(new FlowLedgerError("busy", "Flow release cannot run from its own admission or dispatch."));
		if (this.releasing) return this.releasing;
		const candidates = [...this.pending.entries()]
			.filter(([, pending]) => pending.branch === branch)
			.sort(([, a], [, b]) => Number(isUserInstruction(b.submission)) - Number(isUserInstruction(a.submission)));
		const run = this.track(async () => {
			const result: { released: string[]; held: string[] } = { released: [], held: [] };
			for (const [id, pending] of candidates) {
				if (this.branch() !== branch) throw new FlowLedgerError("stale", "Flow release branch changed.");
				if (this.pending.get(id) !== pending) continue;
				if (await this.release(id, pending.revision)) {
					result.released.push(id);
					break;
				}
			}
			result.held = candidates.filter(([id, pending]) => this.pending.get(id) === pending).map(([id]) => id);
			return result;
		});
		this.releasing = run;
		void run
			.finally(() => {
				if (this.releasing === run) this.releasing = undefined;
			})
			.catch(() => {});
		return run;
	}

	/** Retire an undispatched instruction and its live callback without starting host work. */
	cancelRetained(id: string, revision: number) {
		const branch = this.branch();
		return this.track(async () => {
			const result = await branch.attachment.submissions.cancelPending(id, revision);
			if (result.kind === "cancelled") {
				this.retainedUserInput.delete(id);
				const pending = this.pending.get(id);
				if (pending?.branch === branch) this.pending.delete(id);
			}
			return result;
		});
	}

	async beforeBranchChange(): Promise<void> {
		if (this.frames.getStore()?.active)
			throw new FlowLedgerError("busy", "Flow ingress cannot navigate from its own admission or dispatch.");
		const service = this.service;
		this.branch();
		this.fenced = true;
		this.external.clearSubscriptions();
		await this.external.drain();
		this.stopReleaseNotifications();
		await Promise.allSettled([...this.active]);
		this.pending.clear();
		await service?.beforeBranchChange();
	}
	async branchChanged(): Promise<void> {
		if (this.disposed || !this.fenced || !this.service)
			throw new FlowLedgerError("stale", "Flow branch change is not prepared.");
		await this.service.branchChanged();
		if (!this.disposed) {
			this.fenced = false;
			await this.refreshUserInput();
			await this.startScheduling();
			await this.scheduleReplay();
		}
	}
	dispose(): Promise<void> {
		if (this.frames.getStore()?.active)
			return Promise.reject(
				new FlowLedgerError("busy", "Flow ingress cannot close from its own admission or dispatch."),
			);
		this.disposed = true;
		this.external.close();
		this.fenced = true;
		this.stopReleaseNotifications();
		this.closing ??= (async () => {
			await this.external.drain();
			await this.opening?.catch(() => {});
			await Promise.allSettled([...this.active]);
			this.pending.clear();
			this.hooks.close();
			try {
				await this.service?.close();
			} finally {
				this.scheduling.emitDestroy();
			}
		})();
		return this.closing;
	}
}
