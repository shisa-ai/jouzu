import { constants } from "node:fs";
import { type FileHandle, open, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { type JouzuPaths, resolveJouzuPaths } from "../paths.js";

const privateName =
	/^(?:\.git|\.pi|\.jouzu|\.agents|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.config|\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|auth\.json|credentials(?:\.json)?|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx))$/i;
const denied = () => new Error("SANDBOX_PATH_DENIED");
const fdPath = (file: FileHandle) => `/proc/self/fd/${file.fd}`;
const within = (root: string, path: string) => {
	const rel = relative(root, path);
	return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
};

/** Pin every component. Never reopen a validated pathname through the host working directory. */
export async function openInspection(directory: string, paths: JouzuPaths) {
	if (process.platform !== "linux") throw new Error("SANDBOX_BACKEND_UNAVAILABLE");
	const root = await realpath(directory);
	const home = await realpath(homedir());
	if (within(root, home) || root.split("/").some((part) => privateName.test(part))) throw denied();
	const protectedRoots = new Set([
		"/proc",
		"/sys",
		"/dev",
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
	const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_RDONLY;
	const anchor = await open(root, flags | constants.O_DIRECTORY);
	const device = (await anchor.stat()).dev;
	if ((await realpath(fdPath(anchor)).catch(() => undefined)) !== root) {
		await anchor.close();
		throw denied();
	}
	async function access<T>(path: string, dir: boolean, fn: (file: FileHandle) => Promise<T>): Promise<T> {
		let cursor = anchor;
		try {
			const target = resolve(root, path);
			if (!within(root, target)) throw denied();
			const parts = relative(root, target).split("/").filter(Boolean);
			for (const [i, name] of parts.entries()) {
				if (privateName.test(name)) throw denied();
				const directory = dir || i < parts.length - 1;
				const next = await open(`${fdPath(cursor)}/${name}`, flags | (directory ? constants.O_DIRECTORY : 0));
				if (cursor !== anchor) await cursor.close();
				cursor = next;
				const stat = await cursor.stat();
				if (stat.dev !== device || (!directory && (!stat.isFile() || stat.nlink !== 1))) throw denied();
			}
			if (!dir && cursor === anchor) throw denied();
			return await fn(cursor);
		} catch {
			throw denied();
		} finally {
			if (cursor !== anchor) await cursor.close();
		}
	}
	return {
		root,
		close: () => anchor.close(),
		read: (path: string) =>
			access(path, false, async (file) => {
				const limit = 4 * 1024 * 1024;
				const size = (await file.stat()).size;
				if (size > limit) throw denied();
				const data = Buffer.alloc(size);
				let offset = 0;
				while (offset < size) {
					const { bytesRead } = await file.read(data, offset, size - offset, offset);
					if (!bytesRead) break;
					offset += bytesRead;
				}
				return data.toString("utf8", 0, offset);
			}),
		list: (path: string) =>
			access(path, true, async (file) => {
				const entries: string[] = [];
				for await (const item of await opendir(fdPath(file))) {
					if (privateName.test(item.name) || (!item.isFile() && !item.isDirectory())) continue;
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
