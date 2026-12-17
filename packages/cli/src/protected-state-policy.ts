import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";

/** Built-in tools that create or change a file named by their `path` argument. */
const FILE_WRITING_TOOLS = new Set(["write", "edit"]);

/**
 * The file a write to `path` reaches, following links as the operating system does. Missing folders
 * are kept as named, because the write tool creates them. A link whose target does not exist yet is
 * followed too: writing through it creates the target.
 */
function destination(path: string): string {
	try {
		return realpathSync.native(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const parent = dirname(path);
	if (parent === path) return path;
	const entry = join(destination(parent), basename(path));
	if (!lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) return entry;
	const link = readlinkSync(entry);
	// Joined as text: `..` applies to the folder a link leads to, so it cannot be collapsed first.
	const folder = isAbsolute(link) ? dirname(link) : dirname(entry) + sep + dirname(link);
	return destination(join(realpathSync.native(folder), basename(link)));
}

/** A path that cannot be looked up is compared as given; its write fails or reaches that path. */
export function destinationOrPath(path: string): string {
	try {
		return destination(path);
	} catch {
		return path;
	}
}

interface ProtectedStateOptions {
	stateDir?: string;
	cacheDir?: string;
	/** Pi's `resolveToCwd`, which the write and edit tools use. */
	resolvePath(path: string, cwd: string): string;
}

/**
 * Jouzu trusts what TextGuard and flow control saved: scan results, approvals, journals and holds. The
 * agent's file tools may read those records but not change them. Everything else in the state and cache
 * folders stays writable. This checks the path before the tool runs; shell commands and extensions run
 * with the user's own operating-system access and are not contained.
 */
export function createProtectedStateExtension(options: ProtectedStateOptions): InlineExtension {
	const fold = (path: string) =>
		process.platform === "win32" || process.platform === "darwin" ? path.toLowerCase() : path;
	const within = (root: string | undefined, target: string): string[] => {
		if (!root) return [];
		const path = relative(fold(destinationOrPath(resolve(root))), target);
		return isAbsolute(path) ? [] : path.split(sep);
	};
	const isProtected = (path: string): boolean => {
		const target = fold(destinationOrPath(path));
		if (within(options.cacheDir, target)[0] === "textguard") return true;
		const [folder, , , record] = within(options.stateDir, target);
		// A child agent keeps its own records beside its conversation: subagents/<parent>/<run>/.
		return (
			folder === "cua-driver-runtime" ||
			folder === "flow" ||
			(folder === "subagents" && (record === "flow" || record === "textguard-scans.json"))
		);
	};
	return {
		name: "jouzu-protected-state",
		factory(pi) {
			pi.on("tool_call", (event, ctx) => {
				if (!FILE_WRITING_TOOLS.has(event.toolName)) return;
				const path = (event.input as { path?: unknown } | undefined)?.path;
				if (typeof path !== "string") return;
				let target: string;
				try {
					target = options.resolvePath(path, ctx.cwd);
				} catch {
					// The tool rejects a path it cannot resolve, and says why.
					return;
				}
				if (isProtected(target))
					return {
						block: true,
						reason:
							"Access denied: write and edit cannot change Cua Driver files, TextGuard or flow-control records. Ask the user if one must change.",
					};
			});
		},
	};
}
