import type { InlineExtension, SessionManager } from "@earendil-works/pi-coding-agent";
import { CatalogMessageId, catalogText, defaultCatalog } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import type { BackgroundJobSnapshot } from "./background-adapter.js";
import { createBackgroundControllerExtension } from "./background-extension.js";
import { createCompactionControllerExtension } from "./compaction-extension.js";
import { REOPENED_PAUSE, repeatPause } from "./flow-pause.js";
import type { FlowStatus } from "./flow-status.js";
import { projectFlowStatus } from "./flow-status.js";
import { captureFlowStatusContext } from "./flow-status-context.js";
import { createFlowStatusExtension } from "./flow-status-extension.js";
import { createMultiloopControllerExtension } from "./multiloop-extension.js";
import { createFlowNoReplyExtension } from "./no-reply-tool.js";
import type { PiFlowAttachment } from "./pi-attachment.js";
import { PiSessionFlowIngress } from "./pi-session-ingress.js";
import { FlowLedgerError } from "./receipt-ledger.js";
import { createScheduleWaitExtension } from "./schedule-waits.js";
import { createSubagentObservationExtension } from "./subagent-observation-extension.js";
import { createSubagentWaitExtension } from "./subagent-waits.js";
import { createTaskControllerExtension } from "./task-extension.js";
import { createSessionResume } from "./session-resume.js";
import type { FlowTask } from "./task-producer.js";
import { createFlowWaitExtension } from "./wait-tools.js";

export interface FlowControlLimits {
	/** Composed automatic turn budget, before provider conversion. */
	maxInputBytes: number;
	/** Aggregate result envelope shared by every producer in one turn. */
	maxResultBytes: number;
	/** Largest transmitted provider payload accepted for source observation. */
	maxPayloadBytes: number;
	/** Session cap applied to every declared wait deadline. */
	maxWaitDurationMs: number;
}

export const defaultFlowControlLimits: FlowControlLimits = {
	maxInputBytes: 32 * 1024,
	maxResultBytes: 16 * 1024,
	// Session history includes base64 images. Leave its size to the provider and host memory;
	// keep a safe-integer ceiling so embedders can still opt into a smaller byte budget.
	maxPayloadBytes: Number.MAX_SAFE_INTEGER,
	maxWaitDurationMs: 8 * 60 * 60 * 1000,
};

export interface FlowControlRuntimeOptions {
	/** Directory owning this installation's durable flow state. */
	root: string;
	agentDir?: string;
	/** Child workers reconcile old receipts without loading the scheduler. */
	workerScheduleStore?: string;
	/** Reopened interactive histories wait for the user before automated work can run. */
	interactive?: boolean;
	/** Reported to the user; flow failures never silently bypass admission. */
	onError(error: unknown): void;
	/** The resolved catalog every flow tool label and admission reason reads its text from. */
	catalog?: CatalogBundle;
	limits?: Partial<FlowControlLimits>;
	runtimeReport?(): string;
}

export interface FlowControlRuntime {
	resume: ReturnType<typeof createSessionResume>;
	/** Pass to `pi.main` so the ingress attaches at the session creation boundary. */
	flowIngressFactory(context: { cwd: string; sessionManager: SessionManager }): Promise<PiSessionFlowIngress>;
	/** Register with `pi.main` in this order; each binds to the same ingress. */
	extensions: InlineExtension[];
	ingress(): PiSessionFlowIngress;
	/** Flow control is on for this session: it intercepts, queues, and schedules. */
	enabled(): boolean;
	/** Flush and detach (`false`), or attach again (`true`). */
	setEnabled(enabled: boolean): Promise<{ flushed: number; waits: number }>;
	/** Hold automated work after a turn ended on repeated tool calls; false when flow control is off. */
	holdRepeatedCalls(tools: string): boolean;
	dashboardStatus(): Promise<FlowStatus | undefined>;
	/** Display-only producer inventories for the work dashboard; undefined while unavailable. */
	dashboardWork: {
		jobs(): BackgroundJobSnapshot[] | undefined;
		watchJobs(changed: () => void): () => void;
		tasks(): FlowTask[] | undefined;
	};
	dispose(): Promise<void>;
}

/**
 * Assemble one session flow controller: provider-route qualification, semantic multiloop and
 * background adapters, wait and result tools, and idle retention. The launcher and the
 * integration fixtures share this function so neither proves an assembly the other does not run.
 */
export function createFlowControlRuntime(options: FlowControlRuntimeOptions): FlowControlRuntime {
	const limits = { ...defaultFlowControlLimits, ...options.limits };
	const catalog = options.catalog ?? defaultCatalog();
	const resume = createSessionResume(options.root, catalog);
	let attached: PiSessionFlowIngress | undefined;
	const ingress = () => {
		if (!attached) throw new FlowLedgerError("stale", "Flow control ingress is not attached.");
		return attached;
	};
	// While flow control is off, producers route through their own delivery paths and the flow tools
	// refuse. The ingress object stays attached, so turning it back on needs no re-attach or handshake.
	const enabled = () => attached?.enabled() ?? false;
	const tasks = createTaskControllerExtension({
		ingress,
		enabled,
		autonomous: () => ingress().branch().workContext.currentActor() === "multiloop",
		onError: options.onError,
		catalog,
	});
	const multiloop = createMultiloopControllerExtension({ ingress, enabled, onError: options.onError });
	const background = createBackgroundControllerExtension({
		ingress,
		enabled,
		currentWork: () => ingress().branch().workContext.current(),
		onError: options.onError,
		catalog,
	});
	const schedules = createScheduleWaitExtension({
		ingress,
		enabled,
		onError: options.onError,
		agentDir: options.agentDir,
		workerScheduleStore: options.workerScheduleStore,
	});
	const subagents = createSubagentWaitExtension({
		ingress,
		enabled,
		tasks: () => tasks.inventory(),
		onError: options.onError,
	});
	const waitTools = createFlowWaitExtension({
		attachment: () => ingress().branch().attachment,
		currentWork: () => ingress().branch().workContext.current(),
		enabled,
		maxDurationMs: limits.maxWaitDurationMs,
		catalog,
	});
	const noReply = createFlowNoReplyExtension({ ingress, enabled, catalog });
	const status = createFlowStatusExtension({
		ingress,
		enabled,
		setEnabled,
		runtimeReport: options.runtimeReport,
		catalog,
		tasks: () => tasks.inventory(),
		unaccountable: () => [
			...multiloop
				.unboundLanes()
				.map((lane) => ({ producer: "multiloop", description: `lane ${lane.lane} (${lane.runTag})` })),
			...tasks.unboundTasks().map((task) => ({
				producer: "tasks",
				description: `task #${task.taskId}; start with TaskUpdate in_progress or TaskExecute from a user turn`,
			})),
		],
	});
	return {
		extensions: [
			createCompactionControllerExtension({ ingress, enabled, onError: options.onError }),
			tasks,
			multiloop,
			background,
			subagents,
			schedules,
			createSubagentObservationExtension({ ingress }),
			waitTools,
			noReply,
			status,
		],
		ingress,
		enabled,
		setEnabled,
		dashboardWork: {
			jobs: () => background.jobs(),
			watchJobs: (changed) => background.watchJobs(changed),
			tasks: () => tasks.attachedInventory(),
		},
		holdRepeatedCalls(tools) {
			if (!enabled()) return false;
			if (ingress().pauseAutomated(repeatPause(tools))) void status.announcePause().catch(options.onError);
			return true;
		},
		async dashboardStatus() {
			if (!enabled()) return undefined;
			const active = ingress();
			const branch = active.branch();
			const [inspected, waits, authority, submissions, requests] = await Promise.all([
				active.inspect(),
				branch.attachment.waits.snapshot(),
				branch.attachment.waits.authoritySnapshot(),
				branch.attachment.submissions.snapshot(),
				branch.attachment.nativeRequests.snapshot(),
			]);
			if (attached !== active || active.branch() !== branch || !enabled())
				throw new FlowLedgerError("stale", "Dashboard source changed during the read.");
			return projectFlowStatus(
				inspected.scope,
				inspected.submissions,
				waits,
				authority.work,
				[
					...multiloop
						.unboundLanes()
						.map((lane) => ({ producer: "multiloop", description: `lane ${lane.lane} (${lane.runTag})` })),
					...tasks.unboundTasks().map((task) => ({ producer: "tasks", description: `task #${task.taskId}` })),
				],
				// A request cut off before its outcome was recorded waits for the same decision as an attempt.
				inspected.uncertain.length
					? inspected.uncertain
					: inspected.unresolved.map((id) => ({ id, reason: "" })),
				active.automatedPause(),
				captureFlowStatusContext(submissions, requests, [], []),
			);
		},
		resume,
		async flowIngressFactory({ cwd, sessionManager }) {
			// The host replaces the session for resume, fork, rewind, and session switching, and calls
			// this again for each one after tearing the previous session down. One ingress serves one
			// session, so hand back a fresh one: refusing aborted every one of those operations.
			const previous = attached;
			attached = undefined;
			try {
				await previous?.dispose();
			} catch (error) {
				// The outgoing session's state is already written; failing here would abort the
				// replacement the user asked for, so report it and continue into the new session.
				options.onError(error);
			}
			let projectTrusted: (() => boolean) | undefined;
			attached = new PiSessionFlowIngress({
				root: options.root,
				takeRegistryOwnership: () => resume.take(sessionManager.getSessionId()),
				agentDir: options.agentDir,
				// Only valid here: extensions cannot replace the stream before the SDK boundary.
				qualifyProviderRoute: true,
				catalog,
				maxInputBytes: limits.maxInputBytes,
				maxResultBytes: limits.maxResultBytes,
				userWorkParticipants: ["bg", "multiloop", "tasks", "subagent", "schedule"],
				host: {
					maxPayloadBytes: limits.maxPayloadBytes,
					consumedAttempt: (attempt) => {
						multiloop.consumedAttempt(attempt);
						tasks.consumedAttempt(attempt);
					},
				},
				policy: () => ({ userPending: false, recoveryBlocked: false, waitingWorkIds: [] }),
				autoRelease: { onError: options.onError, retireHistory: true },
				// An interrupt's hold is reported through the status extension, which owns the terminal.
				onAutomatedPause: () => void status.announcePause().catch(options.onError),
				// A refused send the user asked for is reported the same way: it produced no turn, and the
				// session's own view of the hold is only visible to someone who runs /flow.
				onHeldUserInput: (input) => status.announceHeldInput(input),
				// State from an earlier record shape is isolated rather than migrated, and the user is
				// told where it went so nothing disappears silently.
				onIsolatedState: (path) =>
					options.onError(
						new FlowLedgerError(
							"schema",
							`Flow state from an earlier version was moved aside to ${path}; this session starts with fresh state.`,
						),
					),
				// A registry from an earlier version cannot be reconciled with the transcript, so it is
				// dropped and rebuilt from the transcript's own marker. Say so rather than starting over
				// silently, and name the copy that was kept.
				onRebuiltRegistry: (path) =>
					options.onError(
						new FlowLedgerError(
							"schema",
							catalogText(
								catalog,
								path ? CatalogMessageId.flowRegistryRebuiltSaved : CatalogMessageId.flowRegistryRebuilt,
								path ? { path } : undefined,
							),
						),
					),
				attachWaitSources: async (attachment: PiFlowAttachment, session) => {
					projectTrusted = () => session.settingsManager.isProjectTrusted();
					schedules.attach(attachment, cwd, projectTrusted);
					subagents.attach(attachment, sessionManager);
					if (background.attach(attachment, sessionManager) === "unavailable")
						options.onError(
							new FlowLedgerError(
								"identity",
								"Background task waits are unavailable because the background task extension is not loaded.",
							),
						);
				},
				// Off releases the background delivery lease, which is what lets the task extension deliver its
				// own completion batches while flow control is out of the circuit. On takes it back.
				detachProducers: async () => {
					await schedules.detach();
					await subagents.detach();
					await background.detach();
				},
				reattachProducers: async () => {
					const current = attached;
					if (!current) return;
					schedules.attach(current.branch().attachment, cwd, projectTrusted);
					subagents.attach(current.branch().attachment, sessionManager);
					if (background.attach(current.branch().attachment, sessionManager) === "unavailable")
						options.onError(
							new FlowLedgerError(
								"identity",
								"Background task waits are unavailable because the background task extension is not loaded.",
							),
						);
					background.install();
				},
			});
			if (options.interactive && sessionManager.getEntries().length > 0) attached.pauseAutomated(REOPENED_PAUSE);
			return attached;
		},
		async dispose() {
			const active = attached;
			attached = undefined;
			await active?.dispose();
		},
	};

	/** Flush and detach, or attach again. Refused while a session is closing or has no ingress. */
	async function setEnabled(next: boolean): Promise<{ flushed: number; waits: number }> {
		const active = attached;
		if (!active) throw new FlowLedgerError("stale", "Flow control has no session to change.");
		if (next === active.enabled()) return { flushed: 0, waits: 0 };
		if (!next) return active.suspend();
		await active.resume();
		return { flushed: 0, waits: 0 };
	}
}
