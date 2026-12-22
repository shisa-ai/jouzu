import { flowDiagnosticText } from "./diagnostic-text.js";
import { type NativeProjectionCapture, validateNativeProjections } from "./native-context-projections.js";
import { nativeProjectionDelivered, nativeSourceDelivered } from "./native-inclusion.js";
import {
	retirableEmptyNativeRequests,
	retirableNativeRequests,
	supersededNativeRequests,
} from "./native-request-retention.js";
import type { FlowOwnership } from "./ownership.js";
import { FlowLedgerError, type FlowScope } from "./receipt-ledger.js";
import { retiredIdentityHash } from "./retired-identities.js";
import { BACKGROUND_CONTEXT, deleteValue, type Session, setValue, value, type Write } from "./scalar-storage.js";
import type { FlowSubmissionStore } from "./submission-store.js";

export interface NativeRequestFailure {
	stage: "provider-preparation" | "payload-admission" | "compaction-preparation";
	transmission: "not-admitted";
	code: string;
	message: string;
	api: string;
	provider: string;
	model: string;
	recordedAt: number;
}

export interface NativeRequest {
	/** Explicit recovery releases the hold without asserting a provider outcome. */
	reset?: true;
	failure?: NativeRequestFailure;
	id: string;
	ownerId: string;
	/**
	 * Pi-owned requests whose input is session history rather than retained submissions, such as
	 * compaction and branch summarization. They carry an observed payload and outcome, and never
	 * source membership, so no consumer may read source evidence from them.
	 */
	kind?: "maintenance";
	sourceHash: string;
	transformedHash: string;
	modelHash: string;
	systemHash: string;
	sourceCapture?: NativeSourceCapture;
	projectionCapture?: NativeProjectionCapture;
	/**
	 * Live wait tokens this request's projections carried, recorded by the decorator that composed
	 * them. Retention reads this instead of searching the projection content for a token, so the
	 * relationship is persisted where it is created rather than reconstructed afterwards.
	 */
	waitTokens?: string[];
	requiredSources?: number[];
	requiredProjections?: number[];
	cancelledSources?: number[];
	cancelledProjections?: number[];
	retryOf?: string;
	retryAuthorization?: { ownerId: string; requestId?: string };
	withheldPayload?: NativeRequest["payload"];
	payload?: {
		hash: string;
		bytes: number;
		api: string;
		model: string;
		provider: string;
	};
	outcome?: "success" | "failure" | "aborted" | "withheld";
}
export type NativeSourceClaim = Pick<NativeRequestSource, "operationId" | "prompt" | "queue">;
export interface NativeRequestSource {
	index: number;
	operationId: string;
	messageHash: string;
	prompt?: { inputIndex: number; messageIndex: number };
	queue?: { id: string; revision: number };
}
export interface NativeSourceDisposition {
	hash: string;
	count: number;
	members: {
		sourceIndex: number;
		status: "intact" | "converted" | "changed" | "unresolved";
		index?: number;
		messageHash?: string;
	}[];
}
export interface NativeSourceCapture {
	hash: string;
	count: number;
	members: NativeRequestSource[];
	context?: NativeSourceDisposition;
	model?: NativeSourceDisposition;
}
interface SourceReconciliation {
	key: string;
	reason: "compacted" | "reset";
}
interface Header {
	cancellationIndexVersion?: 1;
	reconciled?: SourceReconciliation[];
	version: 1;
	scope: FlowScope;
	ids: string[];
	retired?: string[];
}
export const MAX_RETIRED_NATIVE_REQUESTS = 16384;
const MAX_NATIVE_REQUEST_BYTES = 1024 * 1024;
const NATIVE_REQUEST_HEADROOM = 64 * 1024;
const RETAINED_NATIVE_REQUEST_BYTES = MAX_NATIVE_REQUEST_BYTES / 2;
const sourceIdentity = (source: NativeSourceClaim) => retiredIdentityHash("native-source", nativeSourceKey(source));
const requestIdentity = (id: string) => retiredIdentityHash("native-request", id);
const headerAddress = value<Header>("jouzu.flow.native-requests", "v1");
const address = (id: string) => value<NativeRequest>("jouzu.flow.native-request", id);
const historyAddress = (id: string) => value<NativeRequest>("jouzu.flow.native-request-history", id);
const cancelledAddress = (key: string) => value<true>("jouzu.flow.native-source-cancelled", key);
const retiredAddress = (key: string) => value<true>("jouzu.flow.native-request-retired", key);
const reconciledAddress = (key?: string) =>
	key === undefined
		? value<SourceReconciliation>("jouzu.flow.native-source-reconciled")
		: value<SourceReconciliation>("jouzu.flow.native-source-reconciled", key);
export const nativeSourceKey = (source: NativeSourceClaim) =>
	JSON.stringify([
		source.operationId,
		source.prompt?.inputIndex,
		source.prompt?.messageIndex,
		source.queue?.id,
		source.queue?.revision,
	]);
const identity = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 512;
const hash = (text: unknown) => typeof text === "string" && /^[a-f0-9]{64}$/.test(text);
function validateFailure(failure: NativeRequestFailure): void {
	if (
		!failure ||
		typeof failure !== "object" ||
		Array.isArray(failure) ||
		Object.keys(failure).some(
			(key) => !["stage", "transmission", "code", "message", "api", "provider", "model", "recordedAt"].includes(key),
		) ||
		!["provider-preparation", "payload-admission", "compaction-preparation"].includes(failure.stage) ||
		failure.transmission !== "not-admitted" ||
		!Number.isSafeInteger(failure.recordedAt) ||
		failure.recordedAt < 0 ||
		!identity(failure.code) ||
		flowDiagnosticText(failure.code, 64) !== failure.code ||
		typeof failure.message !== "string" ||
		!failure.message.length ||
		Buffer.byteLength(failure.message) > 4096 ||
		flowDiagnosticText(failure.message, 300) !== failure.message ||
		[failure.api, failure.provider, failure.model].some(
			(item) => !identity(item) || flowDiagnosticText(item, 128) !== item,
		)
	)
		throw new FlowLedgerError("schema", "Invalid native failure diagnostic.");
}

const nativeRequestWithheld = (record: NativeRequest): boolean =>
	record.outcome === "withheld" && (!!record.requiredSources?.length || !!record.requiredProjections?.length);
export const nativeRequestHeld = (record: NativeRequest): boolean => !record.reset && nativeRequestWithheld(record);
export const nativeHoldPending = (record: NativeRequest): boolean =>
	nativeRequestHeld(record) &&
	(record.requiredSources?.length
		? record.requiredSources.some((index) => !record.cancelledSources?.includes(index))
		: !!record.requiredProjections?.some((index) => !record.cancelledProjections?.includes(index)));
const nativeRequestUnresolved = (record: NativeRequest): boolean => record.outcome === undefined && !record.reset;
export const nativeCancelledSources = (records: NativeRequest[]): NativeRequestSource[] =>
	records.flatMap((record) =>
		(record.sourceCapture?.members ?? []).filter((source) => record.cancelledSources?.includes(source.index)),
	);
export const nativeHoldHash = (record: NativeRequest): string => record.withheldPayload?.hash ?? record.modelHash;

/** Request lifecycle facts only; payload hashes never establish per-source membership. */
export class FlowNativeRequestStore {
	private initialized = false;
	private blocked = true;
	private queueableRequest?: string;
	get recoveryBlocked(): boolean {
		return this.blocked;
	}
	/** Queue insertion may coexist with the one unresolved request owned by this attachment. */
	blocksQueueing(activeRequestId?: string): boolean {
		return this.blocked && (!activeRequestId || this.queueableRequest !== activeRequestId);
	}
	get scope(): Readonly<FlowScope> {
		return this.ownership.scope;
	}
	private constructor(
		private readonly session: Session,
		private readonly ownership: FlowOwnership,
	) {}
	static async attach(session: Session, ownership: FlowOwnership): Promise<FlowNativeRequestStore> {
		const store = new FlowNativeRequestStore(session, ownership);
		await store.transact(() => undefined);
		store.initialized = true;
		return store;
	}
	private validate(records: NativeRequest[]): void {
		// Capacity gates admission, not inspection or lifecycle repair. An admitted request must
		// always be able to record its handoff, outcome, or explicit reset, including on resume.
		if (records.length > 1024) throw new FlowLedgerError("capacity", "Native request retention limit reached.");
		for (const [recordIndex, record] of records.entries()) {
			if (record.failure !== undefined) {
				validateFailure(record.failure);
				if (record.outcome !== "withheld" || record.payload)
					throw new FlowLedgerError("schema", "Failure diagnostic conflicts with request delivery.");
			}
			if (
				record.retryAuthorization !== undefined &&
				(!nativeRequestWithheld(record) ||
					(record.reset && !record.retryAuthorization?.requestId) ||
					!record.retryAuthorization ||
					!identity(record.retryAuthorization.ownerId) ||
					(record.retryAuthorization.requestId !== undefined &&
						!records
							.slice(recordIndex + 1)
							.some(
								(candidate) => candidate.id === record.retryAuthorization?.requestId && candidate.retryOf === record.id,
							)))
			)
				throw new FlowLedgerError("identity", "Invalid native retry authorization.");
			if (
				record.retryOf !== undefined &&
				!records
					.slice(0, recordIndex)
					.some(
						(parent) =>
							parent.id === record.retryOf &&
							parent.retryAuthorization?.requestId === record.id &&
							parent.retryAuthorization.ownerId === record.ownerId,
					)
			)
				throw new FlowLedgerError("identity", "Native retry has no matching authorization.");
			if (
				record.cancelledSources !== undefined &&
				(!nativeRequestWithheld(record) ||
					!Array.isArray(record.cancelledSources) ||
					new Set(record.cancelledSources).size !== record.cancelledSources.length ||
					record.cancelledSources.some((index) => !record.requiredSources?.includes(index)))
			)
				throw new FlowLedgerError("identity", "Invalid cancelled native source positions.");
			if (
				record.requiredProjections !== undefined &&
				(!Array.isArray(record.requiredProjections) ||
					new Set(record.requiredProjections).size !== record.requiredProjections.length ||
					record.requiredProjections.some(
						(index) =>
							!record.projectionCapture?.members.some(
								(member) => member.index === index && member.message.role === "custom",
							),
					))
			)
				throw new FlowLedgerError("identity", "Invalid required projection positions.");
			if (
				record.cancelledProjections !== undefined &&
				(!nativeRequestWithheld(record) ||
					record.requiredSources?.length ||
					!Array.isArray(record.cancelledProjections) ||
					!record.cancelledProjections.length ||
					new Set(record.cancelledProjections).size !== record.cancelledProjections.length ||
					record.cancelledProjections.some((index) => !record.requiredProjections?.includes(index)))
			)
				throw new FlowLedgerError("identity", "Invalid cancelled projection positions.");
			validateNativeProjections(record.projectionCapture, record.transformedHash, record.modelHash);
			if (
				record.projectionCapture &&
				(record.projectionCapture.count !== record.sourceCapture?.context?.count ||
					record.projectionCapture.model?.count !== record.sourceCapture?.model?.count)
			)
				throw new FlowLedgerError("identity", "Projection and native conversion capture different contexts.");
			if (record.withheldPayload !== undefined && (!nativeRequestWithheld(record) || record.payload))
				throw new FlowLedgerError("schema", "Invalid withheld native payload.");
			if (
				record.kind !== undefined &&
				(record.kind !== "maintenance" ||
					record.sourceCapture !== undefined ||
					record.projectionCapture !== undefined ||
					record.requiredSources !== undefined ||
					record.requiredProjections !== undefined ||
					record.retryOf !== undefined)
			)
				throw new FlowLedgerError("schema", "Invalid maintenance native request.");
			const payload = record.payload ?? record.withheldPayload;
			if (
				!identity(record.id) ||
				!identity(record.ownerId) ||
				![record.sourceHash, record.transformedHash, record.modelHash, record.systemHash].every(hash) ||
				(record.reset !== undefined && record.reset !== true) ||
				(record.outcome !== undefined && !["success", "failure", "aborted", "withheld"].includes(record.outcome)) ||
				(payload !== undefined &&
					(!payload ||
						!hash(payload.hash) ||
						!Number.isSafeInteger(payload.bytes) ||
						payload.bytes < 1 ||
						![payload.api, payload.model, payload.provider].every(identity))) ||
				(record.outcome === "withheld" && record.payload !== undefined) ||
				(record.outcome !== undefined && record.outcome !== "withheld" && !record.payload)
			)
				throw new FlowLedgerError("schema", "Invalid native request receipt.");
			if (
				record.waitTokens !== undefined &&
				(!Array.isArray(record.waitTokens) ||
					record.waitTokens.length > 128 ||
					new Set(record.waitTokens).size !== record.waitTokens.length ||
					record.waitTokens.some((token) => !identity(token)) ||
					record.projectionCapture === undefined)
			)
				throw new FlowLedgerError("schema", "Invalid native request wait references.");
			if (
				record.requiredSources !== undefined &&
				(!Array.isArray(record.requiredSources) ||
					new Set(record.requiredSources).size !== record.requiredSources.length ||
					record.requiredSources.some(
						(index) => !record.sourceCapture?.members.some((source) => source.index === index),
					))
			)
				throw new FlowLedgerError("identity", "Invalid required native source positions.");
			// Required content is decided at model conversion, so a handed-off record must show every
			// required source and projection delivered there.
			if (record.payload && record.requiredSources?.some((index) => !nativeSourceDelivered(record, index)))
				throw new FlowLedgerError("identity", "Native handoff omits required source content.");
			if (record.payload && record.requiredProjections?.some((index) => !nativeProjectionDelivered(record, index)))
				throw new FlowLedgerError("identity", "Native handoff omits required projection content.");
			const capture = record.sourceCapture;
			if (capture !== undefined) {
				if (
					!capture ||
					!hash(capture.hash) ||
					!Number.isSafeInteger(capture.count) ||
					capture.count < 0 ||
					!Array.isArray(capture.members) ||
					capture.members.length > 1024
				)
					throw new FlowLedgerError("schema", "Invalid native source capture.");
				const positions = new Set<number>();
				const sources = new Set<string>();
				for (const member of capture.members) {
					if (
						!member ||
						!Number.isSafeInteger(member.index) ||
						member.index < 0 ||
						member.index >= capture.count ||
						positions.has(member.index) ||
						!identity(member.operationId) ||
						!hash(member.messageHash) ||
						(member.prompt === undefined) === (member.queue === undefined) ||
						(member.prompt !== undefined &&
							(!member.prompt ||
								![member.prompt.inputIndex, member.prompt.messageIndex].every(
									(n) => Number.isSafeInteger(n) && n >= 0,
								))) ||
						(member.queue !== undefined &&
							(!member.queue ||
								!identity(member.queue.id) ||
								!Number.isSafeInteger(member.queue.revision) ||
								member.queue.revision < 1))
					)
						throw new FlowLedgerError("identity", "Invalid native source message identity.");
					const key = nativeSourceKey(member);
					if (sources.has(key)) throw new FlowLedgerError("identity", "Native source message was repeated.");
					positions.add(member.index);
					sources.add(key);
				}
				for (const [stage, expectedHash] of [
					["context", record.transformedHash],
					["model", record.modelHash],
				] as const) {
					const context = capture[stage];
					if (context === undefined) continue;
					if (
						!context ||
						!hash(context.hash) ||
						context.hash !== expectedHash ||
						!Number.isSafeInteger(context.count) ||
						context.count < 0 ||
						!Array.isArray(context.members) ||
						context.members.length !== capture.members.length
					)
						throw new FlowLedgerError("schema", "Invalid native context disposition.");
					const mapped = new Set<number>();
					for (const [offset, member] of context.members.entries()) {
						if (
							!member ||
							member.sourceIndex !== capture.members[offset]?.index ||
							!(
								stage === "model"
									? ["intact", "converted", "changed", "unresolved"]
									: ["intact", "changed", "unresolved"]
							).includes(member.status) ||
							(member.messageHash !== undefined && (!hash(member.messageHash) || member.status === "unresolved")) ||
							(member.status === "converted" && !hash(member.messageHash)) ||
							(member.status === "unresolved"
								? member.index !== undefined
								: member.index === undefined ||
									!Number.isSafeInteger(member.index) ||
									member.index < 0 ||
									member.index >= context.count ||
									mapped.has(member.index))
						)
							throw new FlowLedgerError("identity", "Invalid native context source position.");
						if (
							stage === "model" &&
							(!capture.context ||
								(member.status !== "unresolved" && capture.context.members[offset]?.status === "unresolved"))
						)
							throw new FlowLedgerError("identity", "Native model source lacks context provenance.");
						if (
							stage === "model" &&
							["intact", "converted"].includes(member.status) &&
							capture.context?.members[offset]?.status !== "intact"
						)
							throw new FlowLedgerError("identity", "Native conversion cannot erase changed context.");
						if (
							member.status === "intact" &&
							member.messageHash !== undefined &&
							member.messageHash !== capture.members[offset].messageHash
						)
							throw new FlowLedgerError("identity", "Intact native model content differs from its source.");
						if (member.index !== undefined) mapped.add(member.index);
					}
				}
			}
		}
	}
	private transact<T>(
		update: (
			records: NativeRequest[],
			retired: string[],
			reconciled: SourceReconciliation[],
			cancelled: ReadonlySet<string>,
		) => T,
		query: { requests?: string[]; sources?: string[]; allSources?: boolean; retirement?: boolean } = {},
	): Promise<T> {
		return this.ownership.run(() =>
			this.session.mutate(async (mutation, context) => {
				const saved = (await mutation.getValue(headerAddress, context))?.value;
				if (!saved && this.initialized) throw new FlowLedgerError("schema", "Native request manifest is missing.");
				const header: Header = saved ?? { version: 1, scope: this.scope, ids: [] };
				const retired = Array.isArray(header.retired) ? [...header.retired] : [];
				const retiredIds = new Set(retired);
				const reconciled = structuredClone(header.reconciled ?? []);
				if (
					!Array.isArray(reconciled) ||
					reconciled.length > MAX_RETIRED_NATIVE_REQUESTS ||
					reconciled.some((item) => !item || !hash(item.key) || !["compacted", "reset"].includes(item.reason)) ||
					new Set(reconciled.map((item) => item.key)).size !== reconciled.length
				)
					throw new FlowLedgerError("schema", "Invalid native source reconciliation.");
				if (
					header.version !== 1 ||
					(header.cancellationIndexVersion !== undefined && header.cancellationIndexVersion !== 1) ||
					header.scope?.sessionId !== this.scope.sessionId ||
					header.scope?.branchId !== this.scope.branchId ||
					!Array.isArray(header.ids) ||
					header.ids.length > 1024 ||
					!header.ids.every(identity) ||
					new Set(header.ids).size !== header.ids.length ||
					(header.retired !== undefined && !Array.isArray(header.retired)) ||
					retired.length > MAX_RETIRED_NATIVE_REQUESTS ||
					!retired.every(hash) ||
					retiredIds.size !== retired.length ||
					header.ids.some((id) => retiredIds.has(requestIdentity(id)))
				)
					throw new FlowLedgerError("schema", "Invalid native request manifest.");
				const indexedRetired = new Set<string>();
				for (const id of new Set([...header.ids, ...(query.requests ?? [])])) {
					const key = requestIdentity(id);
					const stored = await mutation.getValue(retiredAddress(key), context);
					if (!stored) continue;
					if (stored.value !== true) throw new FlowLedgerError("schema", "Invalid retired native request identity.");
					indexedRetired.add(key);
					if (!retiredIds.has(key)) {
						retired.push(key);
						retiredIds.add(key);
					}
				}
				if (header.ids.some((id) => retiredIds.has(requestIdentity(id))))
					throw new FlowLedgerError("identity", "Retired native request is still active.");
				const records = await Promise.all(
					header.ids.map(async (id) => {
						const item = (await mutation.getValue(address(id), context))?.value;
						if (!item || item.id !== id)
							throw new FlowLedgerError("identity", "Native request manifest has missing content.");
						return structuredClone(item);
					}),
				);
				this.validate(records);
				const cancelled = new Set(nativeCancelledSources(records).map(sourceIdentity));
				const migrateCancellations = !!saved && header.cancellationIndexVersion === undefined;
				const migratedCancellations = new Set<string>();
				if (migrateCancellations) {
					for (const archived of await mutation.scanValues(
						value<NativeRequest>("jouzu.flow.native-request-history"),
						context,
					)) {
						if (!archived.value || archived.value.id !== archived.address.key)
							throw new FlowLedgerError("identity", "Native request history has invalid content.");
						for (const source of nativeCancelledSources([archived.value]))
							migratedCancellations.add(sourceIdentity(source));
					}
					for (const key of migratedCancellations) cancelled.add(key);
				}
				for (const key of new Set([
					...(query.sources ?? []),
					...records.flatMap((record) => (record.sourceCapture?.members ?? []).map(sourceIdentity)),
				])) {
					const stored = await mutation.getValue(cancelledAddress(key), context);
					if (!stored) continue;
					if (stored.value !== true) throw new FlowLedgerError("schema", "Invalid native source cancellation.");
					cancelled.add(key);
				}
				const indexedSources = new Set<string>();
				const sourceKeys = new Set(reconciled.map((item) => item.key));
				const storedSources = query.allSources
					? await mutation.scanValues(reconciledAddress(), context)
					: await Promise.all(
							[...new Set([...(query.sources ?? []), ...(query.retirement ? [...cancelled] : [])])].map((key) =>
								mutation.getValue(reconciledAddress(key), context),
							),
						);
				for (const stored of storedSources) {
					if (!stored) continue;
					const item = stored.value;
					if (
						!item ||
						item.key !== stored.address.key ||
						!hash(item.key) ||
						!["compacted", "reset"].includes(item.reason)
					)
						throw new FlowLedgerError("schema", "Invalid native source reconciliation.");
					indexedSources.add(item.key);
					if (!sourceKeys.has(item.key)) {
						reconciled.push(item);
						sourceKeys.add(item.key);
					}
				}
				const previous = new Map(records.map((record) => [record.id, JSON.stringify(record)]));
				const result = update(records, retired, reconciled, cancelled);
				this.validate(records);
				const changed = records.filter((record) => previous.get(record.id) !== JSON.stringify(record));
				const removed = [...previous.entries()].filter(([id]) => !records.some((record) => record.id === id));
				const cancellationKeys = new Set([
					...migratedCancellations,
					...nativeCancelledSources(removed.map(([, record]) => JSON.parse(record))).map(sourceIdentity),
				]);
				const retirementWrites = retired
					.filter((key) => !indexedRetired.has(key))
					.map((key) => setValue(retiredAddress(key), true));
				const reconciliationWrites = reconciled
					.filter((item) => !indexedSources.has(item.key))
					.map((item) => setValue(reconciledAddress(item.key), item));
				if (
					!saved ||
					migrateCancellations ||
					changed.length ||
					removed.length ||
					header.retired !== undefined ||
					header.reconciled !== undefined ||
					retirementWrites.length ||
					reconciliationWrites.length
				)
					await mutation.commit(
						[
							setValue(headerAddress, {
								version: 1,
								cancellationIndexVersion: 1,
								scope: this.scope,
								ids: records.map((record) => record.id),
							}),
							...retirementWrites,
							...[...cancellationKeys].map((key) => setValue(cancelledAddress(key), true)),
							...reconciliationWrites,
							...changed.map((record) => setValue(address(record.id), record)),
							...removed.flatMap(([id, record]) => [
								setValue(historyAddress(id), JSON.parse(record)),
								deleteValue(address(id)),
							]),
						],
						context,
					);
				this.blocked = this.requiresRecovery(records);
				const unresolved = records.filter(nativeRequestUnresolved);
				const candidate = unresolved.length === 1 ? unresolved[0] : undefined;
				this.queueableRequest =
					candidate?.ownerId === this.ownership.token &&
					!this.requiresRecovery(records.filter((record) => record !== candidate))
						? candidate.id
						: undefined;
				return result;
			}, BACKGROUND_CONTEXT),
		);
	}
	private requiresRecovery(records: NativeRequest[]): boolean {
		return records.some((record) => nativeRequestUnresolved(record) || this.needsDecision(record));
	}
	private needsDecision(record: NativeRequest): boolean {
		return (
			nativeHoldPending(record) &&
			!record.retryAuthorization?.requestId &&
			record.retryAuthorization?.ownerId !== this.ownership.token
		);
	}
	/** What blocks recovery: requests that need a decision, and requests with no recorded outcome. */
	async recoveryHolds(): Promise<{ withheld: string[]; unresolved: string[] }> {
		if (!this.blocked) return { withheld: [], unresolved: [] };
		const records = await this.snapshot();
		return {
			withheld: records.filter((record) => this.needsDecision(record)).map((record) => record.id),
			unresolved: records.filter(nativeRequestUnresolved).map((record) => record.id),
		};
	}
	/** Explicit host action only; authorizes one preparation without appending or sending input. */
	authorizeRetry(id: string, expectedHash: string): Promise<void> {
		return this.transact((records) => {
			const record = records.find((item) => item.id === id);
			if (!record || !nativeHoldPending(record) || nativeHoldHash(record) !== expectedHash)
				throw new FlowLedgerError("stale", "Native content hold changed or is unavailable.");
			if (records.some((item) => item.outcome === undefined && !item.reset) || record.retryAuthorization?.requestId)
				throw new FlowLedgerError("busy", "Native retry already has a request or requires reconciliation.");
			record.retryAuthorization = { ownerId: this.ownership.token };
		});
	}
	/** Cancel reviewed, never handed-off required sources without changing their history receipts. */
	cancelSources(id: string, expectedHash: string, indices: number[]): Promise<void> {
		const selected = [...indices];
		return this.transact((records) => {
			const record = records.find((item) => item.id === id);
			if (!record || !nativeRequestHeld(record) || nativeHoldHash(record) !== expectedHash)
				throw new FlowLedgerError("stale", "Native content hold changed or is unavailable.");
			if (records.some((item) => item.outcome === undefined && !item.reset) || record.retryAuthorization?.requestId)
				throw new FlowLedgerError("busy", "Native cancellation requires an unconsumed hold.");
			if (
				!selected.length ||
				new Set(selected).size !== selected.length ||
				selected.some((index) => !record.requiredSources?.includes(index))
			)
				throw new FlowLedgerError("identity", "Cancellation must identify held required sources.");
			record.cancelledSources = [...new Set([...(record.cancelledSources ?? []), ...selected])];
			delete record.retryAuthorization;
		});
	}
	/** Cancel a projection-only request hold; this does not acknowledge its producer events. */
	cancelProjections(id: string, expectedHash: string, indices: number[]): Promise<void> {
		const selected = [...indices];
		return this.transact((records) => {
			const record = records.find((item) => item.id === id);
			if (!record || !nativeRequestHeld(record) || nativeHoldHash(record) !== expectedHash)
				throw new FlowLedgerError("stale", "Native projection hold changed or is unavailable.");
			if (record.requiredSources?.length)
				throw new FlowLedgerError("identity", "Cancel the required native input that owns this projection hold.");
			if (records.some((item) => item.outcome === undefined && !item.reset) || record.retryAuthorization?.requestId)
				throw new FlowLedgerError("busy", "Projection cancellation requires an unconsumed hold.");
			if (
				!selected.length ||
				new Set(selected).size !== selected.length ||
				selected.some((index) => !record.requiredProjections?.includes(index))
			)
				throw new FlowLedgerError("identity", "Cancellation must identify held projection positions.");
			record.cancelledProjections = [...new Set([...(record.cancelledProjections ?? []), ...selected])];
			delete record.retryAuthorization;
		});
	}
	/** Retire only duplicate successful observations while preserving compact replay fences. */
	retireSuperseded(): Promise<number> {
		return this.retireRedundant(false);
	}
	/** Also bound terminal records with no input, projection, wait, or retry dependencies. */
	retireBeforeRequest(): Promise<number> {
		return this.retireRedundant(true);
	}
	historyNeedsRetirement(): Promise<boolean> {
		return this.transact((records) => Buffer.byteLength(JSON.stringify(records)) > RETAINED_NATIVE_REQUEST_BYTES);
	}
	private retireRedundant(includeEmptyHistory: boolean): Promise<number> {
		return this.transact((records, retired) => {
			if (this.requiresRecovery(records) || records.some((record) => record.outcome === undefined && !record.reset))
				throw new FlowLedgerError("busy", "Request history retirement requires settled requests.");
			const selected = new Set([
				...supersededNativeRequests(records),
				...(includeEmptyHistory ? retirableEmptyNativeRequests(records) : []),
			]);
			retired.push(...[...selected].map(requestIdentity));
			const remaining = records.filter((record) => !selected.has(record.id));
			records.splice(0, records.length, ...remaining);
			return selected.size;
		});
	}
	/**
	 * Bound history that no later success supersedes. `liveOperations` names the operations that
	 * still own a retained submission, whose request views must stay complete.
	 */
	retireHistory(
		keep = 64,
		liveOperations: ReadonlySet<string> = new Set(),
		protectedRequestIds: ReadonlySet<string> = new Set(),
		assertCurrent: () => void = () => {},
	): Promise<number> {
		if (!Number.isSafeInteger(keep) || keep < 1)
			return Promise.reject(new FlowLedgerError("capacity", "Invalid native request retention size."));
		return this.transact(
			(records, retired, reconciled) => {
				if (this.requiresRecovery(records))
					throw new FlowLedgerError("busy", "Request history retirement requires settled requests.");
				const reconciledKeys = new Set(reconciled.map((item) => item.key));
				const cancelledReconciled = new Set(
					nativeCancelledSources(records)
						.filter((source) => reconciledKeys.has(sourceIdentity(source)))
						.map(nativeSourceKey),
				);
				const selected = new Set(
					retirableNativeRequests(
						records,
						keep,
						liveOperations,
						protectedRequestIds,
						cancelledReconciled,
						RETAINED_NATIVE_REQUEST_BYTES,
					),
				);
				if (!selected.size) return 0;
				assertCurrent();
				retired.push(...[...selected].map(requestIdentity));
				const remaining = records.filter((record) => !selected.has(record.id));
				records.splice(0, records.length, ...remaining);
				return selected.size;
			},
			{ retirement: true },
		);
	}
	cancelledSources(candidates: NativeRequestSource[]): Promise<NativeRequestSource[]> {
		const captured = structuredClone(candidates);
		return this.transact(
			(records, _retired, _reconciled, cancelled) => {
				const sources = new Map(nativeCancelledSources(records).map((source) => [nativeSourceKey(source), source]));
				for (const source of captured)
					if (cancelled.has(sourceIdentity(source))) sources.set(nativeSourceKey(source), source);
				return structuredClone([...sources.values()]);
			},
			{ sources: captured.map(sourceIdentity) },
		);
	}
	snapshot(): Promise<NativeRequest[]> {
		return this.transact((records) => structuredClone(records));
	}
	/** Under the host's exclusive reset reservation, discard both sides of the join in one commit. */
	async discardWithSubmissions(submissions: FlowSubmissionStore): Promise<number> {
		const records = await this.snapshot();
		const writes: Write[] = [
			setValue(headerAddress, { version: 1, cancellationIndexVersion: 1, scope: this.scope, ids: [] }),
		];
		for (const record of records) {
			writes.push(setValue(retiredAddress(requestIdentity(record.id)), true), deleteValue(address(record.id)));
		}
		await submissions.reset(writes);
		this.blocked = false;
		this.queueableRequest = undefined;
		return records.filter((record) => nativeRequestUnresolved(record) || nativeHoldPending(record)).length;
	}
	/** On attach, retire settled receipts left behind by a reset, never live claims or unknown outcomes. */
	async recoverDiscardedRequests(submissions: FlowSubmissionStore): Promise<void> {
		const records = await this.snapshot();
		const discarded = await submissions.discardedOperations(
			new Set(records.flatMap((record) => record.sourceCapture?.members.map((source) => source.operationId) ?? [])),
		);
		if (!discarded.size) return;
		const eligible = new Set<string>();
		for (const record of records) {
			const sources = record.sourceCapture?.members;
			if (
				!nativeRequestUnresolved(record) &&
				!nativeHoldPending(record) &&
				sources?.length &&
				sources.every((source) => discarded.has(source.operationId))
			)
				eligible.add(record.id);
		}
		// Retry chains must stay intact. Propagate protection in both directions in request order.
		for (const record of records) {
			if (record.retryOf && !eligible.has(record.retryOf)) eligible.delete(record.id);
		}
		for (const record of records.reverse()) {
			const child = record.retryAuthorization?.requestId;
			if (child && !eligible.has(child)) eligible.delete(record.id);
		}
		if (!eligible.size) return;
		await this.transact((active, retired) => {
			retired.push(...[...eligible].map(requestIdentity));
			active.splice(0, active.length, ...active.filter((record) => !eligible.has(record.id)));
		});
	}
	/** Preserve receipts while explicitly releasing their unresolved holds. */
	reset(): Promise<number> {
		return this.transact((records) => {
			let released = 0;
			for (const record of records)
				if (nativeRequestUnresolved(record) || nativeHoldPending(record)) {
					record.reset = true;
					// A used authorization is the retained retry's provenance, not permission to send again.
					if (!record.retryAuthorization?.requestId) delete record.retryAuthorization;
					released++;
				}
			return released;
		});
	}
	/**
	 * The user stopped this request before the provider received it. It is recorded as withheld,
	 * since nothing was sent, and released in the same write, so it never holds later input: the
	 * Stop is the user's decision. Its receipts stay, as `reset` keeps them.
	 */
	cancel(id: string): Promise<void> {
		return this.transact((records) => {
			const record = this.owned(records, id);
			if (record.payload || (record.outcome && record.outcome !== "withheld"))
				throw new FlowLedgerError("transition", "Native request outcome conflicts with retained evidence.");
			record.outcome = "withheld";
			record.reset = true;
			// A used authorization is the retained retry's provenance, not permission to send again.
			if (!record.retryAuthorization?.requestId) delete record.retryAuthorization;
		});
	}
	/** Only the host may supply source identities proven absent from the current context. */
	reconcileSources(claims: NativeSourceClaim[], reason: SourceReconciliation["reason"]): Promise<number> {
		if (
			!["compacted", "reset"].includes(reason) ||
			!Array.isArray(claims) ||
			claims.length > MAX_RETIRED_NATIVE_REQUESTS ||
			claims.some(
				(claim) =>
					!claim ||
					!identity(claim.operationId) ||
					(claim.prompt === undefined) === (claim.queue === undefined) ||
					(claim.prompt !== undefined &&
						(!claim.prompt ||
							![claim.prompt.inputIndex, claim.prompt.messageIndex].every(
								(value) => Number.isSafeInteger(value) && value >= 0,
							))) ||
					(claim.queue !== undefined &&
						(!claim.queue ||
							!identity(claim.queue.id) ||
							!Number.isSafeInteger(claim.queue.revision) ||
							claim.queue.revision < 1)),
			)
		)
			return Promise.reject(new FlowLedgerError("identity", "Invalid source reconciliation identity."));
		const keys = claims.map(sourceIdentity);
		return this.transact(
			(_records, _retired, reconciled) => {
				const previous = new Set(reconciled.map((item) => item.key));
				const added = [...new Set(keys)].filter((key) => !previous.has(key));
				reconciled.push(...added.map((key) => ({ key, reason })));
				return added.length;
			},
			{ sources: keys },
		);
	}
	reconciledSources(): Promise<ReadonlySet<string>> {
		return this.transact((_records, _retired, reconciled) => new Set(reconciled.map((item) => item.key)), {
			allSources: true,
		});
	}
	async sourceReconciled(source: NativeSourceClaim): Promise<boolean> {
		const key = sourceIdentity(source);
		return this.transact((_records, _retired, reconciled) => reconciled.some((item) => item.key === key), {
			sources: [key],
		});
	}

	begin(
		input: Omit<
			NativeRequest,
			| "ownerId"
			| "payload"
			| "withheldPayload"
			| "outcome"
			| "requiredSources"
			| "requiredProjections"
			| "retryOf"
			| "retryAuthorization"
			| "cancelledSources"
			| "cancelledProjections"
			| "failure"
		>,
		requireUnreceived = false,
		consumedClaims?: NativeSourceClaim[],
		/**
		 * A recovery hold refuses every later request until it is reconciled. Flow control off is the
		 * user's way out of the circuit, so the hold is recorded but not enforced while it is off.
		 */
		enforceRecovery = true,
	): Promise<void> {
		const claims = consumedClaims === undefined ? undefined : structuredClone(consumedClaims);
		const captured = {
			id: input.id,
			...(input.kind !== undefined ? { kind: input.kind } : {}),
			sourceHash: input.sourceHash,
			transformedHash: input.transformedHash,
			modelHash: input.modelHash,
			systemHash: input.systemHash,
			...(input.sourceCapture !== undefined ? { sourceCapture: structuredClone(input.sourceCapture) } : {}),
			...(input.projectionCapture !== undefined ? { projectionCapture: structuredClone(input.projectionCapture) } : {}),
			...(input.waitTokens?.length ? { waitTokens: [...new Set(input.waitTokens)] } : {}),
		};
		return this.transact(
			(records, retired, reconciled, cancelled) => {
				if (retired.includes(requestIdentity(captured.id)))
					throw new FlowLedgerError("stale", "Native request identity has been retired.");
				if (records.some((record) => record.id === captured.id))
					throw new FlowLedgerError("identity", "Native request ID is already retained.");
				if (enforceRecovery && this.requiresRecovery(records))
					throw new FlowLedgerError("busy", "Native request requires reconciliation before another request.");
				const received = new Set(
					records.flatMap((request) =>
						(request.sourceCapture?.members ?? [])
							.filter((source, offset) => nativeSourceDelivered(request, source.index, offset))
							.map(nativeSourceKey),
					),
				);
				if (requireUnreceived) {
					if (!claims || !captured.sourceCapture)
						throw new FlowLedgerError("identity", "Required native input has no consumption inventory.");
					{
						const capturedKeys = new Set(captured.sourceCapture.members.map(nativeSourceKey));
						const claimKeys = new Set(claims.map(nativeSourceKey));
						if (
							captured.sourceCapture.members.some((source) => !claimKeys.has(nativeSourceKey(source))) ||
							claims.some(
								(claim) =>
									!reconciled.some((item) => item.key === sourceIdentity(claim)) &&
									!received.has(nativeSourceKey(claim)) &&
									!cancelled.has(sourceIdentity(claim)) &&
									!capturedKeys.has(nativeSourceKey(claim)),
							)
						)
							throw new FlowLedgerError(
								"identity",
								"Consumed native input requires source reconciliation. Run /flow clear, then retry your message.",
							);
					}
				}
				const requiredSources = requireUnreceived
					? (captured.sourceCapture?.members
							.filter((source) => !received.has(nativeSourceKey(source)) && !cancelled.has(sourceIdentity(source)))
							.map((source) => source.index) ?? [])
					: undefined;
				const retry = records.find(
					(record) =>
						nativeHoldPending(record) &&
						!record.retryAuthorization?.requestId &&
						record.retryAuthorization?.ownerId === this.ownership.token,
				);
				if (retry && !requireUnreceived)
					throw new FlowLedgerError("identity", "Native retry requires input admission checks.");
				if (retry) {
					const capturedKeys = new Set(captured.sourceCapture?.members.map(nativeSourceKey));
					if (
						retry.sourceCapture?.members.some(
							(source) =>
								retry.requiredSources?.includes(source.index) &&
								!cancelled.has(sourceIdentity(source)) &&
								!capturedKeys.has(nativeSourceKey(source)),
						)
					)
						throw new FlowLedgerError("identity", "Native retry is missing held input.");
					retry.retryAuthorization = { ownerId: this.ownership.token, requestId: captured.id };
				}
				records.push({
					...captured,
					ownerId: this.ownership.token,
					...(requiredSources ? { requiredSources } : {}),
					...(captured.projectionCapture
						? {
								requiredProjections: captured.projectionCapture.members
									.filter((member) => member.message.role === "custom")
									.map((member) => member.index),
							}
						: {}),
					...(retry ? { retryOf: retry.id } : {}),
				});
				const bytes = Buffer.byteLength(JSON.stringify(records));
				if (bytes > MAX_NATIVE_REQUEST_BYTES - NATIVE_REQUEST_HEADROOM)
					throw new FlowLedgerError(
						"capacity",
						`Request history is full (${records.length} records, ${bytes} bytes). Run /flow clear, then retry.`,
					);
			},
			{
				requests: [captured.id],
				sources: [...(claims ?? []), ...(captured.sourceCapture?.members ?? [])].map(sourceIdentity),
			},
		);
	}
	private owned(records: NativeRequest[], id: string): NativeRequest {
		const record = records.find((item) => item.id === id);
		if (!record || record.ownerId !== this.ownership.token)
			throw new FlowLedgerError("stale", "Native request belongs to another attachment.");
		return record;
	}
	handoff(id: string, payload: NonNullable<NativeRequest["payload"]>): Promise<boolean> {
		const captured = structuredClone(payload);
		return this.transact((records, _retired, _reconciled, cancelled) => {
			const record = this.owned(records, id);
			if (record.payload || record.outcome)
				throw new FlowLedgerError("transition", "Native request already has a disposition.");
			// Both checks read model conversion, which is the checkpoint that decides what the provider
			// adapter received. A cancelled input must not have reached it, and required content must.
			if (
				record.sourceCapture?.members.some(
					(source, offset) =>
						cancelled.has(sourceIdentity(source)) && nativeSourceDelivered(record, source.index, offset),
				)
			)
				throw new FlowLedgerError("identity", "Cancelled native input reached the provider adapter.");
			const missingSource = record.requiredSources?.some((index) => !nativeSourceDelivered(record, index));
			const missingProjection = record.requiredProjections?.some((index) => !nativeProjectionDelivered(record, index));
			if (missingSource || missingProjection) {
				record.withheldPayload = captured;
				record.outcome = "withheld";
				return false;
			}
			record.payload = captured;
			return true;
		});
	}
	async finish(
		id: string,
		outcome: NonNullable<NativeRequest["outcome"]>,
		failure?: NativeRequestFailure,
	): Promise<void> {
		const captured = failure === undefined ? undefined : structuredClone(failure);
		if (captured) {
			validateFailure(captured);
			if (outcome !== "withheld")
				throw new FlowLedgerError("schema", "Failure diagnostic conflicts with request delivery.");
		}
		return this.transact((records) => {
			const record = this.owned(records, id);
			if (record.outcome && record.outcome !== outcome)
				throw new FlowLedgerError("transition", "Native request outcome conflicts with retained evidence.");
			record.outcome = outcome;
			if (captured && !record.failure) {
				record.failure = captured;
				// Optional diagnostics must not consume space needed to retain the terminal disposition.
				if (Buffer.byteLength(JSON.stringify(records)) > MAX_NATIVE_REQUEST_BYTES) delete record.failure;
			}
		});
	}
}
