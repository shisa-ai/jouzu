import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { JouzuPaths } from "../paths.js";
import type { Access, ApprovalMode } from "./approval-mode.js";
import { type Inspection, openInspection, openWorkspace, privateName, readOnlyName } from "./inspect.js";
import { openNativeCommand, validateOfflineSettings } from "./native-command.js";
import { nativePrivateName, publishNative } from "./native-inspect.js";
import { changePreview } from "./preview.js";
import { openRestricted } from "./restricted.js";

const denied = () => new Error("SANDBOX_PATH_DENIED");
const invalid = () => new Error("SANDBOX_INVALID_PATH");
const cancelled = () => new Error("SANDBOX_CANCELLED");
const win = process.platform === "win32";
/** One use, a saved answer for a path, or a mode that also answers later requests. */
export type Decision =
	| "once"
	| { kind: "file" | "folder"; path: string; scope: "session" | "project" | "global" }
	| { mode: Extract<ApprovalMode, "auto-read" | "auto"> };
export type Request = {
	action: "read" | "list" | "write" | "edit";
	path: string;
	root: string;
	/** Folders the user can allow, nearest first. */
	folders: readonly string[];
	before?: string | null;
	after?: string;
};
export type Approval = (request: Readonly<Request>, signal: AbortSignal) => Promise<Decision | undefined>;
export type Change = string | ((original: Buffer) => Promise<string>);
export interface Authority {
	/** Whether the mode or a saved answer already allows this. Throws when external access is off. */
	covers(access: Access, path: string): Promise<boolean>;
	settle(decision: Decision, access: Access, path: string): Promise<void>;
}
/** A folder grant can widen to a parent folder, such as the root of another repository. */
const maxFolders = 6;

export async function openProject(directory: string, paths: JouzuPaths) {
	if (process.platform === "linux") validateOfflineSettings(true);
	const view =
		process.platform === "linux"
			? await openRestricted(directory, paths)
			: await openNativeCommand(directory, paths, true);
	const lifetime = new AbortController();
	return {
		...view,
		projectMode: true as const,
		lifetime: lifetime.signal,
		async close() {
			lifetime.abort();
			await view.close();
		},
	};
}
export type Project = Awaited<ReturnType<typeof openProject>>;

// Decide on a lexical path first. The pinned broker must independently verify
// every component; a failed local operation is never retried as an exception.
export function target(root: string, path: string, write = false) {
	if (!path || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(path) || Buffer.byteLength(path) > 4096) throw invalid();
	const absolute = isAbsolute(path);
	if (win && (absolute ? !/^[a-z]:[\\/]/i.test(path) : path.includes(":"))) throw invalid();
	const parts = path.split(win ? /[\\/]/u : "/");
	if (parts.includes("..") || (!win && path.includes("\\"))) throw invalid();
	const file = resolve(root, path);
	const rel = relative(root, file);
	const external = isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
	if (external && (!absolute || file !== path)) throw invalid();
	if (
		file
			.split(sep)
			.some(
				(part, i) =>
					privateName(part) ||
					(process.platform !== "linux" && nativePrivateName(part)) ||
					(write && readOnlyName.test(part)) ||
					(i > 0 && (/[.: ]$/.test(part) || part.includes(":"))),
			)
	)
		throw new Error("SANDBOX_PROTECTED_PATH");
	if (write && !rel) throw denied();
	return { file, external };
}

// Bind pending decisions to the same file, including replacement with identical text.
export async function fileVersion(file: string) {
	const info = await lstat(file, { bigint: true }).catch((error) => {
		if (error.code === "ENOENT") return undefined;
		throw denied();
	});
	if (!info) return null;
	if (!info.isFile() || info.nlink !== 1n || info.size > 4194304n) throw denied();
	return [info.dev, info.ino, info.birthtimeNs, info.ctimeNs, info.mtimeNs, info.size].join(":");
}

export async function pinned(directory: string, paths: JouzuPaths) {
	if ((await realpath(directory).catch(() => null)) !== directory) throw denied();
	const handle = await openInspection(directory, paths).catch(() => {
		throw new Error("SANDBOX_INELIGIBLE_DIRECTORY");
	});
	if (handle.root !== directory) {
		await handle.close();
		throw denied();
	}
	return handle;
}

async function verify(view: Inspection, paths: JouzuPaths) {
	const check = await pinned(view.root, paths);
	try {
		if (check.identity !== view.identity) throw denied();
	} finally {
		await check.close();
	}
}

export function projectPolicy(view: Inspection, paths: JouzuPaths, lifetime: AbortSignal, authority: Authority) {
	let prompt: Approval | undefined;
	let tail = Promise.resolve();
	// Queue the entire decision, including saving it, so one answer can settle
	// every waiting request it covers.
	function enqueue<T>(signal: AbortSignal | undefined, run: () => Promise<T>) {
		const channel = prompt;
		const stop = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
		if (stop.aborted) return Promise.reject<T>(cancelled());
		return new Promise<T>((resolve, reject) => {
			const cancel = () => reject(cancelled());
			stop.addEventListener("abort", cancel, { once: true });
			tail = tail.then(async () => {
				stop.removeEventListener("abort", cancel);
				if (stop.aborted) return cancel();
				if (channel !== prompt) return reject(denied());
				// Once running, let the operation finish cleanup before settling.
				try {
					resolve(await run());
				} catch (error) {
					reject(error);
				}
			});
		});
	}
	async function eligible(folder: string) {
		const folders: string[] = [];
		for (let at = folder; folders.length < maxFolders; at = dirname(at)) {
			const handle = await pinned(at, paths).catch(() => undefined);
			if (!handle) break;
			await handle.close();
			folders.push(at);
		}
		return folders;
	}
	async function ask(request: Omit<Request, "root" | "folders">, signal?: AbortSignal) {
		const channel = prompt;
		if (!channel) throw new Error("SANDBOX_APPROVAL_REQUIRED");
		await verify(view, paths);
		const stop = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
		const folders = await eligible(request.action === "list" ? request.path : dirname(request.path));
		if (stop.aborted) throw cancelled();
		const answer = await channel(Object.freeze({ ...request, root: view.root, folders }), stop);
		if (stop.aborted) throw cancelled();
		if (!answer || channel !== prompt) throw denied();
		await verify(view, paths);
		if (stop.aborted) throw cancelled();
		return answer;
	}
	async function list(path: string, signal?: AbortSignal) {
		const { file, external } = target(view.root, path);
		if (!external) return view.list(path);
		const covered = await authority.covers("read", file);
		if (!covered && !prompt) throw new Error("SANDBOX_APPROVAL_REQUIRED");
		const other = await pinned(file, paths);
		try {
			if (!covered)
				await enqueue(signal, async () => {
					if (await authority.covers("read", file)) return;
					const answer = await ask({ action: "list", path: file }, signal);
					// Save the answer only if it is still about the folder that was shown.
					await verify(other, paths);
					await authority.settle(answer, "read", file);
				});
			await verify(other, paths);
			const names = await other.list(".");
			if (signal?.aborted || lifetime.aborted) throw cancelled();
			return names;
		} finally {
			await other.close();
		}
	}
	async function change(path: string, change: Change, read: (path: string) => Promise<string>, signal?: AbortSignal) {
		const { file, external } = target(view.root, path, true);
		const stop = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
		if (stop.aborted) throw cancelled();
		const covered = !external || (await authority.covers("write", file));
		if (!covered && !prompt) throw new Error("SANDBOX_APPROVAL_REQUIRED");
		const parent = external ? await pinned(dirname(file), paths) : view;
		try {
			// Check the parent before path-based lstat. The version is a stale-change
			// check, not authority: the broker independently verifies file handles.
			const directory = dirname(file);
			const checked = directory === parent.root ? parent : await pinned(directory, paths);
			let version: string | null;
			try {
				version = await fileVersion(file);
			} finally {
				if (checked !== parent) await checked.close();
			}
			if (version === null && typeof change !== "string") throw denied();
			// The original stays local: it is compared and shown to the user, not returned to the model.
			const original = version === null ? null : await parent.read(file);
			let content: string;
			try {
				if (original?.includes("\0")) throw denied();
				content = typeof change === "string" ? change : await change(Buffer.from(original ?? ""));
				if (content.includes("\0") || /\p{Cs}/u.test(content) || Buffer.byteLength(content) > 4 << 20) throw denied();
				if (!covered) changePreview(original, content);
			} catch (error) {
				// Why an edit failed reveals whether its text is in the file, so the model
				// learns that only with permission to read it.
				if (external && typeof change !== "string" && !stop.aborted) await read(file);
				throw error;
			}
			if (external && !(await authority.covers("write", file)))
				await enqueue(stop, async () => {
					await verify(parent, paths);
					if ((await fileVersion(file)) !== version) throw denied();
					if (await authority.covers("write", file)) return;
					if (!prompt) throw new Error("SANDBOX_APPROVAL_REQUIRED");
					const action = typeof change === "string" ? "write" : "edit";
					const answer = await ask({ action, path: file, before: original, after: content }, stop);
					// A change that is now stale is refused, and must not leave access behind.
					await verify(parent, paths);
					if ((await fileVersion(file)) !== version) throw denied();
					await authority.settle(answer, "write", file);
				});
			await verify(parent, paths);
			if (external && (await fileVersion(file)) !== version) throw denied();
			if (stop.aborted) throw cancelled();
			if (process.platform === "linux") {
				const workspace = await openWorkspace(parent.root, paths);
				try {
					if (workspace.identity !== parent.identity || stop.aborted) throw denied();
					if (original === null)
						await workspace.write(file, content, null, stop).catch((error) => {
							if (error.code === "EEXIST") throw denied();
							throw error;
						});
					else
						await workspace.edit(
							file,
							async (current) => {
								if (!current.equals(Buffer.from(original))) throw denied();
								return content;
							},
							stop,
						);
				} finally {
					await workspace.close();
				}
			} else {
				const expected = original === null ? "" : createHash("sha256").update(original).digest("hex");
				await publishNative(
					parent.root,
					parent.identity,
					relative(parent.root, file).split(sep).join("/"),
					expected,
					content,
					stop,
				);
			}
		} finally {
			if (external) await parent.close();
		}
	}
	return {
		ask,
		list,
		change,
		setApproval(channel?: Approval) {
			prompt = channel;
		},
		enqueue,
		canAsk: () => !!prompt,
	};
}
