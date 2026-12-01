import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	closeSync,
	constants,
	existsSync,
	fstatSync,
	lstatSync,
	openSync,
	readSync,
	realpathSync,
	renameSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { JouzuPaths } from "./paths.js";
import { ensurePrivateDirectory, writeFilePrivateAtomic } from "./private-fs.js";
import { acquireStateLock, type StateLockInspection } from "./state-lock.js";

export const MODEL_PICKER_SCHEMA_VERSION = 4;
export const MODEL_PICKER_RECENT_LIMIT = 12;
export const MODEL_PICKER_HISTORY_LIMIT = 8;
export const MODEL_PICKER_PROJECT_HISTORY_LIMIT = 512;
export const MODEL_PICKER_STATE_MAX_BYTES = 16 * 1024 * 1024;

export const MODEL_PICKER_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ModelPickerThinkingLevel = (typeof MODEL_PICKER_THINKING_LEVELS)[number];

export interface ModelReference {
	catalogId?: string;
	offeringId?: string;
	provider: string;
	modelId: string;
}

export interface FavoriteRecord extends ModelReference {
	addedAt: string;
}

export interface RecentRecord extends ModelReference {
	lastUsedAt: string;
	useCount: number;
	thinkingLevel?: ModelPickerThinkingLevel;
}

export interface ModelThinkingRecord extends ModelReference {
	thinkingLevel: ModelPickerThinkingLevel;
}

export interface LastModelRecord extends ModelReference {
	usedAt: string;
	thinkingLevel?: ModelPickerThinkingLevel;
}

export interface ModelPickerState {
	schemaVersion: 4;
	favorites: FavoriteRecord[];
	thinkingLevels: ModelThinkingRecord[];
	last?: LastModelRecord;
	defaults: {
		projects: Record<string, ModelReference>;
	};
	recents: {
		global: RecentRecord[];
		projects: Record<string, RecentRecord[]>;
	};
}

export interface ModelPickerStateLoadResult {
	state: ModelPickerState;
	/** The corrupt file's new path; the caller renders the warning from its catalog. */
	quarantinePath?: string;
}

export class ModelPickerStateError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ModelPickerStateError";
	}
}

class ModelPickerStateLimitError extends ModelPickerStateError {}

function projectHistoryByRecency(state: ModelPickerState): [string, RecentRecord[]][] {
	return Object.entries(state.recents.projects)
		.map(([key, records]) => ({
			key,
			records,
			lastUsed: Math.max(...records.map((record) => Date.parse(record.lastUsedAt))),
		}))
		.sort((a, b) => b.lastUsed - a.lastUsed || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
		.map(({ key, records }) => [key, records]);
}

/** Evict project history, never explicit defaults or favorites, before persisting. */
function serializeBoundedState(state: ModelPickerState): string {
	const projects = projectHistoryByRecency(state).slice(0, MODEL_PICKER_PROJECT_HISTORY_LIMIT);
	const serialize = (keep: number): string => {
		state.recents.projects = Object.fromEntries(projects.slice(0, keep));
		return `${JSON.stringify(state, null, 2)}\n`;
	};
	let text = serialize(projects.length);
	if (Buffer.byteLength(text) <= MODEL_PICKER_STATE_MAX_BYTES) return text;
	text = serialize(0);
	if (Buffer.byteLength(text) > MODEL_PICKER_STATE_MAX_BYTES) {
		throw new ModelPickerStateLimitError(
			"model picker preferences exceed the 16 MiB state limit; existing state was not changed",
		);
	}
	// Find the largest newest-first prefix that fits without serializing once per eviction.
	let low = 0;
	let high = projects.length;
	while (low + 1 < high) {
		const keep = Math.floor((low + high) / 2);
		if (Buffer.byteLength(serialize(keep)) <= MODEL_PICKER_STATE_MAX_BYTES) low = keep;
		else high = keep;
	}
	return serialize(low);
}

function readBoundedState(path: string): string {
	const descriptor = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
	try {
		const metadata = fstatSync(descriptor);
		if (!metadata.isFile()) throw new ModelPickerStateError(`model picker state must be a regular file: ${path}`);
		if (metadata.size > MODEL_PICKER_STATE_MAX_BYTES) {
			throw new ModelPickerStateLimitError("model picker state exceeds 16 MiB; the original file was left unchanged");
		}
		const chunk = Buffer.alloc(Math.min(metadata.size + 1, 64 * 1024));
		const chunks: Buffer[] = [];
		let total = 0;
		for (;;) {
			const bytes = readSync(
				descriptor,
				chunk,
				0,
				Math.min(chunk.length, MODEL_PICKER_STATE_MAX_BYTES - total + 1),
				null,
			);
			if (!bytes) return Buffer.concat(chunks, total).toString("utf8");
			total += bytes;
			if (total > MODEL_PICKER_STATE_MAX_BYTES) {
				throw new ModelPickerStateLimitError("model picker state exceeds 16 MiB; the original file was left unchanged");
			}
			chunks.push(Buffer.from(chunk.subarray(0, bytes)));
		}
	} finally {
		closeSync(descriptor);
	}
}

function isQualifiedReference(
	reference: ModelReference,
): reference is ModelReference & { catalogId: string; offeringId: string } {
	return reference.catalogId !== undefined && reference.offeringId !== undefined;
}

export function modelReferenceKey(reference: ModelReference): string {
	return isQualifiedReference(reference)
		? `catalog\0${reference.catalogId}\0${reference.offeringId}`
		: `legacy\0${reference.provider}\0${reference.modelId}`;
}

export function modelReferencesEqual(left: ModelReference | undefined, right: ModelReference | undefined): boolean {
	if (left === undefined || right === undefined) return false;
	if (isQualifiedReference(left) && isQualifiedReference(right)) {
		return left.catalogId === right.catalogId && left.offeringId === right.offeringId;
	}
	return left.provider === right.provider && left.modelId === right.modelId;
}

export function emptyModelPickerState(): ModelPickerState {
	return {
		schemaVersion: MODEL_PICKER_SCHEMA_VERSION,
		favorites: [],
		thinkingLevels: [],
		defaults: { projects: {} },
		recents: { global: [], projects: {} },
	};
}

function containsControlCharacter(value: string): boolean {
	return Array.from(value).some((character) => {
		const codePoint = character.codePointAt(0) ?? 0;
		return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
	});
}

function validIdentifier(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= 512 && !containsControlCharacter(value);
}

function validTimestamp(value: unknown): value is string {
	return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validThinkingLevel(value: unknown): value is ModelPickerThinkingLevel {
	return MODEL_PICKER_THINKING_LEVELS.some((level) => level === value);
}

function assertValidReference(reference: ModelReference): void {
	if (!validIdentifier(reference.provider) || !validIdentifier(reference.modelId)) {
		throw new ModelPickerStateError("model reference requires bounded provider and modelId strings");
	}
	const hasCatalog = reference.catalogId !== undefined;
	const hasOffering = reference.offeringId !== undefined;
	if (
		hasCatalog !== hasOffering ||
		(hasCatalog && (!validIdentifier(reference.catalogId) || !validIdentifier(reference.offeringId)))
	) {
		throw new ModelPickerStateError("catalogId and offeringId must be bounded strings that appear together");
	}
}

function parseReference(value: unknown): ModelReference {
	if (!value || typeof value !== "object") throw new ModelPickerStateError("model reference must be an object");
	const record = value as { catalogId?: unknown; offeringId?: unknown; provider?: unknown; modelId?: unknown };
	const reference: ModelReference = {
		provider: record.provider as string,
		modelId: record.modelId as string,
		...(record.catalogId !== undefined ? { catalogId: record.catalogId as string } : {}),
		...(record.offeringId !== undefined ? { offeringId: record.offeringId as string } : {}),
	};
	assertValidReference(reference);
	return reference;
}

function parseRecent(value: unknown): RecentRecord {
	const reference = parseReference(value);
	const record = value as { lastUsedAt?: unknown; useCount?: unknown; thinkingLevel?: unknown };
	if (!validTimestamp(record.lastUsedAt) || !Number.isInteger(record.useCount) || Number(record.useCount) < 1) {
		throw new ModelPickerStateError("recent record has invalid timestamp or use count");
	}
	if (record.thinkingLevel !== undefined && !validThinkingLevel(record.thinkingLevel)) {
		throw new ModelPickerStateError("recent record has invalid thinking level");
	}
	return {
		...reference,
		lastUsedAt: record.lastUsedAt,
		useCount: Number(record.useCount),
		...(record.thinkingLevel !== undefined ? { thinkingLevel: record.thinkingLevel } : {}),
	};
}

function parseLastModel(value: unknown): LastModelRecord {
	const reference = parseReference(value);
	const record = value as { usedAt?: unknown; thinkingLevel?: unknown };
	if (!validTimestamp(record.usedAt)) throw new ModelPickerStateError("last model record has invalid timestamp");
	if (record.thinkingLevel !== undefined && !validThinkingLevel(record.thinkingLevel)) {
		throw new ModelPickerStateError("last model record has invalid thinking level");
	}
	return {
		...reference,
		usedAt: record.usedAt,
		...(record.thinkingLevel !== undefined ? { thinkingLevel: record.thinkingLevel } : {}),
	};
}

function parseState(value: unknown): ModelPickerState {
	if (!value || typeof value !== "object") throw new ModelPickerStateError("state must be an object");
	const record = value as {
		schemaVersion?: unknown;
		favorites?: unknown;
		thinkingLevels?: unknown;
		last?: unknown;
		defaults?: { projects?: unknown };
		recents?: { global?: unknown; projects?: unknown };
	};
	if (
		record.schemaVersion !== 1 &&
		record.schemaVersion !== 2 &&
		record.schemaVersion !== 3 &&
		record.schemaVersion !== MODEL_PICKER_SCHEMA_VERSION
	) {
		throw new ModelPickerStateError(`unsupported model picker state schema: ${String(record.schemaVersion)}`);
	}
	if (!Array.isArray(record.favorites)) throw new ModelPickerStateError("favorites must be an array");
	if (!record.recents || typeof record.recents !== "object" || !Array.isArray(record.recents.global)) {
		throw new ModelPickerStateError("recents must contain a global array");
	}
	if (
		!record.recents.projects ||
		typeof record.recents.projects !== "object" ||
		Array.isArray(record.recents.projects)
	) {
		throw new ModelPickerStateError("project recents must be an object");
	}

	const favorites = record.favorites.map((value): FavoriteRecord => {
		const reference = parseReference(value);
		const favorite = value as { addedAt?: unknown };
		if (!validTimestamp(favorite.addedAt)) throw new ModelPickerStateError("favorite timestamp is invalid");
		return { ...reference, addedAt: favorite.addedAt };
	});

	if (record.thinkingLevels !== undefined && !Array.isArray(record.thinkingLevels)) {
		throw new ModelPickerStateError("model thinking levels must be an array");
	}
	const thinkingLevels = (record.thinkingLevels ?? []).map((value): ModelThinkingRecord => {
		const reference = parseReference(value);
		const level = (value as { thinkingLevel?: unknown }).thinkingLevel;
		if (!validThinkingLevel(level)) throw new ModelPickerStateError("model thinking level is invalid");
		return { ...reference, thinkingLevel: level };
	});

	const defaults: Record<string, ModelReference> = {};
	if (record.defaults !== undefined) {
		if (
			!record.defaults ||
			typeof record.defaults !== "object" ||
			!record.defaults.projects ||
			typeof record.defaults.projects !== "object" ||
			Array.isArray(record.defaults.projects)
		) {
			throw new ModelPickerStateError("defaults must contain a projects object");
		}
		for (const [projectKey, reference] of Object.entries(record.defaults.projects)) {
			if (!validIdentifier(projectKey)) throw new ModelPickerStateError("project default key is invalid");
			defaults[projectKey] = parseReference(reference);
		}
	}

	const projects: Record<string, RecentRecord[]> = {};
	for (const [projectKey, values] of Object.entries(record.recents.projects)) {
		if (!validIdentifier(projectKey) || !Array.isArray(values)) {
			throw new ModelPickerStateError("project recents contain an invalid key or value");
		}
		projects[projectKey] = values.map(parseRecent).slice(0, MODEL_PICKER_RECENT_LIMIT);
	}

	return {
		// A `filter` field written by earlier versions is ignored and dropped on the next save.
		schemaVersion: MODEL_PICKER_SCHEMA_VERSION,
		favorites,
		thinkingLevels,
		...(record.last !== undefined ? { last: parseLastModel(record.last) } : {}),
		defaults: { projects: defaults },
		recents: {
			global: record.recents.global.map(parseRecent).slice(0, MODEL_PICKER_RECENT_LIMIT),
			projects,
		},
	};
}

function statePath(paths: JouzuPaths): string {
	return join(paths.stateDir, "model-picker.json");
}

function lockPath(paths: JouzuPaths): string {
	return join(paths.stateDir, "model-picker.lock");
}

function quarantineSuffix(now: Date): string {
	return now.toISOString().replace(/[^0-9]/g, "");
}

export function loadModelPickerState(
	paths: JouzuPaths,
	options: { recover?: boolean; now?: Date } = {},
): ModelPickerStateLoadResult {
	const path = statePath(paths);
	if (!existsSync(path)) return { state: emptyModelPickerState() };
	try {
		const metadata = lstatSync(path);
		if (!metadata.isFile() || metadata.isSymbolicLink()) {
			throw new ModelPickerStateError(`model picker state must be a regular file: ${path}`);
		}
		const state = parseState(JSON.parse(readBoundedState(path)));
		if (Object.keys(state.recents.projects).length > MODEL_PICKER_PROJECT_HISTORY_LIMIT) {
			state.recents.projects = Object.fromEntries(
				projectHistoryByRecency(state).slice(0, MODEL_PICKER_PROJECT_HISTORY_LIMIT),
			);
		}
		return { state };
	} catch (error) {
		if (error instanceof ModelPickerStateLimitError) throw error;
		if (error instanceof ModelPickerStateError && /regular file/.test(error.message)) throw error;
		const message = error instanceof Error ? error.message : String(error);
		if (options.recover === false) throw new ModelPickerStateError(`model picker state is unreadable: ${message}`);
		ensurePrivateDirectory(paths.stateDir);
		const quarantinePath = join(
			paths.stateDir,
			`model-picker.corrupt-${quarantineSuffix(options.now ?? new Date())}.json`,
		);
		renameSync(path, quarantinePath);
		return {
			state: emptyModelPickerState(),
			quarantinePath,
		};
	}
}

export function savedModelThinkingLevel(
	state: ModelPickerState,
	reference: ModelReference,
): ModelPickerThinkingLevel | undefined {
	return (
		state.thinkingLevels.find((record) => modelReferencesEqual(record, reference))?.thinkingLevel ??
		(modelReferencesEqual(state.last, reference) ? state.last?.thinkingLevel : undefined) ??
		state.recents.global.find((record) => modelReferencesEqual(record, reference))?.thinkingLevel
	);
}

export function preferredModelThinkingLevel(
	state: ModelPickerState,
	reference: ModelReference,
	catalogDefault?: ModelPickerThinkingLevel,
): ModelPickerThinkingLevel | undefined {
	return (
		state.thinkingLevels.find((record) => modelReferencesEqual(record, reference))?.thinkingLevel ?? catalogDefault
	);
}

function updateRecent(
	records: RecentRecord[],
	reference: ModelReference,
	now: Date,
	thinkingLevel?: ModelPickerThinkingLevel,
): RecentRecord[] {
	const existing = records.find((record) => modelReferencesEqual(record, reference));
	const level = thinkingLevel ?? existing?.thinkingLevel;
	return [
		{
			...reference,
			lastUsedAt: now.toISOString(),
			useCount: (existing?.useCount ?? 0) + 1,
			...(level !== undefined ? { thinkingLevel: level } : {}),
		},
		...records.filter((record) => !modelReferencesEqual(record, reference)),
	].slice(0, MODEL_PICKER_RECENT_LIMIT);
}

export class ModelPickerStore {
	private readonly paths: JouzuPaths;

	constructor(paths: JouzuPaths) {
		this.paths = paths;
	}

	load(options: { recover?: boolean; now?: Date } = {}): ModelPickerStateLoadResult {
		return loadModelPickerState(this.paths, options);
	}

	private mutate(mutator: (state: ModelPickerState) => void, now: Date): ModelPickerState {
		const release = acquireStateLock({
			path: lockPath(this.paths),
			describe: "model picker state",
			now,
			onBusy: (inspection: StateLockInspection) =>
				new ModelPickerStateError(`model picker state is busy (${inspection.status})`),
		});
		try {
			const state = this.load({ now }).state;
			mutator(state);
			writeFilePrivateAtomic(statePath(this.paths), serializeBoundedState(state), this.paths.stateDir);
			return state;
		} finally {
			release();
		}
	}

	setProjectDefault(reference: ModelReference, projectKey: string, now: Date = new Date()): ModelPickerState {
		assertValidReference(reference);
		if (!validIdentifier(projectKey)) throw new ModelPickerStateError("project key is invalid");
		return this.mutate((state) => {
			state.defaults.projects[projectKey] = { ...reference };
		}, now);
	}

	recordDispatch(
		reference: ModelReference,
		projectKey: string,
		options: { thinkingLevel?: ModelPickerThinkingLevel; now?: Date } = {},
	): ModelPickerState {
		assertValidReference(reference);
		if (!validIdentifier(projectKey)) throw new ModelPickerStateError("project key is invalid");
		if (options.thinkingLevel !== undefined && !validThinkingLevel(options.thinkingLevel)) {
			throw new ModelPickerStateError(`unknown thinking level: ${String(options.thinkingLevel)}`);
		}
		const now = options.now ?? new Date();
		return this.mutate((state) => {
			state.recents.global = updateRecent(state.recents.global, reference, now, options.thinkingLevel);
			state.recents.projects[projectKey] = updateRecent(
				state.recents.projects[projectKey] ?? [],
				reference,
				now,
				options.thinkingLevel,
			);
			state.last = {
				...reference,
				usedAt: now.toISOString(),
				...(options.thinkingLevel !== undefined ? { thinkingLevel: options.thinkingLevel } : {}),
			};
		}, now);
	}

	/**
	 * Drop a model the account cannot use from the recent and last used models, so the model used
	 * before it applies again. Project defaults, favorites, and thinking levels are choices and stay.
	 */
	forgetUse(reference: ModelReference, now: Date = new Date()): ModelPickerState {
		assertValidReference(reference);
		const others = (records: RecentRecord[]) => records.filter((record) => !modelReferencesEqual(record, reference));
		return this.mutate((state) => {
			state.recents.global = others(state.recents.global);
			for (const [key, records] of Object.entries(state.recents.projects)) {
				const kept = others(records);
				if (kept.length > 0) state.recents.projects[key] = kept;
				else delete state.recents.projects[key];
			}
			if (!modelReferencesEqual(state.last, reference)) return;
			const [previous] = state.recents.global;
			if (!previous) {
				delete state.last;
				return;
			}
			const { lastUsedAt, useCount: _useCount, ...used } = previous;
			state.last = { ...used, usedAt: lastUsedAt };
		}, now);
	}

	setModelThinkingLevel(
		reference: ModelReference,
		thinkingLevel: ModelPickerThinkingLevel,
		now: Date = new Date(),
	): ModelPickerState {
		assertValidReference(reference);
		if (!validThinkingLevel(thinkingLevel)) {
			throw new ModelPickerStateError(`unknown thinking level: ${String(thinkingLevel)}`);
		}
		return this.mutate((state) => {
			state.thinkingLevels = [
				{ ...reference, thinkingLevel },
				...state.thinkingLevels.filter((record) => !modelReferencesEqual(record, reference)),
			];
			for (const records of [state.recents.global, ...Object.values(state.recents.projects)]) {
				for (const record of records) {
					if (modelReferencesEqual(record, reference)) record.thinkingLevel = thinkingLevel;
				}
			}
			if (state.last && modelReferencesEqual(state.last, reference)) {
				state.last = { ...state.last, thinkingLevel };
			}
		}, now);
	}

	toggleFavorite(reference: ModelReference, now: Date = new Date()): ModelPickerState {
		assertValidReference(reference);
		return this.mutate((state) => {
			const existing = state.favorites.find((favorite) => modelReferencesEqual(favorite, reference));
			if (existing) {
				state.favorites = state.favorites.filter((favorite) => favorite !== existing);
				return;
			}
			state.favorites.push({ ...reference, addedAt: now.toISOString() });
		}, now);
	}

	clearRecents(scope: "global" | "project" | "all", projectKey?: string, now: Date = new Date()): ModelPickerState {
		return this.mutate((state) => {
			if (scope === "global" || scope === "all") state.recents.global = [];
			if (scope === "all") state.recents.projects = {};
			if (scope === "project" && projectKey) delete state.recents.projects[projectKey];
		}, now);
	}
}

function hashProjectIdentity(kind: "git" | "cwd", value: string): string {
	return createHash("sha256").update(`jouzu-project-v1\0${kind}\0${value}`).digest("hex");
}

export function deriveProjectKey(
	cwd: string,
	options: {
		runGit?: (cwd: string) => string | undefined;
		realpath?: (path: string) => string;
	} = {},
): string {
	const runGit =
		options.runGit ??
		((directory: string): string | undefined => {
			const result = spawnSync("git", ["rev-parse", "--git-common-dir"], {
				cwd: directory,
				encoding: "utf8",
				timeout: 2_000,
			});
			return result.status === 0 ? result.stdout.trim() || undefined : undefined;
		});
	const resolveRealpath = options.realpath ?? ((path: string) => realpathSync.native(path));
	const gitCommonDir = runGit(cwd);
	if (gitCommonDir) {
		const absolute = isAbsolute(gitCommonDir) ? gitCommonDir : resolve(cwd, gitCommonDir);
		return hashProjectIdentity("git", resolveRealpath(absolute));
	}
	return hashProjectIdentity("cwd", resolveRealpath(cwd));
}

const PROJECT_DEFAULT_BYPASS_FLAGS = new Set(["--continue", "-c", "--resume", "-r", "--session", "--session-id"]);

export function projectDefaultAppliesAtStartup(args: readonly string[]): boolean {
	for (const argument of args) {
		if (
			argument === "--model" ||
			argument.startsWith("--model=") ||
			argument === "--models" ||
			argument.startsWith("--models=") ||
			argument === "--provider" ||
			argument.startsWith("--provider=") ||
			PROJECT_DEFAULT_BYPASS_FLAGS.has(argument) ||
			argument.startsWith("--session=") ||
			argument.startsWith("--session-id=")
		) {
			return false;
		}
	}
	return true;
}

export function previousModelStack(
	entries: readonly unknown[],
	current: ModelReference | undefined,
	limit: number = MODEL_PICKER_HISTORY_LIMIT,
): ModelReference[] {
	const sequence: ModelReference[] = [];
	for (const entry of entries) {
		if (!entry || typeof entry !== "object") continue;
		const value = entry as {
			type?: unknown;
			provider?: unknown;
			modelId?: unknown;
			message?: { role?: unknown; provider?: unknown; model?: unknown };
		};
		let reference: ModelReference | undefined;
		if (value.type === "model_change" && validIdentifier(value.provider) && validIdentifier(value.modelId)) {
			reference = { provider: value.provider, modelId: value.modelId };
		} else if (
			value.type === "message" &&
			value.message?.role === "assistant" &&
			validIdentifier(value.message.provider) &&
			validIdentifier(value.message.model)
		) {
			reference = { provider: value.message.provider, modelId: value.message.model };
		}
		if (reference && !modelReferencesEqual(sequence.at(-1), reference)) sequence.push(reference);
	}
	if (modelReferencesEqual(sequence.at(-1), current)) sequence.pop();
	const seen = new Set<string>();
	const result: ModelReference[] = [];
	for (const reference of sequence.reverse()) {
		const key = modelReferenceKey(reference);
		if (seen.has(key) || modelReferencesEqual(reference, current)) continue;
		seen.add(key);
		result.push(reference);
		if (result.length >= Math.max(0, limit)) break;
	}
	return result;
}
