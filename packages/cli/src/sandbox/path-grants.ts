import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { JouzuPaths } from "../paths.js";
import { ensurePrivateDirectory, writeFilePrivateAtomic, writeFilePrivateExclusive } from "../private-fs.js";
import { type Access, type ApprovalMode, isApprovalMode } from "./approval-mode.js";

/** A saved answer. Protected names and links are refused before any grant is considered. */
export interface PathGrant {
	id: string;
	/** A session answer stays in memory and ends when Jouzu closes. */
	scope: "session" | "project" | "global";
	kind: "file" | "folder";
	access: Access;
	path: string;
	/** The folder object that was approved. A folder put in its place does not inherit the grant. */
	folder: string;
	/** The project that asked, or "*" for every project. */
	project: string;
}
export type NewPathGrant = Omit<PathGrant, "id" | "project">;

const idPattern = /^[0-9a-f-]{36}$/;

/** Device numbers can change when a disk is mounted again. The inode and creation time do not. */
export const lasting = (identity: string) => identity.slice(identity.indexOf(":") + 1);

/** The folder whose identity a grant depends on. */
export const anchor = (grant: Pick<PathGrant, "kind" | "path">) =>
	grant.kind === "folder" ? grant.path : dirname(grant.path);

export function inside(folder: string, path: string) {
	const rel = relative(folder, path);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function grantCovers(grant: Pick<PathGrant, "kind" | "access" | "path">, access: Access, path: string) {
	if (access === "write" && grant.access !== "write") return false;
	return grant.kind === "folder" ? inside(grant.path, path) : grant.path === path;
}

/** Read a record only this user could have written. Anything else reads as null, a missing file as undefined. */
function record(path: string) {
	const info = lstatSync(path, { throwIfNoEntry: false });
	if (!info) return undefined;
	if (
		!info.isFile() ||
		info.nlink !== 1 ||
		info.size > 32768 ||
		(process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0))
	)
		return null;
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
}

type SavedMode = Exclude<ApprovalMode, "auto">;

/** The mode a project was left in. "auto" is never saved, so each launch has to choose it. */
export function savedMode(paths: JouzuPaths, project: string) {
	const path = join(paths.stateDir, "sandbox", "modes", `${project}.json`);
	return {
		load(): SavedMode | undefined {
			const entry = record(path);
			if (entry === undefined) return undefined;
			// A damaged record may have said "deny", so ask rather than fall back to the default.
			return isApprovalMode(entry?.mode) && entry.mode !== "auto" ? entry.mode : "ask";
		},
		save(mode: SavedMode) {
			writeFilePrivateAtomic(path, JSON.stringify({ mode }), paths.stateDir);
		},
	};
}

/** Saved answers live in Jouzu's private state, which no file tool can reach. */
export function pathGrants(paths: JouzuPaths, project: string) {
	const directory = join(paths.stateDir, "sandbox", "access");
	const temporary = new Map<string, PathGrant>();
	function load(name: string): PathGrant | undefined {
		const entry: PathGrant | null | undefined = record(join(directory, name));
		// An unreadable record grants nothing. It must not block access the user saved elsewhere.
		if (
			typeof entry?.id !== "string" ||
			!idPattern.test(entry.id) ||
			`${entry.id}.json` !== name ||
			(entry.scope !== "project" && entry.scope !== "global") ||
			(entry.kind !== "file" && entry.kind !== "folder") ||
			(entry.access !== "read" && entry.access !== "write") ||
			typeof entry.path !== "string" ||
			!isAbsolute(entry.path) ||
			typeof entry.folder !== "string" ||
			entry.project !== (entry.scope === "global" ? "*" : project)
		)
			return;
		return entry;
	}
	function list() {
		ensurePrivateDirectory(paths.stateDir, directory);
		const saved = readdirSync(directory)
			.filter((name) => name.endsWith(".json"))
			.flatMap((name) => load(name) ?? []);
		return [...temporary.values(), ...saved];
	}
	return {
		list,
		/** `added` is false when the same answer was already there, so undoing this one must leave it. */
		add(grant: NewPathGrant): { entry: PathGrant; added: boolean } {
			const same = list().find(
				(entry) =>
					entry.scope === grant.scope &&
					entry.kind === grant.kind &&
					entry.access === grant.access &&
					entry.path === grant.path &&
					entry.folder === grant.folder,
			);
			if (same) return { entry: same, added: false };
			const entry = { ...grant, id: randomUUID(), project: grant.scope === "global" ? "*" : project };
			if (grant.scope === "session") temporary.set(entry.id, entry);
			else writeFilePrivateExclusive(join(directory, `${entry.id}.json`), JSON.stringify(entry), paths.stateDir);
			return { entry, added: true };
		},
		remove(id: string): PathGrant | undefined {
			if (!idPattern.test(id)) return;
			const session = temporary.get(id);
			if (session) {
				temporary.delete(id);
				return session;
			}
			const entry = load(`${id}.json`);
			if (entry) unlinkSync(join(directory, `${id}.json`));
			return entry;
		},
	};
}
