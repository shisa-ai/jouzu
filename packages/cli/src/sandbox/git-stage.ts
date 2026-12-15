import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, link, lstat, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { deflateSync, inflateSync } from "node:zlib";

const maxIndexBytes = 768 * 1024;
const fd = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;
const hash = (data: Buffer) => createHash("sha1").update(data).digest("hex");
const denied = () => new Error("SANDBOX_PATH_DENIED");
export interface StageRequest {
	before: string;
	after: string;
	signal?: AbortSignal;
}

// Only publish the reviewed blob and the new index. The Git process has no writable host mounts.
export async function stageTracked(
	git: FileHandle,
	index: FileHandle,
	objects: FileHandle,
	file: FileHandle,
	request: StageRequest,
	build: () => Promise<string>,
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
		const updated = Buffer.from(await build(), "base64");
		if (
			updated.length < 32 ||
			updated.length > maxIndexBytes ||
			updated.toString("ascii", 0, 4) !== "DIRC" ||
			hash(updated.subarray(0, -20)) !== updated.subarray(-20).toString("hex")
		)
			throw denied();
		signal?.throwIfAborted();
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
