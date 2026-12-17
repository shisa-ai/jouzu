import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { constants, linkSync, lstatSync, mkdirSync, readlinkSync, renameSync, unlinkSync } from "node:fs";
import {
	type FileHandle,
	lstat,
	mkdir,
	open,
	opendir,
	readlink,
	realpath,
	symlink,
	unlink,
	writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type JouzuPaths, resolveJouzuPaths } from "../paths.js";
import { type StageRequest, stageTracked } from "./git-stage.js";

const privateNames = new Set([
	".git",
	".pi",
	".jouzu",
	".multiloop",
	".local",
	".cache",
	".agents",
	".codex",
	".mozilla",
	".thunderbird",
	".ssh",
	".gnupg",
	".aws",
	".gemini",
	".terraform.d",
	"gradle.properties",
	"oauth_creds.json",
	"credentials.tfrc.json",
	".azure",
	".kube",
	".docker",
	".config",
	".bash_history",
	".zsh_history",
	".python_history",
	".node_repl_history",
	".psql_history",
	".mysql_history",
	".npmrc",
	".netrc",
	".pypirc",
	".pgpass",
	".git-credentials",
	".gitconfig",
	"auth.json",
	"credentials",
	"credentials.json",
	".credentials.json",
	"credentials.toml",
]);
const privatePattern = /^(?:\.env(?:\.[\s\S]*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|[\s\S]*\.(?:pem|key|p12|pfx))$/i;
export function privateName(name: string) {
	return privateNames.has(name.toLowerCase()) || privatePattern.test(name);
}
export const readOnlyName =
	/^(?:\.bash.*|\.zsh.*|\.profile|\.git.*|\.vscode|\.idea|\.claude|\.cursor|AGENTS\.md|CLAUDE\.md|SKILL\.md|\.envrc)$/i;
const denied = () => new Error("SANDBOX_PATH_DENIED");
class SnapshotLimit extends Error {}
class GitControl extends Error {
	constructor() {
		super("SANDBOX_PATH_DENIED");
	}
}
export const generatedDirectories = ["node_modules", "dist", "target", "coverage", ".venv", "__pycache__"];
const fdPath = (file: FileHandle) => `/proc/self/fd/${file.fd}`;
const within = (root: string, path: string) => {
	const rel = relative(root, path);
	return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
};

// Bare repositories, separate Git directories and linked worktree records need not be named .git.
async function gitControl(directory: string) {
	const present = (name: string) =>
		lstat(join(directory, name)).then(
			() => true,
			(error) => {
				if (error.code === "ENOENT") return false;
				throw denied();
			},
		);
	return (await present("HEAD")) && ((await present("objects")) || (await present("commondir")));
}

/** Pin every component. Never reopen a validated pathname through the host working directory. */
export async function openInspection(directory: string, paths: JouzuPaths, implicitParent = false) {
	if (process.platform === "win32" || process.platform === "darwin") {
		if (implicitParent) throw denied();
		const { nativeInspection } = await import("./native-inspect.js");
		return nativeInspection(directory, paths, privateName, gitControl);
	}
	const { root, identity, close, read, list } = await openWorkspace(directory, paths, implicitParent);
	return { root, identity, close, read, list };
}
export async function openWorkspace(directory: string, paths: JouzuPaths, implicitParent = false) {
	if (process.platform !== "linux") throw new Error("SANDBOX_BACKEND_UNAVAILABLE");
	const root = await realpath(directory);
	const home = await realpath(homedir());
	if (root === "/tmp" || within(root, home) || root.split("/").some(privateName)) throw denied();
	const protectedRoots = new Set([
		"/proc",
		"/sys",
		"/dev",
		"/usr",
		"/etc",
		"/run",
		...Object.values(paths),
		...Object.values(resolveJouzuPaths({ env: {} })),
	]);
	for (const path of protectedRoots) {
		const canonical = await realpath(path).catch((error) => {
			if (error.code === "ENOENT") return resolve(path);
			throw error;
		});
		if (within(canonical, root) || within(root, canonical)) throw denied();
	}
	for (let ancestor = dirname(root); ancestor !== "/"; ancestor = dirname(ancestor)) {
		if (await gitControl(ancestor)) throw denied();
	}
	const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_RDONLY;
	const anchor = await open(root, flags | constants.O_DIRECTORY);
	const { dev: device, ino, birthtimeNs, uid, mode } = await anchor.stat({ bigint: true });
	const identity = `${device}:${ino}:${birthtimeNs}`;
	if (
		(implicitParent &&
			((!within(home, root) && !within("/tmp", root)) ||
				Number(uid) !== process.getuid?.() ||
				(mode & 0o022n) !== 0n)) ||
		(await realpath(fdPath(anchor)).catch(() => undefined)) !== root ||
		(await gitControl(fdPath(anchor)).catch(() => true))
	) {
		await anchor.close();
		throw denied();
	}
	// Keep the check and the mutation in one event-loop turn. The descriptor still selects the parent.
	function requireLocation(handle: FileHandle, expected: string) {
		if (readlinkSync(fdPath(handle)) !== expected) throw denied();
	}
	async function access<T>(path: string, dir: boolean | "create", fn: (file: FileHandle) => Promise<T>): Promise<T> {
		let cursor = anchor;
		try {
			if (await gitControl(fdPath(anchor))) throw denied();
			const target = resolve(root, path);
			if (!within(root, target)) throw denied();
			const parts = relative(root, target).split("/").filter(Boolean);
			for (const [i, name] of parts.entries()) {
				if (privateName(name)) throw denied();
				const directory = dir || i < parts.length - 1;
				const child = `${fdPath(cursor)}/${name}`;
				const childFlags = flags | (directory ? constants.O_DIRECTORY : 0);
				const next = await open(child, childFlags).catch(async (error) => {
					if (dir !== "create" || error.code !== "ENOENT") throw error;
					// Another write may create the same parent. Always reopen without following links.
					requireLocation(cursor, join(root, ...parts.slice(0, i)));
					try {
						mkdirSync(child, { mode: 0o700 });
					} catch (failure) {
						if ((failure as NodeJS.ErrnoException).code !== "EEXIST") throw failure;
					}
					return open(child, childFlags);
				});
				if (cursor !== anchor) await cursor.close();
				cursor = next;
				if (directory && (await gitControl(fdPath(cursor)))) throw new GitControl();
				const stat = await cursor.stat();
				if (BigInt(stat.dev) !== device || (!directory && (!stat.isFile() || stat.nlink !== 1))) throw denied();
			}
			if (!dir && cursor === anchor) throw denied();
			return await fn(cursor);
		} catch (error) {
			if (
				error instanceof GitControl ||
				error instanceof SnapshotLimit ||
				(error instanceof Error && error.name === "AbortError")
			)
				throw error;
			throw denied();
		} finally {
			if (cursor !== anchor) await cursor.close();
		}
	}
	// The review runner gets descriptors, never a path it must resolve again on the host.
	async function review(
		path: string,
		run: (name: string, file: number, index: number, objects: number, parent?: string) => Promise<string>,
		stage?: StageRequest,
	) {
		const name = relative(root, resolve(root, path));
		if (stage) checkWrite(resolve(root, path));
		return access(name, false, async (file) => {
			const handles: FileHandle[] = [];
			async function pin(parent: FileHandle, part: string, directory: boolean) {
				const handle = await open(join(fdPath(parent), part), flags | (directory ? constants.O_DIRECTORY : 0));
				handles.push(handle);
				const stat = await handle.stat({ bigint: true });
				if (stat.dev !== device || (!directory && (!stat.isFile() || stat.nlink !== 1n))) throw denied();
				return handle;
			}
			try {
				const git = await pin(anchor, ".git", true);
				const index = await pin(git, "index", false);
				const objects = await pin(git, "objects", true);
				const build = async (parent?: string) => {
					const result = await run(name, file.fd, index.fd, objects.fd, parent);
					if (stage) {
						requireLocation(git, join(root, ".git"));
						requireLocation(file, join(root, name));
					}
					return result;
				};
				return await (stage ? stageTracked(git, index, objects, file, stage, build) : build());
			} finally {
				await Promise.all(handles.map((handle) => handle.close()));
			}
		});
	}
	async function snapshot(
		dest: string,
		omit: ReadonlySet<string>,
		budget: { bytes: number; entries: number },
		signal?: AbortSignal,
	) {
		const commands = new Map<string, string>();
		const executables = new Set<string>();
		async function visit(path: string, out: string, depth: number) {
			if (depth > 64) throw new SnapshotLimit("SANDBOX_COPY_DEPTH_LIMIT");
			await access(path, true, async (dir) => {
				if (depth) await mkdir(out);
				for await (const entry of await opendir(fdPath(dir))) {
					signal?.throwIfAborted();
					if (--budget.entries < 0) throw new SnapshotLimit("SANDBOX_COPY_ENTRY_LIMIT");
					if (entry.isDirectory() && omit.has(entry.name)) continue;
					if (privateName(entry.name)) continue;
					if (
						entry.isSymbolicLink() &&
						!omit.has("node_modules") &&
						basename(path) === ".bin" &&
						basename(dirname(path)) === "node_modules"
					) {
						const link = await readlink(join(fdPath(dir), entry.name));
						const [parent, ...parts] = link.split("/");
						if (parent === ".." && parts.length && parts.every((part) => part && part !== "." && part !== ".."))
							commands.set(join(out, entry.name), link);
					}
					if (!entry.isDirectory() && !entry.isFile()) continue;
					const src = join(path, entry.name),
						target = join(out, entry.name);
					if (entry.isDirectory()) {
						await visit(src, target, depth + 1).catch((error) => {
							if (!(error instanceof GitControl)) throw error;
						});
						continue;
					}
					const stat = await lstat(join(fdPath(dir), entry.name));
					if (stat.nlink !== 1) continue;
					await access(src, false, async (file) => {
						const { size, mode } = await file.stat();
						budget.bytes -= size;
						if (budget.bytes < 0) throw new SnapshotLimit("SANDBOX_COPY_BYTE_LIMIT");
						const bytes = Buffer.alloc(size);
						let off = 0;
						while (off < size) {
							const { bytesRead } = await file.read(bytes, off, size - off, off);
							if (!bytesRead) throw denied();
							off += bytesRead;
						}
						await writeFile(target, bytes, { flag: "wx", mode: mode & 0o700 });
						if (!omit.has("node_modules") && mode & 0o100) executables.add(target);
					});
				}
			});
		}
		await visit(root, dest, 0);
		// Only recreate single-hop npm commands after all regular files are staged. Never resolve a link on the host.
		for (const [command, link] of commands) {
			signal?.throwIfAborted();
			if (executables.has(join(dirname(command), link))) await symlink(link, command);
		}
	}
	function checkWrite(target: string) {
		const parts = relative(root, target).split("/");
		if (
			!within(root, target) ||
			target === root ||
			parts.length > 65 ||
			target.split("/").some((part) => readOnlyName.test(part)) ||
			parts.some((part) => privateName(part) || part.includes("\0") || Buffer.byteLength(part) > 255)
		)
			throw denied();
		requireLocation(anchor, root);
	}
	async function write(
		path: string,
		content: string,
		expected?: { ino: bigint; ctimeNs: bigint; size: bigint } | null,
		signal?: AbortSignal,
	) {
		const target = resolve(root, path),
			name = basename(target);
		checkWrite(target);
		if (Buffer.byteLength(content) > 4 * 1024 * 1024) throw denied();
		await access(dirname(target), expected === undefined ? "create" : true, async (parent) => {
			const dest = join(fdPath(parent), name);
			const stat = await lstat(dest).catch((error) => {
				if (error.code !== "ENOENT") throw error;
				return undefined;
			});
			if (stat && (!stat.isFile() || stat.nlink !== 1 || BigInt(stat.dev) !== device)) throw denied();
			const temporary = join(fdPath(parent), `.jz-${randomUUID()}`);
			requireLocation(parent, dirname(target));
			const file = await open(temporary, "wx", 0o600);
			try {
				try {
					await file.writeFile(content);
					if (stat) await file.chmod(stat.mode & 0o777);
				} finally {
					await file.close();
				}
				requireLocation(parent, dirname(target));
				if (expected) {
					const current = lstatSync(dest, { bigint: true });
					if (current.ino !== expected.ino || current.ctimeNs !== expected.ctimeNs || current.size !== expected.size)
						throw denied();
				}
				signal?.throwIfAborted();
				if (expected === null) {
					// A newly generated file must never replace a file created during the command.
					linkSync(temporary, dest);
					unlinkSync(temporary);
				} else renameSync(temporary, dest);
			} catch (error) {
				await unlink(temporary).catch(() => {});
				throw error;
			}
		});
	}
	async function readText(file: FileHandle) {
		const version = await file.stat({ bigint: true });
		if (version.size > 4n * 1024n * 1024n) throw denied();
		const original = Buffer.alloc(Number(version.size));
		let offset = 0;
		while (offset < original.length) {
			const { bytesRead } = await file.read(original, offset, original.length - offset, offset);
			if (!bytesRead) throw denied();
			offset += bytesRead;
		}
		const current = await file.stat({ bigint: true });
		if (current.ctimeNs !== version.ctimeNs || current.size !== version.size || !isUtf8(original)) throw denied();
		return { original, version };
	}
	return {
		root,
		identity,
		write,
		async generate(path: string, produce: () => Promise<string>, signal?: AbortSignal) {
			const target = resolve(root, path);
			checkWrite(target);
			const exists = await access(dirname(target), true, async (parent) => {
				const info = lstatSync(join(fdPath(parent), basename(target)), { throwIfNoEntry: false });
				return info !== undefined;
			});
			const prior = exists ? await access(target, false, readText) : null;
			if (prior?.original.includes(0)) throw denied();
			const content = await produce();
			if (signal?.aborted) throw new Error("SANDBOX_CANCELLED");
			await write(target, content, prior?.version ?? null, signal);
			return JSON.stringify({ written: path, bytes: Buffer.byteLength(content) });
		},
		async edit(path: string, transform: (original: Buffer) => Promise<string>, signal?: AbortSignal) {
			checkWrite(resolve(root, path));
			const { original, version } = await access(path, false, readText);
			if (original.includes(0)) throw denied();
			const content = await transform(original);
			if (signal?.aborted) throw new Error("SANDBOX_CANCELLED");
			await write(path, content, version, signal);
		},
		review,
		snapshot,
		close: () => anchor.close(),
		read: async (path: string) => (await access(path, false, readText)).original.toString("utf8"),
		list: (path: string) =>
			access(path, true, async (file) => {
				const entries: string[] = [];
				for await (const item of await opendir(fdPath(file))) {
					if (privateName(item.name) || (!item.isFile() && !item.isDirectory())) continue;
					const child = resolve(root, path, item.name);
					if (await access(child, item.isDirectory(), async () => true).catch(() => false))
						entries.push(item.name + (item.isDirectory() ? "/" : ""));
					if (entries.length >= 500) break;
				}
				return entries;
			}),
	};
}
export type Inspection = Awaited<ReturnType<typeof openInspection>>;
