import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { writeFilePrivateAtomic } from "../private-fs.js";
import type { Access } from "./policy.js";

/** The status entry that holds the mode. */
export const SANDBOX_STATUS = "jouzu-sandbox";

/** What happens when the policy says to ask. */
export const modes = ["ask", "auto", "deny"] as const;
export type Mode = (typeof modes)[number];
export const isMode = (value: unknown): value is Mode => modes.some((mode) => mode === value);

export interface Grant {
	id: string;
	path: string;
	access: Access;
}
export interface Saved {
	mode?: Exclude<Mode, "auto">;
	folders: Grant[];
}

const isGrant = (value: Partial<Grant> | null): value is Grant =>
	typeof value?.id === "string" &&
	typeof value.path === "string" &&
	isAbsolute(value.path) &&
	(value.access === "read" || value.access === "write");

/** One project's saved mode and folders. `auto` is never saved, so each launch has to choose it. */
export function savedAccess(stateDir: string, root: string) {
	const name = createHash("sha256").update(root).digest("hex");
	const path = join(stateDir, "sandbox", "projects", `${name}.json`);
	return {
		/** `damaged` means a file exists but cannot be used, so nothing in it applies. */
		load(): Saved & { damaged?: boolean } {
			if (!lstatSync(path, { throwIfNoEntry: false })) return { folders: [] };
			try {
				const entry = JSON.parse(readFileSync(path, "utf8")) as Partial<Saved>;
				if (!Array.isArray(entry.folders) || !entry.folders.every(isGrant)) throw new Error("folders");
				if (entry.mode !== undefined && entry.mode !== "ask" && entry.mode !== "deny") throw new Error("mode");
				return { ...(entry.mode ? { mode: entry.mode } : {}), folders: entry.folders };
			} catch {
				return { folders: [], damaged: true };
			}
		},
		save(saved: Saved) {
			writeFilePrivateAtomic(path, `${JSON.stringify({ root, ...saved }, null, 2)}\n`, stateDir);
		},
	};
}

export const newGrant = (path: string, access: Access): Grant => ({ id: randomUUID(), path, access });
