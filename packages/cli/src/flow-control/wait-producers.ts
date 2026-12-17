import { isDeepStrictEqual } from "node:util";
import { FlowLedgerError, type FlowScope } from "./receipt-ledger.js";
import { type FlowAuthorityExecution, requireAttributedWork } from "./wait-authority.js";
import { WaitChanges } from "./wait-changes.js";
import { type FlowWaitClock, systemWaitClock } from "./wait-deadlines.js";
import {
	type FlowHealthEvidence,
	type FlowHealthPolicy,
	retainFlowHealthEvidence,
	validateFlowHealthPolicy,
} from "./wait-health.js";
import type { FlowWaitStore } from "./wait-store.js";

export interface FlowExecutionIdentity {
	scope: FlowScope;
	workId: string;
	handle: string;
	execution: string;
}
export interface FlowExecutionEvidence extends FlowExecutionIdentity {
	revision: number;
	predicates: FlowAuthorityExecution["predicates"];
	/**
	 * Optional liveness observation for a declared health policy. Producers that declare no policy
	 * omit it, and their waits stay deadline-only.
	 */
	health?: FlowHealthEvidence;
}
export interface FlowWaitExecutionSource {
	version: 1;
	namespace: string;
	/** Require a producer-issued binding; snapshots alone cannot attest execution ownership. */
	requiresRegisteredExecution?: boolean;
	/** Install the local listener synchronously, before snapshot inspection starts. */
	subscribe(identity: FlowExecutionIdentity, changed: (evidence: FlowExecutionEvidence) => void): () => void;
	snapshot(identity: FlowExecutionIdentity, signal: AbortSignal): Promise<FlowExecutionEvidence>;
	/**
	 * Health policies this producer supports for the given execution. Absent or empty means the
	 * producer offers no liveness evidence, so waits on it are deadline-only. The host never invents
	 * a policy: a wait may request only what is returned here for that exact execution.
	 */
	healthPolicies?(identity: FlowExecutionIdentity): FlowHealthPolicy[];
	/** True only when terminal output is observed or explicitly disposed in the producer's durable state. */
	canRetireExecution?(identity: FlowExecutionIdentity): boolean;
	close?(): void | Promise<void>;
}

interface ProducerRegistration {
	requiresRegisteredExecution: boolean;
	onError(error: unknown): void;
	bind(
		identity: Omit<FlowExecutionIdentity, "scope">,
		workRevision: number,
	): Promise<{ flush(): Promise<void>; close(): Promise<void> }>;
	flushExecution(execution: string): Promise<boolean>;
	probeExecution(execution: string, signal?: AbortSignal): Promise<boolean>;
	closeExecution(execution: string): Promise<boolean>;
	canRetireExecution(identity: FlowExecutionIdentity): boolean;
	healthPolicies(identity: FlowExecutionIdentity): FlowHealthPolicy[];
	close(): Promise<void>;
}

// Health decisions written by earlier builds are not producer terminal evidence.
const needsExecutionEvidence = (state: string) => ["pending", "unhealthy", "health-unknown"].includes(state);

/** One namespace registration per attachment; each execution has one subscription owner. */
export class FlowWaitProducerRegistry {
	private readonly producers = new Map<string, ProducerRegistration>();
	private closed = false;
	private pendingBindings = 0;
	private restoring = false;
	private readonly changes = new WaitChanges();
	onChanged(changed: () => void, onError: (error: unknown) => void): () => void {
		if (this.closed) throw new FlowLedgerError("stale", "Wait producer registry is closed.");
		return this.changes.subscribe(changed, onError);
	}
	get updating(): boolean {
		return this.restoring || this.pendingBindings > 0;
	}
	constructor(
		private readonly store: FlowWaitStore,
		private readonly scope: Readonly<FlowScope>,
		private readonly clock: FlowWaitClock = systemWaitClock,
	) {}

	register(source: FlowWaitExecutionSource, onError: (error: unknown) => void) {
		if (this.closed) throw new FlowLedgerError("stale", "Wait producer registry is closed.");
		if (
			source?.version !== 1 ||
			!/^[a-z][a-z0-9-]{0,63}$/.test(source.namespace) ||
			typeof source.subscribe !== "function" ||
			typeof source.snapshot !== "function" ||
			(source.requiresRegisteredExecution !== undefined && typeof source.requiresRegisteredExecution !== "boolean") ||
			(source.canRetireExecution !== undefined && typeof source.canRetireExecution !== "function") ||
			(source.healthPolicies !== undefined && typeof source.healthPolicies !== "function") ||
			(source.close !== undefined && typeof source.close !== "function") ||
			typeof onError !== "function"
		)
			throw new FlowLedgerError("schema", "Unsupported wait producer registration.");
		if (this.producers.size >= 64) throw new FlowLedgerError("capacity", "Wait producer registry is full.");
		const namespace = source.namespace;
		if (this.producers.has(namespace)) throw new FlowLedgerError("identity", "Wait producer is already registered.");
		const subscribe = source.subscribe.bind(source),
			snapshot = source.snapshot.bind(source),
			closeSource = source.close?.bind(source),
			canRetire = source.canRetireExecution?.bind(source),
			policies = source.healthPolicies?.bind(source);
		const bindings = new Map<string, ExecutionBinding>();
		let closed = false;
		let closing: Promise<void> | undefined;
		const registration = {
			requiresRegisteredExecution: source.requiresRegisteredExecution === true,
			onError,
			healthPolicies: (identity: FlowExecutionIdentity) => {
				const declared = policies?.(structuredClone(identity)) ?? [];
				if (!Array.isArray(declared)) throw new FlowLedgerError("schema", "Health policies must be a list.");
				if (declared.length > 16)
					throw new FlowLedgerError("capacity", "An execution declares too many health policies.");
				const validated = declared.map((policy) => validateFlowHealthPolicy(policy));
				if (new Set(validated.map((policy) => policy.name)).size !== validated.length)
					throw new FlowLedgerError("identity", "Health policy names must be unique for an execution.");
				return validated;
			},
			canRetireExecution: (identity: FlowExecutionIdentity) =>
				!closed && !this.closed && canRetire?.(structuredClone(identity)) === true,
			closeExecution: async (execution: string) => {
				const binding = bindings.get(execution);
				if (!binding) return false;
				await binding.close();
				if (bindings.get(execution) === binding) bindings.delete(execution);
				return true;
			},
			probeExecution: async (execution: string, signal?: AbortSignal) => {
				const binding = bindings.get(execution);
				if (!binding) return false;
				await binding.probe(signal);
				return true;
			},
			flushExecution: async (execution: string) => {
				const binding = bindings.get(execution);
				if (!binding) return false;
				await binding.flush();
				return true;
			},
			bind: async (identity: Omit<FlowExecutionIdentity, "scope">, workRevision: number) => {
				if (closed || this.closed) throw new FlowLedgerError("stale", "Wait producer registration is closed.");
				const captured = {
					workId: identity.workId,
					handle: identity.handle,
					execution: identity.execution,
					scope: { ...this.scope },
				};
				if (
					![captured.workId, captured.handle, captured.execution].every(
						(value) => typeof value === "string" && value.length > 0 && value.length <= 512,
					)
				)
					throw new FlowLedgerError("identity", "Invalid producer execution identity.");
				if (bindings.size >= 1024) throw new FlowLedgerError("capacity", "Producer execution subscriptions are full.");
				const key = captured.execution;
				if (bindings.has(key)) throw new FlowLedgerError("identity", "Producer execution already has a subscription.");
				const binding = new ExecutionBinding(
					this.store,
					namespace,
					captured,
					workRevision,
					subscribe,
					snapshot,
					this.clock,
					onError,
				);
				bindings.set(key, binding);
				this.pendingBindings++;
				try {
					await binding.start();
					return {
						flush: () => binding.flush(),
						close: async () => {
							await binding.close();
							if (bindings.get(key) === binding) bindings.delete(key);
						},
					};
				} catch (error) {
					await binding.close();
					bindings.delete(key);
					throw error;
				} finally {
					this.pendingBindings--;
					this.changes.notify();
				}
			},
			close: () => {
				closing ??= (async () => {
					closed = true;
					await Promise.all([...bindings.values()].map((binding) => binding.close()));
					await closeSource?.();
					bindings.clear();
					if (this.producers.get(namespace) === registration) this.producers.delete(namespace);
				})();
				return closing;
			},
		};
		this.producers.set(namespace, registration);
		return registration;
	}

	/** Bind an exact tool dependency or reuse its retained terminal evidence. */
	/**
	 * Resolve the policy a wait requests, or refuse the declaration. An unregistered name, or any
	 * name at all from a producer that declares none, fails here rather than parking a wait whose
	 * health could never be evaluated.
	 */
	/** Non-throwing lookup for the monitor: a detached producer simply has no policy to apply. */
	healthPolicy(
		namespace: string,
		identity: Omit<FlowExecutionIdentity, "scope">,
		name: string,
	): FlowHealthPolicy | undefined {
		if (this.closed) return undefined;
		return this.producers
			.get(namespace)
			?.healthPolicies({ ...structuredClone(identity), scope: { ...this.scope } })
			.find((candidate) => candidate.name === name);
	}

	requireHealthPolicy(
		namespace: string,
		identity: Omit<FlowExecutionIdentity, "scope">,
		name: string,
	): FlowHealthPolicy {
		if (this.closed) throw new FlowLedgerError("stale", "Wait producer registry is closed.");
		if (!this.producers.get(namespace)) throw new FlowLedgerError("identity", "Wait producer is not attached.");
		const policy = this.healthPolicy(namespace, identity, name);
		if (!policy)
			throw new FlowLedgerError(
				"identity",
				`Health policy ${name} is not registered for this execution; declare a deadline-only wait instead. Omit on[].health and checkAfter or pass null. The until predicate is not a health policy.`,
			);
		return policy;
	}

	/**
	 * Force one producer re-read for an execution. This is the bounded probe the health contract
	 * requires: a quiet execution reports nothing on its own, so staleness alone cannot decide until
	 * the producer has been asked directly.
	 */
	async probeExecution(namespace: string, execution: string, signal?: AbortSignal): Promise<boolean> {
		if (this.closed) return false;
		const producer = this.producers.get(namespace);
		if (!producer) return false;
		return producer.probeExecution(execution, signal);
	}

	/** Namespaces with an attached producer. Diagnostics and lease lifecycle read this, nothing gates on it. */
	attachedNamespaces(): string[] {
		return [...this.producers.keys()];
	}

	/**
	 * Resolve the work that owns an exact execution receipt. The caller's work hint and the
	 * producer-returned hint are attribution only: an unrelated or stale hint never rejects a valid
	 * producer/handle/execution tuple, while an exact handle mismatch still fails. Missing hints fall
	 * back to the hint the caller supplied, which the store then validates as a registered work.
	 */
	async waitIdentity(
		namespace: string,
		identity: Omit<FlowExecutionIdentity, "scope">,
		_workRevision: number,
		executionWorkId?: string,
	): Promise<Omit<FlowExecutionIdentity, "scope">> {
		if (this.closed) throw new FlowLedgerError("stale", "Wait producer registry is closed.");
		const captured = structuredClone(identity);
		if (
			![captured.workId, captured.handle, captured.execution].every(
				(value) => typeof value === "string" && value.length > 0 && value.length <= 512,
			)
		)
			throw new FlowLedgerError("identity", "Invalid producer execution identity.");
		const authority = await this.store.authoritySnapshot();
		const known = authority.executions.find(
			(execution) => execution.producer === namespace && execution.execution === captured.execution,
		);
		if (!known && this.producers.get(namespace)?.requiresRegisteredExecution)
			throw new FlowLedgerError(
				"identity",
				"This producer requires a registered launch receipt. Use the dependency returned when the execution was started; do not invent an execution or its owner.",
			);
		if (known && known.handle !== captured.handle)
			throw new FlowLedgerError(
				"identity",
				"Wait execution has a different handle. Copy the producer's dependency unchanged, including its exact handle and execution. Do not infer execution ownership from a child/job ID or session metadata.",
			);
		// Resolve ownership from the exact receipt. A producer-returned work hint is used only when it is
		// itself registered; an unknown hint falls back to the caller's selected work rather than failing.
		const ownerId =
			known?.workId ??
			(executionWorkId !== undefined && authority.work.some((work) => work.id === executionWorkId)
				? executionWorkId
				: captured.workId);
		return { ...captured, workId: ownerId };
	}

	async bindForWait(
		namespace: string,
		identity: Omit<FlowExecutionIdentity, "scope">,
		workRevision: number,
		executionWorkId?: string,
	): Promise<(() => Promise<void>) | undefined> {
		if (this.updating) throw new FlowLedgerError("busy", "Producer subscriptions are changing.");
		const captured = await this.waitIdentity(namespace, identity, workRevision, executionWorkId);
		const authority = await this.store.authoritySnapshot();
		const known = authority.executions.find(
			(execution) => execution.producer === namespace && execution.execution === captured.execution,
		);
		if (this.closed) throw new FlowLedgerError("stale", "Wait producer registry is closed.");
		if (known?.predicates.every((predicate) => !needsExecutionEvidence(predicate.state))) return;
		const producer = this.producers.get(namespace);
		if (!producer) throw new FlowLedgerError("identity", "Wait producer is not attached.");
		const owner = authority.work.find((work) => work.id === captured.workId);
		if (!owner) throw new FlowLedgerError("identity", "Execution owner is not registered.");
		if (!(await producer.flushExecution(captured.execution))) {
			const binding = await producer.bind(captured, owner.revision);
			return () => binding.close();
		}
	}

	/** Terminal predicates need no live health policy, including after the source detaches. */
	async requirePendingHealthPolicy(
		namespace: string,
		identity: Omit<FlowExecutionIdentity, "scope">,
		until: string,
		name: string,
	): Promise<void> {
		const terminal = async () => {
			const authority = await this.store.authoritySnapshot();
			const execution = authority.executions.find(
				(item) =>
					item.producer === namespace &&
					item.execution === identity.execution &&
					item.handle === identity.handle &&
					item.workId === identity.workId,
			);
			const predicate = execution?.predicates.find((item) => item.until === until);
			return predicate !== undefined && !needsExecutionEvidence(predicate.state);
		};
		if (await terminal()) return;
		if (this.healthPolicy(namespace, identity, name)) return;
		// Completion can remove the advertised policy between subscription and lookup.
		// Refresh the exact execution before rejecting the copied launch receipt.
		const abort = new AbortController();
		let rejectProbe!: (error: unknown) => void;
		const timeout = new Promise<never>((_resolve, reject) => {
			rejectProbe = reject;
		});
		const cancel = this.clock.after(5000, () => {
			const error = new FlowLedgerError("stale", "Producer snapshot timed out.");
			abort.abort(error);
			rejectProbe(error);
		});
		try {
			await Promise.race([this.probeExecution(namespace, identity.execution, abort.signal), timeout]);
		} finally {
			cancel();
		}
		if (await terminal()) return;
		this.requireHealthPolicy(namespace, identity, name);
	}

	/** Release listeners after every predicate is terminal; retain durable evidence and unread output. */
	async closeTerminalSubscriptions(): Promise<number> {
		if (this.closed) throw new FlowLedgerError("stale", "Wait producer registry is closed.");
		if (this.updating) throw new FlowLedgerError("busy", "Producer subscriptions are changing.");
		this.pendingBindings++;
		try {
			const authority = await this.store.authoritySnapshot();
			let closed = 0;
			for (const execution of authority.executions) {
				if (this.closed) throw new FlowLedgerError("stale", "Wait producer registry is closed.");
				if (execution.predicates.some((predicate) => needsExecutionEvidence(predicate.state))) continue;
				if (await this.producers.get(execution.producer)?.closeExecution(execution.execution)) closed++;
			}
			return closed;
		} finally {
			this.pendingBindings--;
		}
	}

	/** Producer output eligibility complements the store's exact wait/work dependency checks. */
	retirementCandidates(records: readonly FlowAuthorityExecution[]): {
		executions: FlowAuthorityExecution[];
		assertCurrent(): void;
	} {
		if (this.closed) throw new FlowLedgerError("stale", "Wait producer registry is closed.");
		if (this.updating) throw new FlowLedgerError("busy", "Producer subscriptions are changing.");
		const selected = records.flatMap((execution) => {
			if (execution.predicates.some((predicate) => needsExecutionEvidence(predicate.state))) return [];
			const producer = this.producers.get(execution.producer);
			const identity = {
				scope: { ...this.scope },
				workId: execution.workId,
				handle: execution.handle,
				execution: execution.execution,
			};
			return producer?.canRetireExecution(identity)
				? [{ execution: structuredClone(execution), producer, identity }]
				: [];
		});
		return {
			executions: selected.map((item) => item.execution),
			assertCurrent: () => {
				if (
					this.closed ||
					this.updating ||
					selected.some(
						(item) =>
							this.producers.get(item.execution.producer) !== item.producer ||
							!item.producer.canRetireExecution(item.identity),
					)
				)
					throw new FlowLedgerError("stale", "Producer output retirement eligibility changed.");
			},
		};
	}

	/** Reconcile retained pending executions before the branch admits another request. */
	async restorePending(): Promise<{ restored: number; missing: string[] }> {
		if (this.closed) throw new FlowLedgerError("stale", "Wait producer registry is closed.");
		if (this.updating) throw new FlowLedgerError("busy", "Producer subscriptions are changing.");
		this.restoring = true;
		try {
			const authority = await this.store.authoritySnapshot();
			const pending = authority.executions.filter((execution) =>
				execution.predicates.some((predicate) => needsExecutionEvidence(predicate.state)),
			);
			const missing = [
				...new Set(
					pending.filter((execution) => !this.producers.has(execution.producer)).map((execution) => execution.producer),
				),
			];
			let restored = 0;
			for (const execution of pending) {
				if (this.closed) throw new FlowLedgerError("stale", "Wait producer registry is closed.");
				const producer = this.producers.get(execution.producer);
				if (!producer || (await producer.flushExecution(execution.execution))) continue;
				const work = authority.work.find((work) => work.id === execution.workId);
				if (!work) throw new FlowLedgerError("identity", "Retained execution has no owning work.");
				try {
					await producer.bind(
						{ workId: execution.workId, handle: execution.handle, execution: execution.execution },
						work.revision,
					);
					restored++;
				} catch (error) {
					if (this.closed) throw error;
					if (!missing.includes(execution.producer)) missing.push(execution.producer);
					producer.onError(
						new Error(
							`Cannot restore wait source ${execution.producer} for execution ${execution.execution}. Inspect its stored state; automatic work remains held. Use /flow to inspect recovery options.`,
							{ cause: error },
						),
					);
				}
			}
			if (this.closed) throw new FlowLedgerError("stale", "Wait producer registry is closed.");
			return { restored, missing };
		} finally {
			this.restoring = false;
			this.changes.notify();
		}
	}

	async close(): Promise<void> {
		this.closed = true;
		this.changes.clear();
		await Promise.all([...this.producers.values()].map((producer) => producer.close()));
	}
}

const MAX_PENDING_OBSERVATIONS = 1024;

class ExecutionBinding {
	private readonly abort = new AbortController();
	private unsubscribe?: () => void;
	private cleanupFailure?: unknown;
	private buffer: FlowExecutionEvidence[] = [];
	private ready = false;
	private pending = 0;
	private initialNotifications = 0;
	private queued?: { evidence: FlowExecutionEvidence };
	private accepted?: FlowExecutionEvidence;
	private acceptedHealth?: FlowHealthEvidence;
	private closed = false;
	private failure?: unknown;
	private tail: Promise<void> = Promise.resolve();
	private starting?: Promise<void>;
	constructor(
		private readonly store: FlowWaitStore,
		private readonly namespace: string,
		private readonly identity: FlowExecutionIdentity,
		private readonly workRevision: number,
		private readonly subscribe: FlowWaitExecutionSource["subscribe"],
		private readonly snapshot: FlowWaitExecutionSource["snapshot"],
		private readonly clock: FlowWaitClock,
		private readonly onError: (error: unknown) => void,
	) {}

	private check(evidence: FlowExecutionEvidence): FlowExecutionEvidence {
		if (
			!evidence ||
			!isDeepStrictEqual(evidence.scope, this.identity.scope) ||
			evidence.workId !== this.identity.workId ||
			evidence.handle !== this.identity.handle ||
			evidence.execution !== this.identity.execution ||
			!Number.isSafeInteger(evidence.revision) ||
			evidence.revision < 1 ||
			!Array.isArray(evidence.predicates) ||
			evidence.predicates.length < 1 ||
			evidence.predicates.length > 64 ||
			evidence.predicates.some(
				(predicate) =>
					!predicate ||
					typeof predicate.until !== "string" ||
					!predicate.until ||
					predicate.until.length > 512 ||
					!["pending", "satisfied", "failed", "cancelled", "missing"].includes(predicate.state),
			) ||
			new Set(evidence.predicates.map((predicate) => predicate.until)).size !== evidence.predicates.length
		)
			throw new FlowLedgerError("identity", "Execution observation has foreign or invalid evidence.");
		// Rebuild rather than pass the producer's object through, so only known fields survive.
		// Validate health before queue coalescing so a newer report cannot hide malformed evidence.
		const health = evidence.health
			? {
					policy: evidence.health.policy,
					revision: evidence.health.revision,
					observedAt: evidence.health.observedAt,
					state: evidence.health.state,
					...(evidence.health.marker === undefined ? {} : { marker: evidence.health.marker }),
					...(evidence.health.detail === undefined ? {} : { detail: evidence.health.detail }),
				}
			: undefined;
		if (health) retainFlowHealthEvidence(undefined, health);
		return {
			...this.identity,
			scope: { ...this.identity.scope },
			revision: evidence.revision,
			predicates: evidence.predicates.map(({ until, state }) => ({ until, state })),
			...(health ? { health } : {}),
		};
	}
	private stopSubscription(): void {
		const unsubscribe = this.unsubscribe;
		this.unsubscribe = undefined;
		try {
			unsubscribe?.();
		} catch (error) {
			this.cleanupFailure = error;
		}
	}
	private fail(error: unknown): void {
		if (this.closed || this.failure !== undefined) return;
		this.failure = error;
		this.abort.abort(error);
		this.stopSubscription();
		try {
			this.onError(error);
		} catch (reportError) {
			this.failure = new AggregateError([error, reportError], "Producer observation and error reporting failed.");
		}
	}
	/** Merge only unchanged predicates and health states; transitions keep their own queue slot. */
	private merge(previous: FlowExecutionEvidence | undefined, next: FlowExecutionEvidence, ready: boolean): boolean {
		if (
			!previous ||
			(ready ? next.revision < previous.revision : next.revision !== previous.revision) ||
			!isDeepStrictEqual(previous.predicates, next.predicates) ||
			(previous.health &&
				next.health &&
				(previous.health.policy !== next.health.policy || previous.health.state !== next.health.state))
		)
			return false;
		const health = next.health ? retainFlowHealthEvidence(previous.health, next.health) : previous.health;
		previous.revision = next.revision;
		if (health) previous.health = health;
		return true;
	}
	private publish = (evidence: FlowExecutionEvidence): void => {
		if (this.closed || this.failure !== undefined) return;
		try {
			const captured = this.check(evidence);
			if (!this.ready) {
				// Until the snapshot arrives, retain distinct revisions for the sorted consistency check.
				if (this.merge(this.buffer.at(-1), captured, false)) return;
				if (this.initialNotifications++ >= MAX_PENDING_OBSERVATIONS)
					throw new FlowLedgerError(
						"capacity",
						`Execution observation buffer is full for ${this.namespace}/${this.identity.handle} (${this.identity.execution}).`,
					);
				this.buffer.push(captured);
			} else {
				// Validate every arrival before merging. Otherwise a later report could hide a stale
				// revision, conflicting evidence, or an attempt to reopen a terminal predicate.
				const prior = this.accepted;
				if (!prior) throw new FlowLedgerError("stale", "Execution subscription has no initial evidence.");
				if (captured.revision < prior.revision)
					throw new FlowLedgerError("stale", "Execution observation is older than retained evidence.");
				if (captured.revision === prior.revision) {
					if (!isDeepStrictEqual(captured.predicates, prior.predicates))
						throw new FlowLedgerError("identity", "Execution revision has conflicting evidence.");
				} else if (
					captured.predicates.length !== prior.predicates.length ||
					prior.predicates.some((predicate) => {
						const next = captured.predicates.find((item) => item.until === predicate.until);
						return !next || (predicate.state !== "pending" && next.state !== predicate.state);
					})
				)
					throw new FlowLedgerError("transition", "Execution update changed predicates or terminal evidence.");
				if (captured.health) {
					this.acceptedHealth = retainFlowHealthEvidence(this.acceptedHealth, captured.health);
					captured.health = this.acceptedHealth;
				}
				if (isDeepStrictEqual(captured, prior)) return;
				this.accepted = captured;
				if (this.merge(this.queued?.evidence, captured, true)) return;
				if (this.pending >= MAX_PENDING_OBSERVATIONS)
					throw new FlowLedgerError(
						"capacity",
						`Execution observation queue is full for ${this.namespace}/${this.identity.handle} (${this.identity.execution}).`,
					);
				const queued = { evidence: captured };
				this.queued = queued;
				this.pending++;
				this.tail = this.tail
					.then(() => {
						if (this.queued === queued) this.queued = undefined;
						return this.observe(queued.evidence);
					})
					.catch((error) => this.fail(error))
					.finally(() => {
						this.pending--;
					});
			}
		} catch (error) {
			this.fail(error);
		}
	};
	private async observe(evidence: FlowExecutionEvidence): Promise<void> {
		if (this.closed || this.failure !== undefined) return;
		const handle = { producer: this.namespace, handle: this.identity.handle, execution: this.identity.execution };
		await this.store.observeExecution(handle, evidence.revision, evidence.predicates, this.clock.now());
		// Health rides the same report. The store keeps the newer revision, so a producer that
		// repeats an observation cannot refresh liveness it has not actually rechecked.
		if (evidence.health) await this.store.observeExecutionHealth(handle, evidence.health, this.clock.now());
	}

	start(): Promise<void> {
		this.starting = this.initialize();
		return this.starting;
	}
	private async initialize(): Promise<void> {
		requireAttributedWork(await this.store.authoritySnapshot(), this.identity.workId);
		this.abort.signal.throwIfAborted();
		this.unsubscribe = this.subscribe(structuredClone(this.identity), this.publish);
		if (typeof this.unsubscribe !== "function")
			throw new FlowLedgerError("schema", "Producer subscription must return cleanup.");
		this.abort.signal.throwIfAborted();
		let rejectAbort: () => void = () => {};
		const aborted = new Promise<never>((_resolve, reject) => {
			rejectAbort = () => reject(this.abort.signal.reason);
			this.abort.signal.addEventListener("abort", rejectAbort, { once: true });
		});
		const cancelTimeout = this.clock.after(5000, () =>
			this.abort.abort(new FlowLedgerError("stale", "Producer snapshot timed out.")),
		);
		let initial: FlowExecutionEvidence;
		try {
			initial = this.check(
				await Promise.race([this.snapshot(structuredClone(this.identity), this.abort.signal), aborted]),
			);
		} finally {
			cancelTimeout();
			this.abort.signal.removeEventListener("abort", rejectAbort);
		}
		this.abort.signal.throwIfAborted();
		do {
			// Validate the full observed progression, including older events buffered before snapshot.
			const observations = [initial, ...this.buffer.splice(0)].sort((a, b) => a.revision - b.revision);
			let prior = observations[0];
			for (const next of observations.slice(1)) {
				if (
					next.revision === prior.revision
						? !isDeepStrictEqual(next.predicates, prior.predicates)
						: next.predicates.length !== prior.predicates.length ||
							prior.predicates.some((predicate) => {
								const current = next.predicates.find((item) => item.until === predicate.until);
								return !current || (predicate.state !== "pending" && current.state !== predicate.state);
							})
				)
					throw new FlowLedgerError("transition", "Buffered execution evidence conflicts with its snapshot.");
				prior = next;
			}
			initial = prior;
			this.abort.signal.throwIfAborted();
			await this.store.synchronizeExecution(
				{
					producer: this.namespace,
					workId: initial.workId,
					handle: initial.handle,
					execution: initial.execution,
					revision: initial.revision,
					predicates: initial.predicates,
				},
				this.workRevision,
				this.clock.now(),
			);
			// The first report carries liveness too; registration alone would drop it and leave the
			// monitor judging a freshly bound execution as one that had never reported.
			if (initial.health)
				await this.store.observeExecutionHealth(
					{ producer: this.namespace, handle: initial.handle, execution: initial.execution },
					initial.health,
					this.clock.now(),
				);
		} while (this.buffer.length);
		this.abort.signal.throwIfAborted();
		this.accepted = initial;
		this.acceptedHealth = initial.health;
		this.ready = true;
	}
	/** Re-read the producer without blocking event delivery while its snapshot is pending. */
	async probe(signal?: AbortSignal): Promise<void> {
		await this.flush();
		const active = signal ? AbortSignal.any([signal, this.abort.signal]) : this.abort.signal;
		active.throwIfAborted();
		const evidence = this.check(await this.snapshot(structuredClone(this.identity), active));
		active.throwIfAborted();
		this.queued = undefined;
		const report = this.tail.then(async () => {
			active.throwIfAborted();
			const current = (await this.store.authoritySnapshot()).executions.find(
				(item) => item.producer === this.namespace && item.execution === this.identity.execution,
			);
			active.throwIfAborted();
			// An event may have advanced the execution while the snapshot was in flight.
			if (current && evidence.revision < current.revision) return;
			await this.observe(evidence);
			if (!this.accepted || evidence.revision >= this.accepted.revision) this.accepted = evidence;
			if (evidence.health) this.acceptedHealth = retainFlowHealthEvidence(this.acceptedHealth, evidence.health);
		});
		this.tail = report.catch(() => {});
		await report;
	}
	async flush(): Promise<void> {
		await this.starting;
		await this.tail;
		if (this.failure !== undefined) throw this.failure;
	}
	async close(): Promise<void> {
		if (!this.closed) {
			this.closed = true;
			this.abort.abort(new FlowLedgerError("stale", "Producer execution subscription closed."));
			this.stopSubscription();
		}
		await this.starting?.catch(() => {});
		await this.tail;
		if (this.cleanupFailure !== undefined) throw this.cleanupFailure;
	}
}
