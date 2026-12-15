import { createHash, randomUUID } from "node:crypto";
import { constants, readlinkSync, renameSync } from "node:fs";
import { type FileHandle, link, lstat, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";

const maxIndexBytes = 768 * 1024;
const fd = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;
const hash = (data: Buffer) => createHash("sha1").update(data).digest("hex");
const denied = () => new Error("SANDBOX_PATH_DENIED");
export function validBranch(branch: string) {
	return (
		branch.length <= 128 &&
		!branch.includes("..") &&
		branch
			.split("/")
			.every((part) => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part) && !part.endsWith(".") && !part.endsWith(".lock"))
	);
}
export interface CommitIdentity {
	branch: string;
	author: string;
}
export interface StageRequest {
	commit?: CommitIdentity & { message: string };
	before: string;
	after: string;
	signal?: AbortSignal;
}

// Check the working file under the index lock. Git has no writable host mounts.
export async function stageTracked(
	git: FileHandle,
	index: FileHandle,
	objects: FileHandle,
	file: FileHandle,
	request: StageRequest,
	build: (parent?: string) => Promise<string>,
) {
	const { before, after, signal } = request;
	if (!/^[a-f0-9]{40}$/.test(before) || !/^[a-f0-9]{40}$/.test(after) || before === after) throw denied();
	const info = await index.stat({ bigint: true });
	const lockPath = `${fd(git)}/index.lock`;
	const lock = await open(lockPath, "wx", 0o600);
	let published = false;
	try {
		const current = await lstat(`${fd(git)}/index`, { bigint: true });
		if (info.dev !== current.dev || info.ino !== current.ino || info.size > BigInt(maxIndexBytes)) throw denied();
		const size = (await file.stat()).size;
		if (size > 4 * 1024 * 1024) throw denied();
		const bytes = Buffer.alloc(size);
		if ((await file.read(bytes, 0, size, 0)).bytesRead !== size) throw denied();
		const blob = Buffer.concat([Buffer.from(`blob ${size}\0`), bytes]);
		if (hash(blob) !== after) throw denied();
		if (request.commit) return await commitTracked(git, objects, blob, request.commit, build, signal);
		const updated = Buffer.from(await build(), "base64");
		if (
			updated.length < 32 ||
			updated.length > maxIndexBytes ||
			updated.toString("ascii", 0, 4) !== "DIRC" ||
			hash(updated.subarray(0, -20)) !== updated.subarray(-20).toString("hex")
		)
			throw denied();
		signal?.throwIfAborted();
		await publish(objects, blob);
		await lock.writeFile(updated);
		await lock.chmod(Number(info.mode & 0o777n));
		await lock.sync();
		signal?.throwIfAborted();
		await rename(lockPath, `${fd(git)}/index`);
		published = true;
		return after;
	} finally {
		await lock.close();
		if (!published) await unlink(lockPath);
	}
}
async function publish(objects: FileHandle, blob: Buffer) {
	const after = hash(blob);
	const dir = `${fd(objects)}/${after.slice(0, 2)}`;
	await mkdir(dir, { mode: 0o700 }).catch((error) => {
		if (error.code !== "EEXIST") throw error;
	});
	const bucket = await open(dir, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY);
	try {
		if ((await bucket.stat()).dev !== (await objects.stat()).dev) throw denied();
		const temp = `${fd(bucket)}/tmp_obj_${randomUUID()}`;
		const target = `${fd(bucket)}/${after.slice(2)}`;
		await writeFile(temp, deflateSync(blob), { flag: "wx", mode: 0o444 });
		try {
			await link(temp, target).catch(async (error) => {
				if (error.code !== "EEXIST") throw error;
				const existing = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
				try {
					const stat = await existing.stat();
					if (!stat.isFile() || stat.nlink !== 1 || stat.size > blob.length + 65536) throw denied();
					const packed = Buffer.alloc(stat.size);
					if (
						(await existing.read(packed)).bytesRead !== stat.size ||
						!inflateSync(packed, { maxOutputLength: blob.length }).equals(blob)
					)
						throw denied();
				} finally {
					await existing.close();
				}
			});
		} finally {
			await unlink(temp);
		}
	} finally {
		await bucket.close();
	}
	return after;
}

const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
async function readRef(dir: FileHandle, name: string) {
	const file = await open(`${fd(dir)}/${name}`, flags);
	try {
		const info = await file.stat();
		if (!info.isFile() || info.nlink !== 1 || info.dev !== (await dir.stat()).dev || info.size > 256) throw denied();
		const data = Buffer.alloc(info.size);
		if ((await file.read(data)).bytesRead !== info.size) throw denied();
		return data.toString("utf8");
	} finally {
		await file.close();
	}
}

// Keep HEAD, the selected loose branch and the index locked throughout the offline comparison.
async function commitTracked(
	git: FileHandle,
	objects: FileHandle,
	blob: Buffer,
	{ branch, author, message }: CommitIdentity & { message: string },
	build: (parent: string) => Promise<string>,
	signal?: AbortSignal,
) {
	if (!validBranch(branch) || !message.trim() || message.includes("\0") || Buffer.byteLength(message) > 16384)
		throw denied();
	const headLock = `${fd(git)}/HEAD.lock`;
	const head = await open(headLock, "wx", 0o600);
	const handles: FileHandle[] = [];
	try {
		for (const state of [
			"MERGE_HEAD",
			"CHERRY_PICK_HEAD",
			"REVERT_HEAD",
			"REBASE_HEAD",
			"rebase-merge",
			"rebase-apply",
			"sequencer",
			"BISECT_START",
			"commondir",
			"AUTO_MERGE",
			"MERGE_MSG",
			"SQUASH_MSG",
		]) {
			await lstat(`${fd(git)}/${state}`).then(
				() => {
					throw denied();
				},
				(error) => {
					if (error.code !== "ENOENT") throw error;
				},
			);
		}
		let dir = git;
		const parts = branch.split("/");
		const leaf = parts.pop();
		if (!leaf) throw denied();
		const expectedDir = join(readlinkSync(fd(git)), "refs", "heads", ...parts);
		for (const part of ["refs", "heads", ...parts]) {
			dir = await open(`${fd(dir)}/${part}`, flags | constants.O_DIRECTORY);
			handles.push(dir);
			if ((await dir.stat()).dev !== (await git.stat()).dev) throw denied();
		}
		const target = `${fd(dir)}/${leaf}`;
		const lock = `${target}.lock`;
		const ref = await open(lock, "wx", 0o600);
		let moved = false;
		try {
			const expected = `ref: refs/heads/${branch}\n`;
			if ((await readRef(git, "HEAD")) !== expected) throw denied();
			const current = await readRef(dir, leaf);
			if (!/^[a-f0-9]{40}\n$/.test(current)) throw denied();
			const parent = current.slice(0, -1);
			const [tree, ...entries] = (await build(parent)).trimEnd().split("\n");
			if (!/^[a-f0-9]{40}$/.test(tree) || !entries.length) throw denied();
			signal?.throwIfAborted();
			await publish(objects, blob);
			for (const entry of entries) {
				const [id, data] = entry.split(" ");
				const raw = Buffer.from(data, "base64");
				const object = Buffer.concat([Buffer.from(`tree ${raw.length}\0`), raw]);
				if (hash(object) !== id) throw denied();
				await publish(objects, object);
			}
			if (!entries[0].startsWith(`${tree} `)) throw denied();
			const who = `${author} ${Math.floor(Date.now() / 1000)} +0000`;
			const content = Buffer.from(
				`tree ${tree}\nparent ${parent}\nauthor ${who}\ncommitter ${who}\n\n${message.trim()}\n`,
			);
			const id = await publish(objects, Buffer.concat([Buffer.from(`commit ${content.length}\0`), content]));
			await ref.writeFile(`${id}\n`);
			await ref.sync();
			if ((await readRef(git, "HEAD")) !== expected || (await readRef(dir, leaf)) !== current) throw denied();
			signal?.throwIfAborted();
			if (readlinkSync(fd(dir)) !== expectedDir) throw denied();
			renameSync(lock, target);
			moved = true;
			return id;
		} finally {
			await ref.close();
			if (!moved) await unlink(lock);
		}
	} finally {
		await head.close();
		await unlink(headLock);
		await Promise.all(handles.map((handle) => handle.close()));
	}
}
