import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { JouzuPaths } from "../paths.js";
import { ensurePrivateDirectory, writeFilePrivateAtomic, writeFilePrivateExclusive } from "../private-fs.js";
import { type Access, type ApprovalMode, modeAllows, startingApprovalMode, stricter } from "./approval-mode.js";
import { type Inspection, openInspection } from "./inspect.js";
import { anchor, grantCovers, lasting, type PathGrant, pathGrants, savedMode } from "./path-grants.js";
import { type Approval, type Change, type Decision, fileVersion, pinned, projectPolicy, target } from "./project.js";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
// Older lossy decoders could produce U+FFFD from invalid bytes. Keep unambiguous approvals valid.
const textDigest = (text: string) => digest(text.includes("\uFFFD") ? ["utf8", text] : text);
const scopes = ["once", "session", "project", "global"] as const;
type Scope = (typeof scopes)[number];
type Profile = "inspect" | "restricted" | "workspace" | "project";
interface Grant {
	id: string;
	scope: Scope;
	file: string;
	content: string;
	project: string;
	profile: string;
	settings: string;
	expires: number;
}
/** What allowed an operation: a saved grant, or the approval mode, which has no grant ID. */
type Source = { id?: string; scope: string };
/** Why the current mode applies: this launch's environment, the project's saved mode, a choice, or neither. */
type ModeSource = "environment" | "saved" | "session" | "default";
// Only nested approval and grant receipts share the enclosing tool's operation ID.
const operations = new AsyncLocalStorage<{ id: string; grant?: Source; interactive?: boolean }>();
const denied = () => new Error("SANDBOX_PATH_DENIED");
const idPattern = /^[0-9a-f-]{36}$/;

// Additional authority is a read of one exact text revision, never a new shell mount.
export function permissions(
	view: Inspection & {
		profile?: "restricted" | "workspace";
		projectMode?: true;
		lifetime?: AbortSignal;
		shared?: Pick<Inspection, "root" | "identity">;
		readRoots?: readonly Pick<Inspection, "root" | "identity">[];
	},
	paths: JouzuPaths,
	clock = Date.now,
	reviewer = process.env.JOUZU_SANDBOX_REVIEWER ?? "off",
) {
	if (reviewer !== "off" && reviewer !== "read") throw new Error("SANDBOX_INVALID_REVIEWER");
	const session = randomUUID();
	const boundary =
		view.projectMode && view.lifetime ? projectPolicy(view, paths, view.lifetime, { covers, settle }) : undefined;
	const lastingProject = digest([view.root, lasting(view.identity)]);
	const remembered = savedMode(paths, lastingProject);
	const startingMode = remembered.load();
	let mode: ApprovalMode = boundary ? startingApprovalMode(startingMode) : "deny";
	let modeSource: ModeSource =
		process.env.JOUZU_SANDBOX_APPROVAL !== undefined ? "environment" : startingMode ? "saved" : "default";
	const modeListeners = new Set<(mode: ApprovalMode) => void>();
	const access = pathGrants(paths, lastingProject);
	const projectOnly = process.platform !== "linux" && !boundary;
	const native = "nativeCommand" in view && "backend" in view;
	const profile: Profile = boundary
		? "project"
		: native || "shell" in view
			? (view.profile ?? "restricted")
			: "inspect";
	// Derive authority from settings, independently of the operations the adapter implements.
	const reads = ["inspect_list", "inspect_read"];
	const reviewerTools = Object.freeze(reviewer === "read" ? [...reads] : []);
	const allowed = [...reads];
	if (native) {
		allowed.push("workspace_shell");
		if (boundary) allowed.push("workspace_edit", "workspace_write");
	} else if (profile !== "inspect") {
		allowed.push("workspace_edit", "workspace_job", "workspace_shell", "workspace_write");
		const git = "git" in view ? view.git : "off";
		if (git === "diff" || git === "stage" || git === "commit") allowed.push("workspace_diff");
		if (git === "stage" || git === "commit") allowed.push("workspace_stage");
		if (git === "commit") allowed.push("workspace_commit");
		if ("mcpDigest" in view && view.mcpDigest) allowed.push("workspace_mcp");
	}
	if (reviewer === "read") allowed.push("workspace_review");
	const tools = Object.freeze(allowed.sort());
	const project = digest([view.root, view.identity]);
	// Global grants travel between projects, never between execution policies.
	const settings = digest([
		1,
		profile,
		...(native ? [view.backend] : []),
		"omittedDirectories" in view ? view.omittedDirectories : [],
		"network" in view ? view.network : "off",
		"git" in view ? view.git : "off",
		...("hosts" in view && view.hosts ? [{ hosts: view.hosts }] : []),
		...("limits" in view && view.limits ? [view.limits] : []),
		...("commitIdentity" in view && view.commitIdentity ? [view.commitIdentity] : []),
		...("mcpDigest" in view && view.mcpDigest ? [view.mcpDigest] : []),
		...(view.shared ? [[view.shared.root, view.shared.identity]] : []),
		...(view.readRoots?.length ? [{ readRoots: view.readRoots.map((input) => [input.root, input.identity]) }] : []),
		...(reviewer === "read" ? ["reviewer:read"] : []),
	]);
	const policy = digest([settings, project]);
	const backend = native
		? view.backend
		: profile === "inspect"
			? projectOnly
				? `${process.platform}-handle`
				: "linux-dirfd"
			: "linux-bubblewrap";
	const describe = (rule: Grant) => ({ ...rule, active: rule.settings === settings });
	const temporary = new Map<string, Grant>();
	const grants = join(paths.stateDir, "sandbox", "grants"),
		audit = join(paths.stateDir, "sandbox", "audit");
	function saved(onlyId?: string, targetProfile: Profile = profile) {
		if (projectOnly) return [];
		ensurePrivateDirectory(paths.stateDir, grants);
		const records: Grant[] = [];
		for (const name of onlyId ? [`${onlyId}.json`] : readdirSync(grants)) {
			if (!name.endsWith(".json")) continue;
			const path = join(grants, name);
			const info = lstatSync(path, { throwIfNoEntry: false });
			if (!info) continue;
			if (
				!info.isFile() ||
				info.nlink !== 1 ||
				info.size > 32768 ||
				(process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0))
			)
				throw denied();
			const entry: Grant = JSON.parse(readFileSync(path, "utf8"));
			if (
				typeof entry.id !== "string" ||
				!idPattern.test(entry.id) ||
				(entry.scope !== "global" && entry.scope !== "project") ||
				`${entry.id}.json` !== name ||
				typeof entry.file !== "string" ||
				!Number.isSafeInteger(entry.expires)
			)
				throw denied();
			if (entry.profile === targetProfile && (entry.scope === "global" || entry.project === project))
				records.push(entry);
		}
		return records;
	}
	const rules = () => [...temporary.values(), ...saved()].filter((rule) => rule.expires > clock()).map(describe);
	async function external(file: string) {
		if (
			projectOnly ||
			(boundary ? !target(view.root, file).external : !file.startsWith("/")) ||
			resolve(file) !== file ||
			(await realpath(file).catch(() => null)) !== file
		)
			throw denied();
		const other = boundary ? await pinned(dirname(file), paths) : await openInspection(dirname(file), paths);
		try {
			return await other.read(file);
		} finally {
			await other.close();
		}
	}
	const revision = async (file: string) => textDigest(await external(file));
	async function grant(scope: string, file: string, expectedRevision?: string, signal?: AbortSignal) {
		const finish = begin("grant_read", { scope, file });
		let entry: Grant;
		try {
			const kind = scopes.find((value) => scope === value);
			if (!kind) throw denied();
			const content = await revision(file);
			if (signal?.aborted || view.lifetime?.aborted || (expectedRevision !== undefined && content !== expectedRevision))
				throw denied();
			entry = {
				id: randomUUID(),
				scope: kind,
				file,
				content,
				project: kind === "global" ? "*" : project,
				profile,
				settings,
				expires: clock() + (kind === "once" ? 600000 : kind === "session" ? 86400000 : 2592000000),
			};
			if (kind === "once" || kind === "session") temporary.set(entry.id, entry);
			else writeFilePrivateExclusive(join(grants, `${entry.id}.json`), JSON.stringify(entry), paths.stateDir);
		} catch (error) {
			finish("failed", undefined, undefined, error);
			throw error;
		}
		try {
			finish("success", entry, digest(entry));
		} catch (error) {
			remove(entry);
			throw error;
		}
		return describe(entry);
	}
	function remove(entry: Grant) {
		if (!temporary.delete(entry.id)) unlinkSync(join(grants, `${entry.id}.json`));
	}
	function revoke(id: string, targetProfile: Profile = profile) {
		if (!idPattern.test(id)) throw denied();
		const path = targetProfile === "project" ? access.remove(id) : undefined;
		if (path) {
			try {
				begin("revoke_access", { id })("success", path);
			} catch {
				/* Access has already been removed. */
			}
			return;
		}
		const entry = (targetProfile === profile ? temporary.get(id) : undefined) ?? saved(id, targetProfile)[0];
		if (!entry) throw denied();
		remove(entry);
		// Revocation must remain available even when the audit directory is full or inaccessible.
		try {
			begin("revoke_read", { id }, entry)("success", entry);
		} catch {
			/* Access has already been removed. */
		}
	}
	async function read(path: string, attribution?: (rule: Source) => void, signal?: AbortSignal) {
		if (projectOnly || (boundary && !target(view.root, path).external)) return view.read(path);
		const file = resolve(view.root, path);
		if (file === view.root || file.startsWith(`${view.root}/`)) return view.read(path);
		const run = () => readExternal(file, attribution, signal);
		// Files that are already allowed do not wait behind an open question.
		if (!boundary || (await covers("read", file))) return run();
		return boundary.enqueue(signal, run);
	}
	/** Checked again whenever a queued request reaches the front, so one answer can settle several. */
	async function authority(kind: Access, file: string): Promise<Source | undefined> {
		if (mode === "deny") throw new Error("SANDBOX_EXTERNAL_DISABLED");
		if (modeAllows(mode, kind)) return { scope: "mode" };
		for (const grant of access.list()) {
			if (grantCovers(grant, kind, file) && (await applies(grant))) return grant;
		}
	}
	/** Whether the approved folder is still the one at that path. */
	async function applies(grant: PathGrant) {
		const folder = await pinned(anchor(grant), paths).catch(() => undefined);
		if (!folder) return false;
		await folder.close();
		return lasting(folder.identity) === grant.folder;
	}
	async function covers(kind: Access, file: string) {
		const source = await authority(kind, file);
		const operation = operations.getStore();
		if (source && operation) operation.grant = source;
		return source !== undefined;
	}
	/** Put the user's answer into effect. The interface offers choices; this decides whether they apply. */
	async function settle(decision: Decision, kind: Access, file: string) {
		if (decision === "once") return;
		if ("mode" in decision) {
			if (!modeAllows(decision.mode, kind)) throw denied();
			await setMode(decision.mode);
			return;
		}
		const { kind: shape, path, scope } = decision;
		if (!grantCovers({ kind: shape, access: kind, path }, kind, file)) throw denied();
		// Changing files in every project is never saved by one answer.
		if (scope === "global" && kind !== "read") throw denied();
		const folder = await pinned(anchor({ kind: shape, path }), paths);
		await folder.close();
		const finish = begin(`grant_${kind}`, { scope, kind: shape, path });
		let saved: ReturnType<typeof access.add>;
		try {
			saved = access.add({ scope, kind: shape, access: kind, path, folder: lasting(folder.identity) });
		} catch (error) {
			finish("failed", undefined, undefined, error);
			throw error;
		}
		try {
			finish("success", saved.entry);
		} catch (error) {
			if (saved.added) access.remove(saved.entry.id);
			throw error;
		}
		const operation = operations.getStore();
		if (operation) operation.grant = saved.entry;
	}
	async function setMode(next: ApprovalMode) {
		if (!boundary) throw denied();
		const previous = mode;
		const saved = remembered.load();
		const keep = next !== "auto" && saved !== next;
		if (next === mode && !keep) return;
		try {
			await record("approval_mode", { mode: next }, async () => {
				if (keep) remembered.save(next);
				mode = next;
				return next;
			});
			modeSource = next === "auto" ? "session" : "saved";
		} catch (error) {
			// A change without a receipt may only reduce access, now and at the next launch.
			mode = stricter(previous, next);
			if (mode !== previous) modeSource = "session";
			try {
				if (keep) remembered.save(saved ? stricter(saved, next) : next);
			} catch {
				/* Report the first failure. The state folder is probably not writable. */
			}
			throw error;
		} finally {
			if (mode !== previous) for (const listener of modeListeners) listener(mode);
		}
	}
	async function readExternal(file: string, attribution?: (rule: Source) => void, signal?: AbortSignal) {
		if (boundary && (await covers("read", file))) {
			const value = await external(file);
			if (signal?.aborted || view.lifetime?.aborted) throw new Error("SANDBOX_CANCELLED");
			return value;
		}
		const candidates = rules().filter((entry) => entry.active && entry.file === file);
		const value = candidates.length ? await external(file) : undefined;
		const content = value === undefined ? undefined : textDigest(value);
		const matched = candidates.find((entry) => entry.content === content);
		if (!matched || value === undefined) {
			if (!boundary) throw denied();
			if (!boundary.canAsk()) throw new Error("SANDBOX_APPROVAL_REQUIRED");
			const parent = await pinned(dirname(file), paths);
			try {
				if ((await realpath(file).catch(() => null)) !== file) throw denied();
				const version = await fileVersion(file);
				if (version === null) throw denied();
				const answer = await boundary.ask({ action: "read", path: file }, signal);
				const value = await parent.read(file);
				if ((await fileVersion(file)) !== version) throw denied();
				if (signal?.aborted || view.lifetime?.aborted) throw new Error("SANDBOX_CANCELLED");
				await settle(answer, "read", file);
				return value;
			} finally {
				await parent.close();
			}
		}
		if (signal?.aborted || view.lifetime?.aborted) throw new Error("SANDBOX_CANCELLED");
		if (!rules().some((rule) => rule.id === matched.id && digest(rule) === digest(matched))) throw denied();
		if (matched.scope === "once" && !temporary.delete(matched.id)) throw denied();
		attribution?.(matched);
		return value;
	}
	function begin(tool: string, input: unknown, revoked?: Grant) {
		ensurePrivateDirectory(paths.stateDir, audit);
		const previous = readdirSync(audit)
			.filter((name) => /^\d+-[a-f0-9-]{36}\.json$/.test(name))
			.sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10) || a.localeCompare(b));
		const started = clock();
		for (const name of previous.slice(0, -499)) {
			const receipt = join(audit, name);
			try {
				// Another session can still be running. Bound the grace period for crashed sessions.
				const age = started - Number.parseInt(name, 10);
				if (age >= 0 && age < 86400000) {
					const info = lstatSync(receipt);
					if (info.isFile() && info.nlink === 1 && info.size <= 32768) {
						const text = readFileSync(receipt, "utf8");
						try {
							if (JSON.parse(text)?.outcome === "pending") continue;
						} catch {
							// The exclusive initial write may not have finished yet.
							continue;
						}
					}
				}
				unlinkSync(receipt);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}
		const path = join(audit, `${started}-${randomUUID()}.json`);
		const operation = operations.getStore();
		const base = {
			version: 1,
			operationId: operation?.id,
			session,
			profile: revoked?.profile ?? profile,
			policy: revoked ? digest([revoked.settings, project]) : policy,
			tool,
			...(boundary ? { approvalMode: mode } : {}),
			input: digest(input),
			stdoutTarget:
				tool === "workspace_shell" &&
				input &&
				typeof input === "object" &&
				"stdoutPath" in input &&
				typeof input.stdoutPath === "string"
					? digest(input.stdoutPath)
					: undefined,
			network:
				tool === "workspace_shell" && "network" in view
					? input && typeof input === "object" && "network" in input && input.network === "off"
						? "off"
						: view.network
					: undefined,
			started,
			backend,
		};
		writeFilePrivateExclusive(path, JSON.stringify({ ...base, outcome: "pending" }), paths.stateDir);
		return (outcome: string, rule?: Source, result?: string, error?: unknown) => {
			const source =
					tool.startsWith("approve_") || (operation?.interactive && rule?.scope === "mode")
						? "interactive"
						: (rule?.scope ?? (operation?.interactive ? "interactive" : "profile")),
				grantId = rule?.id;
			const raw = error instanceof Error ? error.message : "";
			const message = raw.startsWith("SANDBOX_APPROVAL_DECLINED:") ? "SANDBOX_APPROVAL_DECLINED" : raw;
			const denial = [
				"SANDBOX_PATH_DENIED",
				"SANDBOX_INVALID_PATH",
				"SANDBOX_PROTECTED_PATH",
				"SANDBOX_INELIGIBLE_DIRECTORY",
				"SANDBOX_APPROVAL_REQUIRED",
				"SANDBOX_APPROVAL_DECLINED",
				"SANDBOX_EXTERNAL_DISABLED",
				"SANDBOX_PREVIEW_TOO_LARGE",
			].includes(message);
			if (denial) outcome = "denied";
			if (message === "SANDBOX_CANCELLED") outcome = "cancelled";
			const code = /^SANDBOX_EXIT_(\d{1,3}):/.exec(message);
			const exitCode = code ? Number(code[1]) : undefined;
			const reason =
				denial ||
				["SANDBOX_CANCELLED", "SANDBOX_TIMEOUT", "SANDBOX_OUTPUT_LIMIT", "SANDBOX_BACKEND_UNAVAILABLE"].includes(
					message,
				)
					? message
					: undefined;
			try {
				writeFilePrivateAtomic(
					path,
					JSON.stringify({
						...base,
						source,
						grantId,
						interactive: operation?.interactive,
						outcome,
						result,
						reason,
						exitCode,
						ended: clock(),
					}),
					paths.stateDir,
				);
			} catch {
				throw new Error("SANDBOX_RECEIPT_FAILED_EFFECTS_UNKNOWN");
			}
		};
	}
	async function record<T>(tool: string, input: unknown, execute: (attribute: (grant: Source) => void) => Promise<T>) {
		const approval = tool.startsWith("approve_");
		const operation = (approval && operations.getStore()) || { id: randomUUID() };
		if (approval) operation.interactive = true;
		return operations.run(operation, async () => {
			const finish = begin(tool, input);
			let value: T;
			try {
				value = await execute((rule) => {
					operation.grant = rule;
				});
			} catch (error) {
				finish("failed", operation.grant, undefined, error);
				throw error;
			}
			finish("success", operation.grant, digest(value));
			return value;
		});
	}
	function setApproval(channel?: Approval) {
		boundary?.setApproval(
			channel
				? (request, signal) =>
						record(`approve_${request.action}`, request, async () => {
							const decision = await channel(request, signal);
							if (signal.aborted) throw new Error("SANDBOX_CANCELLED");
							if (!decision) throw new Error("SANDBOX_APPROVAL_DECLINED");
							return decision;
						})
				: undefined,
		);
	}
	async function change(path: string, change: Change, signal?: AbortSignal, attribute?: (rule: Source) => void) {
		if (!boundary) throw denied();
		return boundary.change(path, change, (file) => read(file, attribute, signal), signal);
	}
	return {
		rules,
		revision,
		grant,
		revoke,
		read,
		record,
		policy,
		backend,
		reviewer,
		tools,
		reviewerTools,
		setApproval,
		change,
		/** Saved answers for files and folders outside the project. */
		access: () => (boundary ? access.list() : []),
		/** The same answers, with whether each still applies to the folder at its path. */
		inspectAccess: async () =>
			Promise.all((boundary ? access.list() : []).map(async (grant) => ({ ...grant, active: await applies(grant) }))),
		/** What else allows the same access once an answer has been removed. */
		remaining: async (grant: Pick<PathGrant, "access" | "path">) =>
			mode === "deny" ? undefined : authority(grant.access, grant.path),
		covers,
		mode: () => mode,
		modeSource: () => modeSource,
		setMode,
		onMode(listener: (mode: ApprovalMode) => void) {
			modeListeners.add(listener);
			return () => modeListeners.delete(listener);
		},
		list: boundary?.list ?? view.list,
		root: view.root,
	};
}
