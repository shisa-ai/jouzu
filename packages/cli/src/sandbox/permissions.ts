import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { JouzuPaths } from "../paths.js";
import { ensurePrivateDirectory, writeFilePrivateAtomic, writeFilePrivateExclusive } from "../private-fs.js";
import { type Inspection, openInspection } from "./inspect.js";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const scopes = ["once", "session", "project", "global"] as const;
type Scope = (typeof scopes)[number];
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
const denied = () => new Error("SANDBOX_PATH_DENIED");
const idPattern = /^[0-9a-f-]{36}$/;

// Additional authority is a read of one exact text revision, never a new shell mount.
export function permissions(
	view: Inspection & { shared?: Pick<Inspection, "root" | "identity"> },
	paths: JouzuPaths,
	clock = Date.now,
	reviewer = process.env.JOUZU_SANDBOX_REVIEWER ?? "off",
) {
	if (reviewer !== "off" && reviewer !== "read") throw new Error("SANDBOX_INVALID_REVIEWER");
	const session = randomUUID();
	const profile = "shell" in view ? "restricted" : "inspect";
	const project = digest([view.root, view.identity]);
	// Global grants travel between projects, never between execution policies.
	const settings = digest([
		1,
		profile,
		"omittedDirectories" in view ? view.omittedDirectories : [],
		"network" in view ? view.network : "off",
		"git" in view ? view.git : "off",
		...("commitIdentity" in view && view.commitIdentity ? [view.commitIdentity] : []),
		...("mcpDigest" in view && view.mcpDigest ? [view.mcpDigest] : []),
		...(view.shared ? [[view.shared.root, view.shared.identity]] : []),
		...(reviewer === "read" ? ["reviewer:read"] : []),
	]);
	const policy = digest([settings, project]);
	const describe = (rule: Grant) => ({ ...rule, active: rule.settings === settings });
	const temporary = new Map<string, Grant>();
	const grants = join(paths.stateDir, "sandbox", "grants"),
		audit = join(paths.stateDir, "sandbox", "audit");
	function saved() {
		ensurePrivateDirectory(paths.stateDir, grants);
		const records: Grant[] = [];
		for (const name of readdirSync(grants)) {
			if (!name.endsWith(".json")) continue;
			const path = join(grants, name);
			const info = lstatSync(path);
			if (
				!info.isFile() ||
				info.nlink !== 1 ||
				info.size > 32768 ||
				info.uid !== process.getuid?.() ||
				(info.mode & 0o077) !== 0
			)
				throw denied();
			const entry: Grant = JSON.parse(readFileSync(path, "utf8"));
			if (
				!idPattern.test(entry.id) ||
				`${entry.id}.json` !== name ||
				!["project", "global"].includes(entry.scope) ||
				typeof entry.file !== "string" ||
				!Number.isSafeInteger(entry.expires)
			)
				throw denied();
			if (entry.profile === profile && (entry.scope === "global" || entry.project === project)) records.push(entry);
		}
		return records;
	}
	const rules = () => [...temporary.values(), ...saved()].filter((rule) => rule.expires > clock()).map(describe);
	async function external(file: string) {
		if (!file.startsWith("/") || resolve(file) !== file || (await realpath(file).catch(() => null)) !== file)
			throw denied();
		const other = await openInspection(dirname(file), paths);
		try {
			return await other.read(file);
		} finally {
			await other.close();
		}
	}
	async function grant(scope: string, file: string) {
		const kind = scopes.find((value) => scope === value);
		if (!kind) throw denied();
		const content = digest(await external(file));
		const entry: Grant = {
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
		return describe(entry);
	}
	function revoke(id: string) {
		if (temporary.delete(id)) return;
		if (!idPattern.test(id) || !saved().some((rule) => rule.id === id)) throw denied();
		unlinkSync(join(grants, `${id}.json`));
	}
	async function read(path: string, attribution?: (rule: Grant) => void) {
		const file = resolve(view.root, path);
		if (file === view.root || file.startsWith(`${view.root}/`)) return view.read(path);
		const candidates = rules().filter((entry) => entry.active && entry.file === file);
		if (!candidates.length) throw denied();
		const value = await external(file);
		const content = digest(value);
		const grant = candidates.find((entry) => entry.content === content);
		if (!grant || !rules().some((rule) => rule.id === grant.id && digest(rule) === digest(grant))) throw denied();
		if (grant.scope === "once" && !temporary.delete(grant.id)) throw denied();
		attribution?.(grant);
		return value;
	}
	async function record<T>(tool: string, input: unknown, execute: (attribute: (grant: Grant) => void) => Promise<T>) {
		ensurePrivateDirectory(paths.stateDir, audit);
		const previous = readdirSync(audit)
			.filter((name) => /^\d+-[a-f0-9-]{36}\.json$/.test(name))
			.sort();
		for (const name of previous.slice(0, -499)) {
			try {
				unlinkSync(join(audit, name));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}
		const started = clock();
		const path = join(audit, `${started}-${randomUUID()}.json`);
		const base = {
			version: 1,
			session,
			profile,
			policy,
			tool,
			input: digest(input),
			started,
			backend: profile === "inspect" ? "linux-dirfd" : "linux-bubblewrap",
		};
		writeFilePrivateExclusive(path, JSON.stringify({ ...base, outcome: "pending" }), paths.stateDir);
		let source = "profile",
			grantId: string | undefined,
			outcome = "failed",
			result: string | undefined;
		let value: T;
		try {
			value = await execute((rule) => {
				source = rule.scope;
				grantId = rule.id;
			});
			outcome = "success";
			result = digest(value);
		} catch (error) {
			if (error instanceof Error && error.message === "SANDBOX_PATH_DENIED") outcome = "denied";
			if (error instanceof Error && error.message === "SANDBOX_CANCELLED") outcome = "cancelled";
			finish();
			throw error;
		}
		finish();
		return value;
		function finish() {
			try {
				writeFilePrivateAtomic(
					path,
					JSON.stringify({ ...base, source, grantId, outcome, result, ended: clock() }),
					paths.stateDir,
				);
			} catch {
				throw new Error("SANDBOX_RECEIPT_FAILED_EFFECTS_UNKNOWN");
			}
		}
	}
	return { rules, grant, revoke, read, record, policy, reviewer };
}
