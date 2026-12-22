import { spawn, spawnSync } from "node:child_process";
import { closeSync, openSync, rmSync, statSync, truncateSync, writeSync } from "node:fs";
import { join } from "node:path";

const NAMESPACE = ["--user", "--map-root-user", "--mount"];
const MOUNT = 'mount -t tmpfs -o "size=$1" tmpfs "$2" && shift 2 && exec "$@"';
const namespaced = (size, directory, command) => [...NAMESPACE, "sh", "-c", MOUNT, "sh", size, directory, ...command];

/**
 * Why a private tmpfs cannot be mounted here, or undefined when it can. The mount needs no root and
 * is visible only inside its own namespace, so it can never fill or outlive a real filesystem.
 */
export function tmpfsUnavailable(directory) {
	if (process.platform !== "linux") return "a private tmpfs needs Linux user namespaces";
	const probe = spawnSync("unshare", namespaced("1m", directory, ["true"]), { encoding: "utf8", timeout: 10_000 });
	if (probe.status === 0) return undefined;
	return `cannot mount a private tmpfs: ${(probe.error?.message ?? probe.stderr).trim() || `exit ${probe.status}`}`;
}

/** Run a command with a fresh tmpfs of `size` mounted over `directory`. */
export function runOnTmpfs(size, directory, command, { env = process.env, timeout = 90_000 } = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn("unshare", namespaced(size, directory, command), {
			env,
			stdio: ["ignore", "pipe", "pipe"],
			timeout,
			killSignal: "SIGKILL",
		});
		let output = "";
		for (const stream of [child.stdout, child.stderr])
			stream.setEncoding("utf8").on("data", (text) => {
				output += text;
			});
		child.once("error", reject);
		child.once("close", (code, signal) => resolve({ code, signal, output }));
	});
}

/** Fill the filesystem until a write fails with ENOSPC, then leave `reserve` bytes free. Returns the release. */
export function fillDisk(directory, reserve = 0) {
	const path = join(directory, "filler");
	const descriptor = openSync(path, "wx");
	const chunk = Buffer.alloc(4096, "x");
	try {
		for (;;) writeSync(descriptor, chunk);
	} catch (error) {
		if (error.code !== "ENOSPC") throw error;
	} finally {
		closeSync(descriptor);
	}
	truncateSync(path, Math.max(0, statSync(path).size - reserve));
	return () => rmSync(path);
}
