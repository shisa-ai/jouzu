import { createHash, randomUUID } from "node:crypto";
import type { CreateAgentSessionOptions } from "@earendil-works/pi-coding-agent";
import { replayableContinuation, undispatchedRecord } from "./native-admission.js";
import type { FlowOwnership } from "./ownership.js";
import { FlowLedgerError, type FlowScope } from "./receipt-ledger.js";
import { BACKGROUND_CONTEXT, type Session, setValue, value, type Write } from "./scalar-storage.js";

type Submission = Parameters<NonNullable<CreateAgentSessionOptions["flowIngress"]>["submit"]>[0];
// Tagged containers preserve undefined positional arguments through the flow journal's JSONL codec.
type Encoded =
	| null
	| boolean
	| number
	| string
	| ["undefined"]
	| ["array", Encoded[]]
	| ["object", [string, Encoded][]];
export interface FlowAdmissionHold {
	phase: "submission" | "queue";
	reason: string;
	queue?: { id: string; revision: number };
}
interface RecordData {
	externalDigest?: string;
	cancellationReason?: "flow-suspended" | "unauthorized";
	unavailable?: "callback-ended";
	id: string;
	revision: number;
	status: "retained" | "cancelled";
	acceptedAt: number;
	holds?: FlowAdmissionHold[];
	digest: string;
	payload: Encoded;
	dispatch?: Omit<FlowSubmissionDispatch, "inputs"> & { inputs?: { payload: Encoded; digest: string }[] };
}
export interface FlowNativeInput {
	kind: "prompt" | "context" | "steer" | "followUp";
	args: unknown[];
	queue?: { id: string; revision: number };
}
export interface FlowNativeObserver {
	observe(input: FlowNativeInput): Promise<number>;
	completeWithoutInput(): void;
}
export interface FlowSubmissionDispatch {
	operationId: string;
	ownerId: string;
	phase: "started" | "returned" | "failed";
	noInput?: true;
	inputs?: FlowNativeInput[];
	queueCancellations?: { id: string; revision: number }[];
	contextCancellations?: { inputIndex: number; removed: boolean }[];
	queueClaims?: { id: string; revision: number; consumed: boolean }[];
	queueHistory?: FlowNativeQueueHistory[];
	promptHistory?: FlowNativePromptHistory[];
	promptClaims?: { inputIndex: number; messageIndex: number }[];
}
export interface FlowNativePromptHistory {
	inputIndex: number;
	messageIndex: number;
	entryId: string;
	entryHash: string;
}
export interface FlowNativeQueueHistory {
	id: string;
	revision: number;
	entryId: string;
	entryHash: string;
}
export const MAX_ARCHIVED_SUBMISSIONS = 16384;
export const MAX_ARCHIVED_SUBMISSION_BYTES = 64 * 1024 * 1024;
interface ArchivedSubmission {
	id: string;
	revision: number;
	/** Absent only for submissions archived before any dispatch; such entries stay addressable by id and position. */
	operationId?: string;
	bytes: number;
	contentHash: string;
}
interface State {
	version: 1;
	scope: FlowScope;
	revision: number;
	records: RecordData[];
	archived?: ArchivedSubmission[];
	orderIds?: string[];
	externalEpoch?: string;
	externalBudget?: { count: number; bytes: number };
	history?: { generation: number; next: number; active: { id: string; position: number }[] };
}
interface IndexedSubmission extends ArchivedSubmission {
	generation: number;
	position: number;
}
interface SubmissionHistory {
	byId(id: string): Promise<IndexedSubmission | undefined>;
	byOperation(id: string): Promise<IndexedSubmission | undefined>;
	archive(record: RecordData): void;
	positions: Map<string, number>;
}
export interface RetainedSubmission {
	externalDigest?: string;
	cancellationReason?: "flow-suspended" | "unauthorized";
	unavailable?: "callback-ended";
	id: string;
	revision: number;
	status: "retained" | "cancelled";
	acceptedAt: number;
	holds?: FlowAdmissionHold[];
	submission: Submission;
	dispatch?: FlowSubmissionDispatch;
}
/** Indexed evidence for one record, as recorded by the journal version that last wrote it. */
export interface FlowSubmissionMarker {
	revision: number;
	contentHash: string;
}
/**
 * Records one subscriber has already projected.
 *
 * It is opaque except for passing it back: the store compares its markers against the journal's own index,
 * so a cursor from another store instance, or from before a reset, is answered with a full snapshot rather
 * than a partial one.
 */
export interface FlowSubmissionCursor {
	/** Identity of the store instance that produced the cursor. */
	store: string;
	generation: number;
	revision: number;
	records: ReadonlyMap<string, FlowSubmissionMarker>;
	/** A projection failed; compare markers even if no newer write has committed. */
	retry?: true;
}
export interface FlowSubmissionUpdate {
	/** Committed position of this read; receipts order by it. */
	journal: { generation: number; revision: number };
	/** Records whose indexed evidence changed since the cursor, in journal order. */
	records: RetainedSubmission[];
	/** Marker set at `journal`, to pass back as the next cursor. */
	cursor: FlowSubmissionCursor;
}
/** Archived content a transaction loads before its update callback runs. */
type ArchivedSelection = boolean | ArchiveQuery | ChangedArchive;
interface ArchiveQuery {
	kind: "id" | "operation";
	ids: ReadonlySet<string>;
}
/** Change detection state the transaction fills while it compares indexed markers. */
interface ChangedArchive {
	kind: "changed";
	cursor?: FlowSubmissionCursor;
	/** Filled with the marker of every record at this journal version. */
	markers: Map<string, FlowSubmissionMarker>;
	/** Filled with the ids whose indexed marker differs from the cursor. */
	ids: Set<string>;
}
/** One observed input is settled when its consumption is claimed or its cancellation is receipt-confirmed. */
function settledInput(dispatch: FlowSubmissionDispatch, input: FlowNativeInput, inputIndex: number): boolean {
	if (input.queue) {
		const claim = (consumed: boolean) =>
			dispatch.queueClaims?.some(
				(item) => item.id === input.queue?.id && item.revision === input.queue.revision && item.consumed === consumed,
			);
		return (
			!!claim(true) ||
			(!!claim(false) &&
				!!dispatch.queueCancellations?.some(
					(cancelled) => cancelled.id === input.queue?.id && cancelled.revision === input.queue.revision,
				))
		);
	}
	const count = Array.isArray(input.args[0]) ? input.args[0].length : 1;
	if (
		!Array.from({ length: count }, (_, messageIndex) => messageIndex).some(
			(messageIndex) =>
				!dispatch.promptClaims?.some((claim) => claim.inputIndex === inputIndex && claim.messageIndex === messageIndex),
		)
	)
		return true;
	return (
		input.kind === "context" &&
		!!dispatch.contextCancellations?.some((item) => item.inputIndex === inputIndex && item.removed)
	);
}
interface SubmissionSettlement {
	status: RetainedSubmission["status"];
	holds?: FlowAdmissionHold[];
	dispatch?: FlowSubmissionDispatch;
}
/** Archival changes the quota, not the retained source or delivery evidence. */
export function fullyConsumedSubmission(record: SubmissionSettlement): boolean {
	const dispatch = record.dispatch;
	return (
		record.status === "retained" &&
		!record.holds?.length &&
		dispatch?.phase === "returned" &&
		!!(dispatch.noInput || dispatch.inputs?.length) &&
		!(dispatch.inputs ?? []).some((input, inputIndex) => !settledInput(dispatch, input, inputIndex))
	);
}
/** A terminal cancellation frees admission capacity once every observed input is settled. */
export function cancellationSettledSubmission(record: SubmissionSettlement): boolean {
	if (record.status !== "cancelled") return false;
	const dispatch = record.dispatch;
	if (!dispatch) return true;
	if (dispatch.phase === "started") return false;
	return !(dispatch.inputs ?? []).some((input, inputIndex) => !settledInput(dispatch, input, inputIndex));
}

type Header = Omit<State, "records"> & { recordIds: string[] };
const address = value<Header>("jouzu.flow.submissions", "v1");
const recordAddress = (id: string) => value<RecordData>("jouzu.flow.submission", id);
const historyAddress = (generation: number, kind: "id" | "operation" | "position", key: string | number) =>
	value<IndexedSubmission>(
		"jouzu.flow.submission-history",
		createHash("sha256")
			.update(JSON.stringify([generation, kind, key]))
			.digest("hex"),
	);
const digest = (payload: Encoded) => createHash("sha256").update(JSON.stringify(payload)).digest("hex");
const recordHash = (record: RecordData) => createHash("sha256").update(JSON.stringify(record)).digest("hex");
function historyPosition(positions: ReadonlyMap<string, number>, id: string): number {
	const position = positions.get(id);
	if (position === undefined) throw new FlowLedgerError("schema", "Submission history order is missing.");
	return position;
}
const identity = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 512;
const sameMarker = (left: FlowSubmissionMarker | undefined, right: FlowSubmissionMarker) =>
	left !== undefined && left.revision === right.revision && left.contentHash === right.contentHash;
/** A cursor is only compared against, never trusted, so reject shapes that could skip a record. */
function validCursor(cursor: FlowSubmissionCursor): boolean {
	return (
		!!cursor &&
		typeof cursor === "object" &&
		typeof cursor.store === "string" &&
		Number.isSafeInteger(cursor.generation) &&
		cursor.generation >= 0 &&
		Number.isSafeInteger(cursor.revision) &&
		cursor.revision >= 0 &&
		(cursor.retry === undefined || cursor.retry === true) &&
		cursor.records instanceof Map &&
		[...cursor.records].every(
			([id, marker]) =>
				identity(id) &&
				!!marker &&
				typeof marker === "object" &&
				Number.isSafeInteger(marker.revision) &&
				marker.revision >= 1 &&
				typeof marker.contentHash === "string" &&
				/^[a-f0-9]{64}$/.test(marker.contentHash),
		)
	);
}
/** Receipt-facing view of one record: the stored payload and its digest stay inside the store. */
function retainedSubmission(record: RecordData): RetainedSubmission {
	const { payload, digest: _digest, dispatch, ...rest } = record;
	return {
		...rest,
		...(dispatch ? { dispatch: retainedDispatch(dispatch) } : {}),
		submission: decode(payload) as Submission,
	};
}
/** Dispatch evidence without the encoded observation payloads. */
function retainedDispatch(dispatch: NonNullable<RecordData["dispatch"]>): FlowSubmissionDispatch {
	return {
		operationId: dispatch.operationId,
		ownerId: dispatch.ownerId,
		phase: dispatch.phase,
		...(dispatch.noInput ? { noInput: dispatch.noInput } : {}),
		...(dispatch.queueClaims ? { queueClaims: dispatch.queueClaims } : {}),
		...(dispatch.queueCancellations ? { queueCancellations: dispatch.queueCancellations } : {}),
		...(dispatch.contextCancellations ? { contextCancellations: dispatch.contextCancellations } : {}),
		...(dispatch.queueHistory ? { queueHistory: dispatch.queueHistory } : {}),
		...(dispatch.promptHistory ? { promptHistory: dispatch.promptHistory } : {}),
		...(dispatch.promptClaims ? { promptClaims: dispatch.promptClaims } : {}),
		...(dispatch.inputs ? { inputs: dispatch.inputs.map((input) => decode(input.payload) as FlowNativeInput) } : {}),
	};
}
function validateHold(hold: FlowAdmissionHold): void {
	if (
		!hold ||
		!["submission", "queue"].includes(hold.phase) ||
		typeof hold.reason !== "string" ||
		!hold.reason.trim() ||
		Buffer.byteLength(hold.reason) > 1024 ||
		(hold.phase === "submission"
			? hold.queue !== undefined
			: !hold.queue ||
				!identity(hold.queue.id) ||
				!Number.isSafeInteger(hold.queue.revision) ||
				hold.queue.revision < 1)
	)
		throw new FlowLedgerError("schema", "Invalid native admission hold.");
}
const holdKey = (hold: Pick<FlowAdmissionHold, "phase" | "queue">) =>
	JSON.stringify([hold.phase, hold.queue?.id, hold.queue?.revision]);

function validateNativeInput(input: FlowNativeInput): void {
	if (
		!input ||
		!["prompt", "context", "steer", "followUp"].includes(input.kind) ||
		!Array.isArray(input.args) ||
		(["prompt", "context"].includes(input.kind)
			? input.queue !== undefined
			: !input.queue ||
				!identity(input.queue.id) ||
				!Number.isSafeInteger(input.queue.revision) ||
				input.queue.revision < 1)
	)
		throw new FlowLedgerError("schema", "Invalid native input observation.");
}

function encode(input: unknown, ancestors = new Set<object>(), depth = 0): Encoded {
	if (depth > 64) throw new FlowLedgerError("capacity", "Flow submission nesting exceeds 64 levels.");
	if (input === undefined) return ["undefined"];
	if (input === null || typeof input === "string" || typeof input === "boolean") return input;
	if (typeof input === "number" && Number.isFinite(input) && !Object.is(input, -0)) return input;
	if (typeof input !== "object" || input === null || ancestors.has(input))
		throw new FlowLedgerError("schema", "Flow submission contains unsupported persistent data.");
	if (
		!Array.isArray(input) &&
		Object.getPrototypeOf(input) !== Object.prototype &&
		Object.getPrototypeOf(input) !== null
	)
		throw new FlowLedgerError("schema", "Flow submission requires plain persistent objects.");
	if (Object.getOwnPropertySymbols(input).length)
		throw new FlowLedgerError("schema", "Flow submission cannot persist symbol properties.");
	ancestors.add(input);
	try {
		if (Array.isArray(input)) return ["array", Array.from(input, (item) => encode(item, ancestors, depth + 1))];
		return [
			"object",
			Object.keys(input)
				.sort()
				.map((key) => [key, encode((input as Record<string, unknown>)[key], ancestors, depth + 1)]),
		];
	} finally {
		ancestors.delete(input);
	}
}
function decode(input: Encoded, depth = 0): unknown {
	if (depth > 64) throw new FlowLedgerError("schema", "Invalid stored submission nesting.");
	if (!Array.isArray(input)) {
		if (
			input === null ||
			typeof input === "string" ||
			typeof input === "boolean" ||
			(typeof input === "number" && Number.isFinite(input))
		)
			return input;
		throw new FlowLedgerError("schema", "Invalid stored submission value.");
	}
	if (input[0] === "undefined" && input.length === 1) return undefined;
	if (input.length !== 2 || !Array.isArray(input[1]))
		throw new FlowLedgerError("schema", "Invalid stored submission container.");
	if (input[0] === "array") return input[1].map((item) => decode(item, depth + 1));
	if (input[0] === "object") {
		const keys = new Set();
		return Object.fromEntries(
			input[1].map((pair) => {
				if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || keys.has(pair[0]))
					throw new FlowLedgerError("schema", "Invalid stored submission object.");
				keys.add(pair[0]);
				return [pair[0], decode(pair[1], depth + 1)];
			}),
		);
	}
	throw new FlowLedgerError("schema", "Unknown stored submission container.");
}
function validateSubmission(input: Submission, scope: FlowScope): void {
	if (
		input?.version !== 1 ||
		!identity(input.id) ||
		!["prompt", "steer", "followUp", "sendCustomMessage", "sendUserMessage"].includes(input.api) ||
		!Array.isArray(input.args) ||
		!input.origin ||
		!["host", "sdk", "extension"].includes(input.origin.kind) ||
		!identity(input.origin.id) ||
		(input.hostState !== undefined && (!input.hostState || typeof input.hostState.streaming !== "boolean")) ||
		!input.scope ||
		input.scope.sessionId !== scope.sessionId ||
		!identity(input.scope.attachmentId) ||
		(input.scope.leafId !== null && !identity(input.scope.leafId))
	)
		throw new FlowLedgerError("schema", "Invalid submission identity or session scope.");
	if (
		input.externalUser &&
		(input.externalUser.version !== 1 ||
			!identity(input.externalUser.adapterId) ||
			!identity(input.externalUser.messageId) ||
			input.origin.kind !== "extension" ||
			input.api !== "prompt")
	)
		throw new FlowLedgerError("schema", "Invalid external user-input provenance.");
	if (
		input.userCommand &&
		(!identity(input.userCommand.id) || !identity(input.userCommand.name) || !identity(input.userCommand.submissionId))
	)
		throw new FlowLedgerError("schema", "Invalid submission command identity.");
}

/** Durable opaque ingress only. Admission and executable queue ownership remain with the controller and Pi. */
export class FlowSubmissionStore {
	private initialized = false;
	/** Identifies cursors this instance produced; a replaced or reopened store answers in full. */
	private readonly instance = randomUUID();
	private readonly listeners = new Set<(version: { generation: number; revision: number }) => void>();
	subscribe(listener: (version: { generation: number; revision: number }) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	/** Stable for this journal lifetime; replacement or reset cannot reuse target authority. */
	externalTargetEpoch(): Promise<string> {
		return this.transact((state) => {
			const changed = state.externalEpoch === undefined;
			state.externalEpoch ??= randomUUID();
			return { changed, result: state.externalEpoch };
		});
	}
	journalVersion(): Promise<{ generation: number; revision: number }> {
		return this.transact((state) => ({
			changed: false,
			result: { generation: state.history?.generation ?? 0, revision: state.revision },
		}));
	}
	get scope(): Readonly<FlowScope> {
		return this.ownership.scope;
	}
	static async attach(
		session: Session,
		ownership: FlowOwnership,
		limits = { maxRecords: 1024, maxBytes: 4 * 1024 * 1024 },
	): Promise<FlowSubmissionStore> {
		const store = new FlowSubmissionStore(session, ownership, { ...limits });
		await store.transact(() => ({ changed: true, result: undefined }));
		store.initialized = true;
		return store;
	}
	private constructor(
		private readonly session: Session,
		private readonly ownership: FlowOwnership,
		private readonly limits = { maxRecords: 1024, maxBytes: 4 * 1024 * 1024 },
	) {
		for (const limit of Object.values(limits))
			if (!Number.isSafeInteger(limit) || limit < 1)
				throw new FlowLedgerError("capacity", "Invalid submission retention limit.");
	}
	// Scalar sequences identify immutable writes within this session, unlike submission revisions.
	// Retain only validation evidence, never mutable records or decoded user input.
	private validatedActive = new Set<number>();
	private readonly validatedArchive = new Map<number, { bytes: number; hash: string }>();
	private validate(state: State, unchanged?: (record: RecordData) => boolean): Map<string, string> {
		if (
			state?.version !== 1 ||
			state.scope?.sessionId !== this.ownership.scope.sessionId ||
			state.scope?.branchId !== this.ownership.scope.branchId ||
			!Number.isSafeInteger(state.revision) ||
			state.revision < 0 ||
			!Array.isArray(state.records)
		)
			throw new FlowLedgerError("schema", "Invalid retained submission state.");
		const receiptBytes = state.records.reduce(
			(bytes, record) =>
				record.externalDigest
					? bytes +
						Buffer.byteLength(JSON.stringify(record.dispatch ?? {})) +
						Buffer.byteLength(JSON.stringify(record.holds ?? []))
					: bytes,
			0,
		);
		// Reuse the capacity encoding as a detached comparison baseline for nested edits.
		const encoded = new Map<string, string>();
		let bytes = Buffer.byteLength(JSON.stringify({ ...state, records: [], archived: undefined, orderIds: undefined }));
		for (const record of state.records) {
			const text = JSON.stringify(record);
			bytes += Buffer.byteLength(text) + (encoded.size ? 1 : 0); // array separator
			encoded.set(record.id, text);
		}
		if (
			state.records.length > this.limits.maxRecords ||
			bytes - receiptBytes > this.limits.maxBytes ||
			receiptBytes > 64 * 1024 * 1024
		)
			throw new FlowLedgerError("capacity", "Submission retention limit reached; admission is held.");
		if (state.externalEpoch !== undefined && !/^[0-9a-f-]{36}$/.test(state.externalEpoch))
			throw new FlowLedgerError("schema", "Invalid external input target epoch.");
		const budget = state.externalBudget;
		if (
			budget &&
			(!Number.isSafeInteger(budget.count) ||
				budget.count < 0 ||
				budget.count > 16384 ||
				!Number.isSafeInteger(budget.bytes) ||
				budget.bytes < 0 ||
				budget.bytes > 64 * 1024 * 1024)
		)
			throw new FlowLedgerError("capacity", "Invalid external input lifetime budget.");
		for (const record of state.records) {
			if (record.externalDigest !== undefined && !/^[a-f0-9]{64}$/.test(record.externalDigest))
				throw new FlowLedgerError("schema", "Invalid external input digest.");
			if (
				record.cancellationReason !== undefined &&
				!["flow-suspended", "unauthorized"].includes(record.cancellationReason)
			)
				throw new FlowLedgerError("schema", "Invalid external input cancellation reason.");
		}
		const history = state.history;
		if (history !== undefined && (!history || typeof history !== "object"))
			throw new FlowLedgerError("schema", "Invalid submission history manifest.");
		if (
			history &&
			(state.archived !== undefined ||
				state.orderIds !== undefined ||
				!Number.isSafeInteger(history.generation) ||
				history.generation < 0 ||
				history.generation > state.revision ||
				!Number.isSafeInteger(history.next) ||
				history.next < 0 ||
				!Array.isArray(history.active) ||
				history.active.length !== state.records.length ||
				history.active.some((item) => !item || !identity(item.id)) ||
				new Set(history.active.map((item) => item.id)).size !== state.records.length ||
				new Set(history.active.map((item) => item.position)).size !== state.records.length ||
				history.active.some(
					(item) =>
						!encoded.has(item.id) ||
						!Number.isSafeInteger(item.position) ||
						item.position < 0 ||
						item.position >= history.next,
				))
		)
			throw new FlowLedgerError("schema", "Invalid submission history manifest.");
		const archived = state.archived === undefined ? [] : state.archived;
		if (
			!Array.isArray(archived) ||
			archived.length > MAX_ARCHIVED_SUBMISSIONS ||
			archived.some(
				(entry) =>
					!entry ||
					!identity(entry.id) ||
					!identity(entry.operationId) ||
					!Number.isSafeInteger(entry.revision) ||
					entry.revision < 1 ||
					!Number.isSafeInteger(entry.bytes) ||
					entry.bytes < 1 ||
					typeof entry.contentHash !== "string" ||
					!/^[a-f0-9]{64}$/.test(entry.contentHash),
			) ||
			new Set(archived.map((entry) => entry.id)).size !== archived.length ||
			new Set(archived.map((entry) => entry.operationId)).size !== archived.length ||
			Buffer.byteLength(JSON.stringify([archived, state.orderIds])) +
				archived.reduce((sum, entry) => sum + entry.bytes, 0) >
				MAX_ARCHIVED_SUBMISSION_BYTES
		)
			throw new FlowLedgerError("capacity", "Invalid submission archive or archive retention limit reached.");
		const allIds = [...archived.map((entry) => entry.id), ...state.records.map((record) => record?.id)];
		if (
			(archived.length && !state.orderIds) ||
			(state.orderIds !== undefined &&
				(!Array.isArray(state.orderIds) ||
					state.orderIds.length !== allIds.length ||
					new Set(state.orderIds).size !== allIds.length ||
					state.orderIds.some((id) => !allIds.includes(id))))
		)
			throw new FlowLedgerError("identity", "Invalid submission history order.");
		const ids = new Set(archived.map((entry) => entry.id));
		const operationIds = new Set(archived.map((entry) => entry.operationId));
		for (const record of state.records) {
			if (
				!record ||
				(record.unavailable !== undefined && record.unavailable !== "callback-ended") ||
				!identity(record.id) ||
				ids.has(record.id) ||
				!Number.isSafeInteger(record.revision) ||
				record.revision < 1 ||
				!["retained", "cancelled"].includes(record.status) ||
				!Number.isSafeInteger(record.acceptedAt) ||
				record.acceptedAt < 0
			)
				throw new FlowLedgerError("schema", "Invalid retained submission record.");
			ids.add(record.id);
			if (
				record.dispatch !== undefined &&
				(!record.dispatch ||
					!identity(record.dispatch.operationId) ||
					!identity(record.dispatch.ownerId) ||
					operationIds.has(record.dispatch.operationId) ||
					!["started", "returned", "failed"].includes(record.dispatch.phase))
			)
				throw new FlowLedgerError("schema", "Invalid retained dispatch state.");
			if (record.dispatch) operationIds.add(record.dispatch.operationId);
			// Membership, operation uniqueness and aggregate limits above apply even to unchanged records.
			if (unchanged?.(record)) continue;
			if (record.digest !== digest(record.payload))
				throw new FlowLedgerError("schema", "Invalid retained submission record.");
			const inputs = record.dispatch?.inputs;
			if (inputs !== undefined) {
				if (!Array.isArray(inputs) || inputs.length > 64)
					throw new FlowLedgerError("capacity", "Native input observation limit exceeded.");
				for (const input of inputs) {
					if (!input || input.digest !== digest(input.payload))
						throw new FlowLedgerError("identity", "Native input observation changed.");
					validateNativeInput(decode(input.payload) as FlowNativeInput);
				}
			}
			const submission = decode(record.payload) as Submission;
			if (Boolean(record.externalDigest) !== Boolean(submission.externalUser))
				throw new FlowLedgerError("schema", "External input metadata is incomplete.");
			const claims = record.dispatch?.queueClaims;
			if (claims !== undefined) {
				if (!Array.isArray(claims) || claims.length > 64)
					throw new FlowLedgerError("schema", "Invalid native queue claim receipts.");
				const claimed = new Set<string>();
				const consumedIds = new Set<string>();
				for (const claim of claims) {
					if (
						!claim ||
						!identity(claim.id) ||
						!Number.isSafeInteger(claim.revision) ||
						claim.revision < 1 ||
						typeof claim.consumed !== "boolean" ||
						claimed.has(JSON.stringify([claim.id, claim.revision])) ||
						(claim.consumed && consumedIds.has(claim.id)) ||
						(inputs ?? []).filter((input) => {
							const queue = (decode(input.payload) as FlowNativeInput).queue;
							return queue?.id === claim.id && queue.revision === claim.revision;
						}).length !== 1
					)
						throw new FlowLedgerError("identity", "Native queue receipt does not identify one observed input.");
					claimed.add(JSON.stringify([claim.id, claim.revision]));
					if (claim.consumed) consumedIds.add(claim.id);
				}
			}
			if (
				record.dispatch?.noInput !== undefined &&
				(record.dispatch.noInput !== true || record.dispatch.phase !== "returned" || inputs?.length)
			)
				throw new FlowLedgerError("schema", "Invalid input-free completion receipt.");
			const cancellations = record.dispatch?.queueCancellations;
			if (cancellations !== undefined) {
				if (
					!Array.isArray(cancellations) ||
					cancellations.length > 64 ||
					new Set(cancellations.map((item) => item?.id)).size !== cancellations.length
				)
					throw new FlowLedgerError("schema", "Invalid native queue cancellations.");
				for (const item of cancellations) {
					if (
						!item ||
						!identity(item.id) ||
						!Number.isSafeInteger(item.revision) ||
						item.revision < 1 ||
						!(inputs ?? []).some((entry) => {
							const input = decode(entry.payload) as FlowNativeInput;
							return input.queue?.id === item.id && input.queue.revision === item.revision;
						})
					)
						throw new FlowLedgerError("identity", "Queue cancellation does not identify retained input.");
				}
			}

			const contextCancellations = record.dispatch?.contextCancellations;
			if (contextCancellations !== undefined) {
				if (
					!Array.isArray(contextCancellations) ||
					contextCancellations.length > 64 ||
					new Set(contextCancellations.map((item) => item?.inputIndex)).size !== contextCancellations.length
				)
					throw new FlowLedgerError("schema", "Invalid deferred context cancellations.");
				for (const cancellation of contextCancellations) {
					const stored = inputs?.[cancellation?.inputIndex];
					if (
						!cancellation ||
						!Number.isSafeInteger(cancellation.inputIndex) ||
						cancellation.inputIndex < 0 ||
						typeof cancellation.removed !== "boolean" ||
						!stored ||
						(decode(stored.payload) as FlowNativeInput).kind !== "context" ||
						submission.api !== "sendCustomMessage" ||
						(submission.args[1] as { deliverAs?: string } | undefined)?.deliverAs !== "nextTurn" ||
						record.dispatch?.promptClaims?.some((claim) => claim.inputIndex === cancellation.inputIndex)
					)
						throw new FlowLedgerError(
							"identity",
							"Deferred cancellation does not identify unconsumed next-turn context.",
						);
				}
			}

			const history = record.dispatch?.queueHistory;
			if (history !== undefined) {
				if (!Array.isArray(history) || history.length > 64)
					throw new FlowLedgerError("schema", "Invalid native queue history receipts.");
				const queues = new Set<string>();
				const entries = new Set<string>();
				for (const receipt of history) {
					if (
						!receipt ||
						!identity(receipt.entryId) ||
						typeof receipt.entryHash !== "string" ||
						!/^[a-f0-9]{64}$/.test(receipt.entryHash) ||
						queues.has(receipt.id) ||
						entries.has(receipt.entryId) ||
						!claims?.some((claim) => claim.id === receipt.id && claim.revision === receipt.revision && claim.consumed)
					)
						throw new FlowLedgerError("identity", "Native history does not identify one consumed queue input.");
					queues.add(receipt.id);
					entries.add(receipt.entryId);
				}
			}
			for (const [prompts, isHistory] of [
				[record.dispatch?.promptClaims, false],
				[record.dispatch?.promptHistory, true],
			] as const) {
				if (prompts === undefined) continue;
				if (!Array.isArray(prompts) || prompts.length > 1024)
					throw new FlowLedgerError("capacity", "Native prompt history limit exceeded.");
				const positions = new Set<string>();
				const entries = new Set<string>();
				for (const receipt of prompts) {
					const stored = inputs?.[receipt?.inputIndex];
					const input = stored ? (decode(stored.payload) as FlowNativeInput) : undefined;
					const count = Array.isArray(input?.args[0]) ? input.args[0].length : 1;
					const key = `${receipt?.inputIndex}:${receipt?.messageIndex}`;
					if (
						!receipt ||
						!Number.isSafeInteger(receipt.inputIndex) ||
						receipt.inputIndex < 0 ||
						!input ||
						!["prompt", "context"].includes(input.kind) ||
						!Number.isSafeInteger(receipt.messageIndex) ||
						receipt.messageIndex < 0 ||
						receipt.messageIndex >= count ||
						positions.has(key) ||
						(isHistory &&
							(!("entryId" in receipt) ||
								!identity(receipt.entryId) ||
								!("entryHash" in receipt) ||
								typeof receipt.entryHash !== "string" ||
								!/^[a-f0-9]{64}$/.test(receipt.entryHash) ||
								entries.has(receipt.entryId as string) ||
								!record.dispatch?.promptClaims?.some(
									(claim) => claim.inputIndex === receipt.inputIndex && claim.messageIndex === receipt.messageIndex,
								)))
					)
						throw new FlowLedgerError("identity", "Native prompt history does not identify one observed message.");
					positions.add(key);
					if ("entryId" in receipt) entries.add(receipt.entryId as string);
				}
			}
			if (record.holds !== undefined) {
				if (!Array.isArray(record.holds) || record.holds.length > 65)
					throw new FlowLedgerError("capacity", "Native admission hold limit exceeded.");
				const keys = new Set<string>();
				for (const hold of record.holds) {
					validateHold(hold);
					const key = holdKey(hold);
					if (
						keys.has(key) ||
						(hold.queue &&
							!(inputs ?? []).some((item) => {
								const input = decode(item.payload) as FlowNativeInput;
								return input.queue?.id === hold.queue?.id && input.queue?.revision === hold.queue?.revision;
							}))
					)
						throw new FlowLedgerError("identity", "Admission hold does not identify one retained input.");
					keys.add(key);
				}
			}

			validateSubmission(submission, this.ownership.scope);
			if (submission.id !== record.id) throw new FlowLedgerError("identity", "Stored submission identity changed.");
		}
		return encoded;
	}
	private transact<T>(
		update: (
			state: State,
			archived: RecordData[],
			history: SubmissionHistory,
		) => { result: T; changed: boolean } | Promise<{ result: T; changed: boolean }>,
		includeArchived: ArchivedSelection = false,
		assertCurrent?: () => void,
		additionalWrites: readonly Write[] = [],
	): Promise<T> {
		return this.ownership.run(() =>
			this.session.mutate(async (mutation, context) => {
				const header = (await mutation.getValue(address, context))?.value;
				if (!header && this.initialized) throw new FlowLedgerError("schema", "Retained submission state is missing.");
				if (
					header &&
					(!Array.isArray(header.recordIds) ||
						header.recordIds.length > this.limits.maxRecords ||
						header.recordIds.some((id) => !identity(id)) ||
						new Set(header.recordIds).size !== header.recordIds.length)
				)
					throw new FlowLedgerError("schema", "Invalid submission manifest.");
				const sequences = new Set<number>();
				const unchanged = new Set<RecordData>();
				const records = await Promise.all(
					(header?.recordIds ?? []).map(async (id) => {
						const stored = await mutation.getValue(recordAddress(id), context);
						if (!stored?.value || stored.value.id !== id)
							throw new FlowLedgerError("schema", "Submission manifest has missing content.");
						sequences.add(stored.seq);
						if (this.validatedActive.has(stored.seq)) unchanged.add(stored.value);
						return stored.value;
					}),
				);
				const state: State = header
					? {
							version: header.version,
							scope: header.scope,
							revision: header.revision,
							records,
							...(header.archived !== undefined ? { archived: header.archived } : {}),
							...(header.orderIds !== undefined ? { orderIds: header.orderIds } : {}),
							...(header.externalEpoch !== undefined ? { externalEpoch: header.externalEpoch } : {}),
							...(header.externalBudget !== undefined ? { externalBudget: header.externalBudget } : {}),
							...(header.history !== undefined ? { history: header.history } : {}),
						}
					: { version: 1, scope: this.ownership.scope, revision: 0, records: [] };
				const previous = this.validate(state, (record) => unchanged.has(record));
				this.validatedActive = sequences;
				const writes: Write[] = [...additionalWrites];
				const load = async (entry: ArchivedSubmission) => {
					const stored = await mutation.getValue(recordAddress(entry.id), context);
					const record = stored?.value;
					if (
						!record ||
						record.id !== entry.id ||
						record.revision !== entry.revision ||
						record.dispatch?.operationId !== entry.operationId
					)
						throw new FlowLedgerError("identity", "Archived submission content is missing or changed.");
					const cached = this.validatedArchive.get(stored.seq);
					const evidence = cached ?? { bytes: Buffer.byteLength(JSON.stringify(record)), hash: recordHash(record) };
					if (evidence.bytes !== entry.bytes || evidence.hash !== entry.contentHash)
						throw new FlowLedgerError("identity", "Archived submission content is missing or changed.");
					if (!cached) {
						this.validate({ version: 1, scope: state.scope, revision: state.revision, records: [record] });
						if (this.validatedArchive.size >= this.limits.maxRecords) this.validatedArchive.clear();
						this.validatedArchive.set(stored.seq, evidence);
					}
					return record;
				};
				const staged = new Map<string, IndexedSubmission>();
				const stage = (entry: IndexedSubmission) => {
					const stageKey = (kind: "id" | "operation" | "position", key: string | number) => {
						const address = historyAddress(entry.generation, kind, key);
						staged.set(JSON.stringify([kind, key]), entry);
						writes.push(setValue(address, entry));
					};
					stageKey("id", entry.id);
					if (entry.operationId !== undefined) stageKey("operation", entry.operationId);
					stageKey("position", entry.position);
				};
				const migrating = !state.history;
				if (!state.history) {
					const order = state.orderIds ?? state.records.map((record) => record.id);
					const positions = new Map(order.map((id, position) => [id, position]));
					for (const entry of state.archived ?? []) {
						await load(entry);
						stage({ ...entry, generation: state.revision, position: historyPosition(positions, entry.id) });
					}
					state.history = {
						generation: state.revision,
						next: order.length,
						active: state.records.map((record) => ({ id: record.id, position: historyPosition(positions, record.id) })),
					};
					delete state.archived;
					delete state.orderIds;
				}
				const next = state.history.next;
				const generation = state.history.generation;
				const positions = new Map(state.history.active.map(({ id, position }) => [id, position]));
				const lookup = async (kind: "id" | "operation" | "position", key: string | number) => {
					const entry =
						staged.get(JSON.stringify([kind, key])) ??
						(await mutation.getValue(historyAddress(generation, kind, key), context))?.value;
					if (!entry) return undefined;
					if (
						entry.generation !== generation ||
						!identity(entry.id) ||
						(entry.operationId !== undefined && !identity(entry.operationId)) ||
						!Number.isSafeInteger(entry.position) ||
						entry.position < 0 ||
						entry.position >= next ||
						!Number.isSafeInteger(entry.revision) ||
						entry.revision < 1 ||
						!Number.isSafeInteger(entry.bytes) ||
						entry.bytes < 1 ||
						typeof entry.contentHash !== "string" ||
						!/^[a-f0-9]{64}$/.test(entry.contentHash) ||
						(kind === "id" ? entry.id : kind === "operation" ? entry.operationId : entry.position) !== key
					)
						throw new FlowLedgerError("identity", "Invalid submission history index.");
					positions.set(entry.id, entry.position);
					return entry;
				};
				const history: SubmissionHistory = {
					positions,
					byId: (id) => lookup("id", id),
					byOperation: (id) => lookup("operation", id),
					archive: (record) => {
						if (!positions.has(record.id))
							throw new FlowLedgerError("identity", "Archived submission has no dispatch or order identity.");
						// Archival may also record an explicit cancellation in this transaction.
						writes.push(setValue(recordAddress(record.id), record));
						stage({
							id: record.id,
							revision: record.revision,
							...(record.dispatch ? { operationId: record.dispatch.operationId } : {}),
							bytes: Buffer.byteLength(JSON.stringify(record)),
							contentHash: recordHash(record),
							generation,
							position: historyPosition(positions, record.id),
						});
					},
				};
				const archived: RecordData[] = [];
				if (includeArchived === true) {
					const activePositions = new Set(positions.values());
					for (let position = 0; position < state.history.next; position++) {
						if (activePositions.has(position)) continue;
						const entry = await lookup("position", position);
						if (!entry) throw new FlowLedgerError("identity", "Submission history entry is missing.");
						archived.push(await load(entry));
					}
				} else if (includeArchived && includeArchived.kind === "changed") {
					// Index metadata decides what is loaded. Archived content is read only for an entry the caller
					// has not already seen at this revision and content hash, so an unrelated write cannot decode
					// the archived journal again.
					const { cursor, markers, ids } = includeArchived;
					const current =
						cursor !== undefined && cursor.store === this.instance && cursor.generation === generation
							? cursor
							: undefined;
					if (current?.revision !== state.revision || current?.retry) {
						for (const record of state.records) {
							const marker = { revision: record.revision, contentHash: recordHash(record) };
							markers.set(record.id, marker);
							if (!current || !sameMarker(current.records.get(record.id), marker)) ids.add(record.id);
						}
						const activePositions = new Set(positions.values());
						for (let position = 0; position < state.history.next; position++) {
							if (activePositions.has(position)) continue;
							const entry = await lookup("position", position);
							if (!entry) throw new FlowLedgerError("identity", "Submission history entry is missing.");
							const marker = { revision: entry.revision, contentHash: entry.contentHash };
							markers.set(entry.id, marker);
							if (current && sameMarker(current.records.get(entry.id), marker)) continue;
							ids.add(entry.id);
							archived.push(await load(entry));
						}
					}
				} else if (includeArchived) {
					for (const id of includeArchived.ids) {
						const entry = await lookup(includeArchived.kind, id);
						if (entry) archived.push(await load(entry));
					}
				}
				const { result, changed } = await update(state, archived, history);
				if (changed || migrating) {
					state.revision++;
					const metadata = state.history;
					if (!metadata) throw new FlowLedgerError("schema", "Submission history manifest is missing.");
					metadata.active = state.records.map((record) => {
						const position = positions.get(record.id) ?? metadata.next++;
						return { id: record.id, position };
					});
					const current = this.validate(state);
					const { records: updated, ...header } = state;
					writes.push(setValue(address, { ...header, recordIds: updated.map((record) => record.id) }));
					for (const record of updated)
						if (previous.get(record.id) !== current.get(record.id))
							writes.push(setValue(recordAddress(record.id), record));
					assertCurrent?.();
					await mutation.commit(writes, context);
					const version = { generation: metadata.generation, revision: state.revision };
					queueMicrotask(() => {
						for (const listener of this.listeners) {
							try {
								listener({ ...version });
							} catch {
								/* Observers cannot fail a committed write. */
							}
						}
					});
				}
				return result;
			}, BACKGROUND_CONTEXT),
		);
	}
	retain(
		submission: Submission,
	): Promise<{ id: string; revision: number; status: "retained" | "cancelled"; duplicate: boolean }> {
		validateSubmission(submission, this.ownership.scope);
		const id = submission.id;
		const payload = encode(submission);
		const hash = digest(payload);
		return this.transact(async (state, _archived, history) => {
			if (await history.byId(id))
				throw new FlowLedgerError("stale", "Submission has been archived and cannot be replayed.");
			const previous = state.records.find((record) => record.id === id);
			if (previous && previous.digest !== hash)
				throw new FlowLedgerError("identity", "Submission identity was reused with different content.");
			const record = previous ?? {
				id,
				revision: 1,
				status: "retained" as const,
				acceptedAt: Date.now(),
				digest: hash,
				payload,
			};
			if (!previous) state.records.push(record);
			return {
				changed: !previous,
				result: { id: record.id, revision: record.revision, status: record.status, duplicate: !!previous },
			};
		});
	}
	/** Retain or reattach only an external record that has never acquired dispatch intent. */
	retainExternal(
		submission: Submission,
		normalizedDigest: string,
		expectedEpoch: string,
	): Promise<{ id: string; revision: number; reattached: boolean }> {
		validateSubmission(submission, this.scope);
		if (!submission.externalUser || !/^[a-f0-9]{64}$/.test(normalizedDigest))
			return Promise.reject(new FlowLedgerError("schema", "External input requires verified identity."));
		if (!/^[0-9a-f-]{36}$/.test(expectedEpoch))
			return Promise.reject(new FlowLedgerError("schema", "External input requires a target epoch."));
		const payload = encode(submission);
		return this.transact<{ id: string; revision: number; reattached: boolean }>(async (state, _archived, history) => {
			// Destructive reset rotates the epoch outside this transaction. The caller validated its target
			// against the epoch it read, so retaining under any other epoch would put input authorized for
			// the previous target into the new journal lifetime.
			if (state.externalEpoch !== expectedEpoch)
				throw new FlowLedgerError("stale", "External input target changed before retention.");
			if (await history.byId(submission.id))
				throw new FlowLedgerError("stale", "Archived external input is lookup-only.");
			const previous = state.records.find((record) => record.id === submission.id);
			if (previous) {
				if (previous.externalDigest !== normalizedDigest)
					throw new FlowLedgerError("identity", "External input ID has different content.");
				if (previous.status !== "retained" || previous.dispatch || previous.unavailable !== "callback-ended")
					throw new FlowLedgerError("stale", "External input cannot be reattached.");
				previous.payload = payload;
				previous.digest = digest(payload);
				previous.revision++;
				delete previous.unavailable;
				delete previous.holds;
				return { changed: true, result: { id: previous.id, revision: previous.revision, reattached: true } };
			}
			const budget = state.externalBudget ?? { count: 0, bytes: 0 };
			const bytes = Buffer.byteLength(JSON.stringify(payload));
			if (budget.count >= 16384 || budget.bytes + bytes > 64 * 1024 * 1024)
				throw new FlowLedgerError("capacity", "External input lifetime capacity reached.");
			state.externalBudget = { count: budget.count + 1, bytes: budget.bytes + bytes };
			state.records.push({
				id: submission.id,
				revision: 1,
				status: "retained",
				acceptedAt: Date.now(),
				payload,
				digest: digest(payload),
				externalDigest: normalizedDigest,
			});
			return { changed: true, result: { id: submission.id, revision: 1, reattached: false } };
		});
	}
	cancelExternal(id: string, reason: "flow-suspended" | "unauthorized"): Promise<boolean> {
		return this.transact((state) => {
			const record = state.records.find((item) => item.id === id);
			if (!record?.externalDigest || record.dispatch || record.status !== "retained")
				return { changed: false, result: false };
			record.status = "cancelled";
			record.cancellationReason = reason;
			record.revision++;
			return { changed: true, result: true };
		});
	}
	/** Replace one bounded diagnostic. Clearing it never grants dispatch or replay permission. */
	recordAdmission(
		id: string,
		revision: number,
		target: Pick<FlowAdmissionHold, "phase" | "queue">,
		reason?: string,
	): Promise<boolean> {
		const captured = structuredClone({ ...target, reason: reason ?? "Admission revalidated." });
		validateHold(captured);
		return this.transact((state) => {
			const record = state.records.find((record) => record.id === id);
			if (!record || record.revision !== revision || record.status !== "retained")
				return { changed: false, result: false };
			if (captured.queue && (!record.dispatch || record.dispatch.ownerId !== this.ownership.token))
				throw new FlowLedgerError("stale", "Queue admission belongs to another attachment.");
			const holds = record.holds ?? [];
			const index = holds.findIndex((hold) => holdKey(hold) === holdKey(captured));
			if (reason === undefined) {
				if (index < 0) return { changed: false, result: true };
				holds.splice(index, 1);
			} else {
				if (index >= 0 && holds[index].reason === reason) return { changed: false, result: true };
				if (index < 0) holds.push(captured);
				else holds[index] = captured;
			}
			if (holds.length) record.holds = holds;
			else delete record.holds;
			return { changed: true, result: true };
		});
	}

	snapshot(includeArchived = true): Promise<RetainedSubmission[]> {
		return this.readRecords(includeArchived);
	}

	/** Read consumption evidence only for the requested operation identities. */
	forOperations(operationIds: readonly string[]): Promise<RetainedSubmission[]> {
		if (!Array.isArray(operationIds) || operationIds.some((id) => !identity(id)))
			return Promise.reject(new FlowLedgerError("identity", "Invalid submission operation query."));
		return this.readRecords({ kind: "operation", ids: new Set(operationIds) });
	}

	forIds(ids: readonly string[]): Promise<RetainedSubmission[]> {
		if (!Array.isArray(ids) || ids.some((id) => !identity(id)))
			return Promise.reject(new FlowLedgerError("identity", "Invalid submission identity query."));
		return this.readRecords({ kind: "id", ids: new Set(ids) });
	}

	private async readRecords(
		includeArchived: boolean | { kind: "id" | "operation"; ids: ReadonlySet<string> },
	): Promise<RetainedSubmission[]> {
		return (await this.readRecordsVersioned(includeArchived)).records;
	}

	/** Snapshot data and ordering come from the same journal transaction. */
	snapshotVersioned(ids?: readonly string[]) {
		if (ids && (ids.length > 16384 || ids.some((id) => !identity(id))))
			throw new FlowLedgerError("identity", "Invalid receipt snapshot query.");
		return this.readRecordsVersioned(ids ? { kind: "id", ids: new Set(ids) } : true);
	}
	/**
	 * Changed records since `cursor`, with the marker set that supersedes it.
	 *
	 * The first call for a journal generation, or a cursor from another store instance, reports every
	 * retained and archived record. Afterwards the transaction compares indexed markers before it decodes
	 * anything: an active record is compared from the content it already reads, and an archived record is
	 * loaded only when its history index entry (revision and content hash) differs from the cursor. Records
	 * keep journal order, and the cursor and records describe one committed version.
	 */
	snapshotChanged(cursor?: FlowSubmissionCursor): Promise<FlowSubmissionUpdate> {
		if (cursor !== undefined && !validCursor(cursor))
			throw new FlowLedgerError("identity", "Invalid receipt subscription cursor.");
		const markers = new Map<string, FlowSubmissionMarker>();
		const ids = new Set<string>();
		return this.transact<FlowSubmissionUpdate>(
			(state, archived, history) => {
				const generation = state.history?.generation ?? 0;
				const journal = { generation, revision: state.revision };
				// Nothing committed since this cursor, so no record can have changed.
				if (
					markers.size === 0 &&
					ids.size === 0 &&
					cursor !== undefined &&
					cursor.store === this.instance &&
					cursor.generation === generation &&
					cursor.revision === state.revision &&
					!cursor.retry
				)
					return { changed: false, result: { journal, records: [], cursor } };
				return {
					changed: false,
					result: {
						journal,
						records: [...state.records, ...archived]
							.filter((record) => ids.has(record.id))
							.sort((a, b) => historyPosition(history.positions, a.id) - historyPosition(history.positions, b.id))
							.map(retainedSubmission),
						cursor: { store: this.instance, generation, revision: state.revision, records: markers },
					},
				};
			},
			{ kind: "changed", cursor, markers, ids },
		);
	}
	private readRecordsVersioned(
		includeArchived: boolean | { kind: "id" | "operation"; ids: ReadonlySet<string> },
	): Promise<{ records: RetainedSubmission[]; journal: { generation: number; revision: number } }> {
		return this.transact(
			(state, archived, history) => ({
				changed: false,
				result: {
					journal: { generation: state.history?.generation ?? 0, revision: state.revision },
					records: [...state.records, ...archived]
						.filter(
							(record) =>
								typeof includeArchived === "boolean" ||
								(includeArchived.kind === "id"
									? includeArchived.ids.has(record.id)
									: !!record.dispatch && includeArchived.ids.has(record.dispatch.operationId)),
						)
						.sort((a, b) => historyPosition(history.positions, a.id) - historyPosition(history.positions, b.id))
						.map(retainedSubmission),
				},
			}),
			includeArchived,
		);
	}
	/** Reset keeps old bodies outside the current generation. Only consult them for legacy reset recovery. */
	async discardedOperations(operations: Set<string>): Promise<Set<string>> {
		if (!operations.size || !(await this.journalVersion()).generation) return new Set();
		const missing = new Set(operations);
		for (const record of await this.forOperations([...operations])) {
			if (record.dispatch) missing.delete(record.dispatch.operationId);
		}
		if (!missing.size) return new Set();
		return this.ownership.run(async () => {
			const discarded = new Set<string>();
			for (const { value: record, address } of await this.session.scanValues(recordAddress(""), BACKGROUND_CONTEXT)) {
				const operation = record.dispatch?.operationId;
				if (operation && missing.has(operation) && record.id === address.key) discarded.add(operation);
			}
			return discarded;
		});
	}
	reset(requestWrites: readonly Write[] = []): Promise<void> {
		return this.transact(
			(state) => {
				state.records = [];
				delete state.externalBudget;
				state.externalEpoch = randomUUID();
				state.history = { generation: state.revision + 1, next: 0, active: [] };
				return { changed: true, result: undefined };
			},
			false,
			undefined,
			requestWrites,
		);
	}
	/**
	 * A callback that ended before this record acquired any dispatch intent. `undispatchedRecord` also
	 * covers a failed dispatch, which is not proof for external input that nothing reached the host, so
	 * the reattachment marker is reserved for a record that never had dispatch intent at all.
	 */
	private endedCallback(record: RecordData): boolean {
		return record.externalDigest ? !record.dispatch : undispatchedRecord(record);
	}
	/**
	 * A new attachment cannot execute callbacks from a prior session lifetime. Keep their input inspectable.
	 *
	 * An undispatched continuation is the exception: it carries no callback, and the work it continues is
	 * still open, so it stays retained for the attachment that takes over to issue again. Marking it
	 * unavailable would drop it, and nothing else re-issues a continuation the session already accepted.
	 */
	recoverCallbacks(): Promise<number> {
		return this.transact((state) => {
			let count = 0;
			for (const record of state.records)
				if (
					record.status === "retained" &&
					!record.unavailable &&
					!replayableContinuation(decode(record.payload) as Submission) &&
					this.endedCallback(record)
				) {
					record.unavailable = "callback-ended";
					count++;
				}
			return { changed: count > 0, result: count };
		});
	}

	/** Retire a revoked callback without treating any native input it produced as undelivered. */
	endCallback(id: string, revision: number): Promise<void> {
		return this.transact((state) => {
			const record = state.records.find((record) => record.id === id);
			if (!record || record.revision !== revision)
				throw new FlowLedgerError("stale", "Submission callback revision changed.");
			if (record.unavailable || record.status !== "retained" || !this.endedCallback(record))
				return { changed: false, result: undefined };
			record.unavailable = "callback-ended";
			return { changed: true, result: undefined };
		});
	}

	/** At an idle reset, discard interrupted input without claiming delivery or losing its history. */
	discardInterrupted(): Promise<number> {
		return this.transact((state, _archived, history) => {
			const selected = state.records.filter(
				(record) => record.dispatch?.phase === "started" && !record.dispatch.inputs?.length,
			);
			for (const record of selected) {
				if (record.status !== "cancelled") {
					record.status = "cancelled";
					record.revision++;
				}
				history.archive(record);
			}
			state.records = state.records.filter((record) => !selected.includes(record));
			return { changed: selected.length > 0, result: selected.length };
		});
	}

	/** Free admission capacity after settlement, including extension-origin sends. */
	async archiveCompleted(): Promise<number> {
		const selected = (await this.snapshot(false)).filter(
			(record) => fullyConsumedSubmission(record) || cancellationSettledSubmission(record),
		);
		return this.archiveHandled(selected.map(({ id, revision }) => ({ id, revision })));
	}

	/** Freeze handled submissions outside the active admission quota without discarding source receipts. */
	archiveHandled(selected: readonly { id: string; revision: number }[], assertCurrent?: () => void): Promise<number> {
		const captured = structuredClone(selected);
		if (
			!Array.isArray(captured) ||
			captured.length > this.limits.maxRecords ||
			new Set(captured.map((item) => item?.id)).size !== captured.length
		)
			return Promise.reject(new FlowLedgerError("identity", "Invalid submission archive selection."));
		return this.transact(
			async (state, _archived, history) => {
				assertCurrent?.();
				const prior = new Map<string, IndexedSubmission>();
				for (const item of captured) {
					if (!item || !identity(item.id) || !Number.isSafeInteger(item.revision) || item.revision < 1)
						throw new FlowLedgerError("identity", "Invalid submission archive identity.");
					const entry = await history.byId(item.id);
					if (entry) prior.set(item.id, entry);
				}
				const records = captured.flatMap((item) => {
					if (!item || !identity(item.id) || !Number.isSafeInteger(item.revision) || item.revision < 1)
						throw new FlowLedgerError("identity", "Invalid submission archive identity.");
					if (prior.get(item.id)?.revision === item.revision) return [];
					const record = state.records.find((record) => record.id === item.id && record.revision === item.revision);
					const dispatch = record?.dispatch;
					const settlement: SubmissionSettlement | undefined = record
						? {
								status: record.status,
								holds: record.holds,
								dispatch: dispatch
									? {
											...dispatch,
											inputs: dispatch.inputs?.map((entry) => decode(entry.payload) as FlowNativeInput),
										}
									: undefined,
							}
						: undefined;
					if (
						!record ||
						!settlement ||
						(!fullyConsumedSubmission(settlement) && !cancellationSettledSubmission(settlement))
					)
						throw new FlowLedgerError("busy", "Only settled submissions can be archived.");
					return [record];
				});
				if (!records.length) return { changed: false, result: 0 };
				for (const record of records) history.archive(record);
				state.records = state.records.filter((record) => !records.includes(record));
				return { changed: true, result: records.length };
			},
			false,
			assertCurrent,
		);
	}

	/** Persist cancellation intent before removing the native queue item. */
	cancelQueue(operationId: string, queue: { id: string; revision: number }): Promise<void> {
		const captured = { ...queue };
		return this.transact((state) => {
			const dispatch = state.records.find((record) => record.dispatch?.operationId === operationId)?.dispatch;
			if (!dispatch || dispatch.ownerId !== this.ownership.token)
				throw new FlowLedgerError("stale", "Queue cancellation belongs to another attachment.");
			if (dispatch.queueClaims?.some((claim) => claim.id === captured.id && claim.consumed))
				throw new FlowLedgerError("transition", "Consumed queue input requires request cancellation.");
			const previous = dispatch.queueCancellations?.find((item) => item.id === captured.id);
			if (previous) {
				if (previous.revision !== captured.revision)
					throw new FlowLedgerError("stale", "Queue cancellation revision changed.");
				return { changed: false, result: undefined };
			}
			dispatch.queueCancellations ??= [];
			dispatch.queueCancellations.push(captured);
			return { changed: true, result: undefined };
		});
	}

	/** Retain cancellation intent before native removal. Confirmation requires that retained intent. */
	cancelContext(operationId: string, inputIndex: number): Promise<void> {
		return this.contextCancellation(operationId, inputIndex, false);
	}
	confirmContextCancellation(operationId: string, inputIndex: number): Promise<void> {
		return this.contextCancellation(operationId, inputIndex, true);
	}
	private contextCancellation(operationId: string, inputIndex: number, removed: boolean): Promise<void> {
		return this.transact((state) => {
			const dispatch = state.records.find((record) => record.dispatch?.operationId === operationId)?.dispatch;
			if (!dispatch || dispatch.ownerId !== this.ownership.token)
				throw new FlowLedgerError("stale", "Deferred cancellation belongs to another attachment.");
			if (dispatch.promptClaims?.some((claim) => claim.inputIndex === inputIndex))
				throw new FlowLedgerError("transition", "Consumed context requires request cancellation.");
			const previous = dispatch.contextCancellations?.find((item) => item.inputIndex === inputIndex);
			if (removed && !previous)
				throw new FlowLedgerError("transition", "Deferred cancellation has no retained intent.");
			if (previous) {
				if (!removed || previous.removed) return { changed: false, result: undefined };
				previous.removed = true;
			} else {
				dispatch.contextCancellations ??= [];
				dispatch.contextCancellations.push({ inputIndex, removed: false });
			}
			return { changed: true, result: undefined };
		});
	}

	/** Record a host's exact post-removal queue receipt; absence or return alone is never consumption proof. */
	recordQueueClaim(operationId: string, queue: { id: string; revision: number }, consumed: boolean): Promise<void> {
		const receipt = { ...queue, consumed };
		return this.transact((state) => {
			const dispatch = state.records.find((record) => record.dispatch?.operationId === operationId)?.dispatch;
			if (!dispatch || dispatch.ownerId !== this.ownership.token)
				throw new FlowLedgerError("stale", "Native queue receipt belongs to another attachment.");
			const previous = dispatch.queueClaims?.find(
				(claim) => claim.id === receipt.id && claim.revision === receipt.revision,
			);
			if (previous) {
				if (previous.revision !== receipt.revision || previous.consumed !== receipt.consumed)
					throw new FlowLedgerError("identity", "Native queue consumption receipt conflicts with retained evidence.");
				return { changed: false, result: undefined };
			}
			dispatch.queueClaims ??= [];
			dispatch.queueClaims.push(receipt);
			return { changed: true, result: undefined };
		});
	}
	/** Bind a newer live queue revision; the superseded revision remains explicitly unconsumed. */
	recordQueueEdit(
		operationId: string,
		previous: { id: string; revision: number },
		input: FlowNativeInput,
	): Promise<void> {
		const prior = { ...previous };
		validateNativeInput(input);
		const captured = structuredClone(input);
		const queue = captured.queue;
		if (
			!Number.isSafeInteger(prior.revision) ||
			prior.revision < 1 ||
			!queue ||
			queue.id !== prior.id ||
			queue.revision <= prior.revision
		)
			return Promise.reject(new FlowLedgerError("identity", "Native edit must advance the same queue identity."));
		const payload = encode(captured),
			hash = digest(payload);
		return this.transact((state) => {
			const record = state.records.find((record) => record.dispatch?.operationId === operationId);
			const dispatch = record?.dispatch;
			if (record?.status !== "retained" || !dispatch || dispatch.ownerId !== this.ownership.token)
				throw new FlowLedgerError("stale", "Native edit belongs to another or cancelled dispatch.");
			if (dispatch.queueCancellations?.some((item) => item.id === queue.id))
				throw new FlowLedgerError("transition", "Cancelled queue input cannot be edited.");
			const inputs = dispatch.inputs ?? [];
			const revisions = inputs
				.map((item) => ({ item, input: decode(item.payload) as FlowNativeInput }))
				.filter(({ input }) => input.queue?.id === queue.id);
			if (dispatch.queueClaims?.some((claim) => claim.id === queue.id && claim.consumed))
				throw new FlowLedgerError("transition", "Consumed native input cannot be edited.");
			const existing = revisions.find(({ input }) => input.queue?.revision === queue.revision);
			if (existing) {
				if (existing.item.digest !== hash)
					throw new FlowLedgerError("identity", "Native edit revision has different content.");
				return { changed: false, result: undefined };
			}
			const old = revisions.find(({ input }) => input.queue?.revision === prior.revision);
			if (
				!old ||
				old.input.kind !== captured.kind ||
				revisions.some(({ input }) => (input.queue?.revision ?? 0) > prior.revision)
			)
				throw new FlowLedgerError("stale", "Native edit does not follow the retained queue revision.");
			dispatch.queueClaims ??= [];
			if (!dispatch.queueClaims.some((claim) => claim.id === prior.id && claim.revision === prior.revision))
				dispatch.queueClaims.push({ ...prior, consumed: false });
			dispatch.inputs ??= [];
			dispatch.inputs.push({ payload, digest: hash });
			return { changed: true, result: undefined };
		});
	}
	/** Retain a verified native transcript entry separately from final provider inclusion. */
	recordQueueHistory(operationId: string, input: FlowNativeQueueHistory): Promise<void> {
		const receipt = { ...input };
		return this.transact((state) => {
			const dispatch = state.records.find((record) => record.dispatch?.operationId === operationId)?.dispatch;
			if (!dispatch || dispatch.ownerId !== this.ownership.token)
				throw new FlowLedgerError("stale", "Native history receipt belongs to another attachment.");
			const previous = dispatch.queueHistory?.find((item) => item.id === receipt.id);
			if (previous) {
				if (
					previous.revision !== receipt.revision ||
					previous.entryId !== receipt.entryId ||
					previous.entryHash !== receipt.entryHash
				)
					throw new FlowLedgerError("identity", "Native history receipt conflicts with retained evidence.");
				return { changed: false, result: undefined };
			}
			dispatch.queueHistory ??= [];
			dispatch.queueHistory.push(receipt);
			return { changed: true, result: undefined };
		});
	}
	recordPromptClaim(operationId: string, input: { inputIndex: number; messageIndex: number }): Promise<void> {
		const receipt = { inputIndex: input.inputIndex, messageIndex: input.messageIndex };
		return this.transact((state) => {
			const dispatch = state.records.find((record) => record.dispatch?.operationId === operationId)?.dispatch;
			if (!dispatch || dispatch.ownerId !== this.ownership.token)
				throw new FlowLedgerError("stale", "Native prompt claim belongs to another attachment.");
			if (dispatch.contextCancellations?.some((item) => item.inputIndex === receipt.inputIndex))
				throw new FlowLedgerError("transition", "Deferred context has a retained cancellation.");
			if (
				dispatch.promptClaims?.some(
					(item) => item.inputIndex === receipt.inputIndex && item.messageIndex === receipt.messageIndex,
				)
			)
				return { changed: false, result: undefined };
			dispatch.promptClaims ??= [];
			dispatch.promptClaims.push(receipt);
			return { changed: true, result: undefined };
		});
	}
	recordPromptHistory(operationId: string, input: FlowNativePromptHistory): Promise<void> {
		const receipt = { ...input };
		return this.transact((state) => {
			const dispatch = state.records.find((record) => record.dispatch?.operationId === operationId)?.dispatch;
			if (!dispatch || dispatch.ownerId !== this.ownership.token)
				throw new FlowLedgerError("stale", "Native prompt history belongs to another attachment.");
			const previous = dispatch.promptHistory?.find(
				(item) => item.inputIndex === receipt.inputIndex && item.messageIndex === receipt.messageIndex,
			);
			if (previous) {
				if (previous.entryId !== receipt.entryId || previous.entryHash !== receipt.entryHash)
					throw new FlowLedgerError("identity", "Native prompt history conflicts with retained evidence.");
				return { changed: false, result: undefined };
			}
			dispatch.promptHistory ??= [];
			dispatch.promptHistory.push(receipt);
			return { changed: true, result: undefined };
		});
	}
	/** Persist native-operation intent before executing once. Return is not a delivery or completion receipt. */
	dispatch<T>(
		id: string,
		revision: number,
		operationId: string,
		run: (observer: FlowNativeObserver, submission: Submission) => Promise<T>,
	): Promise<T> {
		if (!identity(operationId)) return Promise.reject(new FlowLedgerError("identity", "Invalid native operation ID."));
		return this.ownership.run(async () => {
			const submission = await this.transact(async (state, _archived, history) => {
				const record = state.records.find((item) => item.id === id);
				if (!record || record.revision !== revision || record.status !== "retained")
					throw new FlowLedgerError("stale", "Submission changed before native dispatch.");
				// A runtime retirement ends the callback that would have run this input. It writes no dispatch
				// intent, so it does not change the revision a release captured; refusing here is what keeps a
				// parked release from acquiring intent for a callback the host already reports as ended.
				if (record.unavailable)
					throw new FlowLedgerError("transition", "Submission callback ended before native dispatch.");
				if (record.dispatch)
					throw new FlowLedgerError("transition", "Submission already has a native dispatch intent.");
				if (
					state.records.some((item) => item.dispatch?.operationId === operationId) ||
					(await history.byOperation(operationId))
				)
					throw new FlowLedgerError("identity", "Native operation ID is already assigned.");
				record.dispatch = { operationId, ownerId: this.ownership.token, phase: "started" };
				return { changed: true, result: decode(record.payload) as Submission };
			});
			let noInput = false;
			const finish = (phase: "returned" | "failed") =>
				this.transact((state) => {
					const dispatch = state.records.find((item) => item.id === id)?.dispatch;
					if (
						!dispatch ||
						dispatch.operationId !== operationId ||
						dispatch.ownerId !== this.ownership.token ||
						dispatch.phase !== "started"
					)
						throw new FlowLedgerError("stale", "Native dispatch ownership changed before its outcome.");
					dispatch.phase = phase;
					if (phase === "returned" && noInput && !dispatch.inputs?.length) dispatch.noInput = true;
					return { changed: true, result: undefined };
				});
			this.ownership.assertActive();
			let observing = true;
			const pending: Promise<number>[] = [];
			const observer: FlowNativeObserver = {
				completeWithoutInput: () => {
					if (!observing) throw new FlowLedgerError("stale", "Native completion outlived its dispatch.");
					noInput = true;
				},
				observe: (input) => {
					if (!observing)
						return Promise.reject(new FlowLedgerError("stale", "Native observation outlived its dispatch."));
					validateNativeInput(input);
					if (pending.length >= 64) throw new FlowLedgerError("capacity", "Native input observation limit exceeded.");
					const payload = encode(input);
					const hash = digest(payload);
					const write = this.transact((state) => {
						const dispatch = state.records.find((item) => item.id === id)?.dispatch;
						if (
							dispatch?.operationId !== operationId ||
							dispatch.ownerId !== this.ownership.token ||
							dispatch.phase !== "started"
						)
							throw new FlowLedgerError("stale", "Native observation belongs to another dispatch.");
						dispatch.inputs ??= [];
						dispatch.inputs.push({ payload, digest: hash });
						return { changed: true, result: dispatch.inputs.length - 1 };
					});
					write.catch(() => {});
					pending.push(write);
					return write;
				},
			};
			let result: T;
			try {
				result = await run(observer, submission);
				observing = false;
				await Promise.all(pending);
			} catch (error) {
				observing = false;
				await Promise.allSettled(pending);
				try {
					await finish("failed");
				} catch (receiptError) {
					throw new AggregateError(
						[error, receiptError],
						"Native dispatch failed and its outcome could not be retained.",
					);
				}
				throw error;
			}
			await finish("returned");
			return result;
		});
	}
	/** Cancel only before native dispatch intent; the dispatch check and mutation share one transaction. */
	cancelPending(id: string, revision: number) {
		return this.cancelRecord(id, revision, true);
	}
	cancel(id: string, revision: number) {
		return this.cancelRecord(id, revision, false);
	}
	private cancelRecord(
		id: string,
		revision: number,
		pendingOnly: boolean,
	): Promise<{ kind: "cancelled" | "conflict" | "not-found"; revision?: number }> {
		return this.transact<{ kind: "cancelled" | "conflict" | "not-found"; revision?: number }>((state) => {
			const record = state.records.find((item) => item.id === id);
			if (!record) return { changed: false, result: { kind: "not-found" } };
			if (record.revision !== revision)
				return { changed: false, result: { kind: "conflict", revision: record.revision } };
			if (pendingOnly && record.dispatch)
				throw new FlowLedgerError("transition", "Dispatched input requires native queue or request cancellation.");
			const changed = record.status !== "cancelled";
			if (changed) {
				record.status = "cancelled";
				record.revision++;
			}
			return { changed, result: { kind: "cancelled", revision: record.revision } };
		});
	}
}
