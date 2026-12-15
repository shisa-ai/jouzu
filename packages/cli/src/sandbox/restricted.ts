import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import type { JouzuPaths } from "../paths.js";
import { generatedDirectories, openWorkspace } from "./inspect.js";

// No live project mount. Commands only see a filtered, read-only export and a private build tree.
async function execute(source: string, command: string, signal?: AbortSignal): Promise<string> {
	if (signal?.aborted) throw new Error("SANDBOX_CANCELLED");
	const args = [
		"--unshare-all",
		"--unshare-user",
		"--disable-userns",
		"--new-session",
		"--die-with-parent",
		"--cap-drop",
		"ALL",
		"--ro-bind",
		"/usr/bin",
		"/usr/bin",
		"--ro-bind",
		"/usr/lib",
		"/usr/lib",
		"--ro-bind-try",
		"/usr/lib64",
		"/usr/lib64",
		"--ro-bind",
		"/usr/share",
		"/usr/share",
		"--ro-bind-try",
		"/usr/include",
		"/usr/include",
		"--symlink",
		"usr/bin",
		"/bin",
		"--symlink",
		"usr/lib",
		"/lib",
		"--symlink",
		"usr/lib64",
		"/lib64",
		"--proc",
		"/proc",
		"--dev",
		"/dev",
		"--size",
		"268435456",
		"--tmpfs",
		"/tmp",
		"--dir",
		"/tmp/home",
		"--ro-bind",
		source,
		"/src",
		"--size",
		"536870912",
		"--tmpfs",
		"/work",
		"--chdir",
		"/work",
		"--clearenv",
		"--setenv",
		"HOME",
		"/tmp/home",
		"--setenv",
		"PATH",
		"/usr/bin",
		"--setenv",
		"LANG",
		"C.UTF-8",
		"--",
		"/usr/bin/prlimit",
		"--nproc=256",
		"--as=4294967296",
		"--fsize=134217728",
		"--core=0",
		"--nofile=1024",
		"--",
		"/bin/bash",
		"--noprofile",
		"--norc",
		"-c",
		'cp -R /src/. . && exec /bin/bash --noprofile --norc -c "$1"',
		"jouzu",
		command,
	];
	return new Promise((resolve, reject) => {
		const child = spawn("/usr/bin/bwrap", args, { cwd: "/", env: {}, stdio: ["ignore", "pipe", "pipe"] });
		let failure: string | undefined;
		const chunks: Buffer[] = [];
		let length = 0;
		const stop = (reason: string) => {
			failure ??= reason;
			child.kill("SIGKILL");
		};
		const abort = () => stop("SANDBOX_CANCELLED");
		const timer = setTimeout(() => stop("SANDBOX_TIMEOUT"), 120000);
		signal?.addEventListener("abort", abort, { once: true });
		const collect = (data: Buffer) => {
			length += data.length;
			if (length > 1024 * 1024) stop("SANDBOX_OUTPUT_LIMIT");
			else chunks.push(data);
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		child.once("error", () => {
			failure ??= "SANDBOX_BACKEND_UNAVAILABLE";
		});
		child.once("close", (code) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			if (failure) return reject(new Error(failure));
			const output = Buffer.concat(chunks).toString();
			if (code !== 0) return reject(new Error(`SANDBOX_EXIT_${code}: ${output}`));
			resolve(output);
		});
	});
}
export async function openRestricted(directory: string, paths: JouzuPaths) {
	const omit = new Set(generatedDirectories);
	const include = process.env.JOUZU_SANDBOX_INCLUDE;
	if (include)
		for (const name of include.split(",")) if (!omit.delete(name)) throw new Error("SANDBOX_INVALID_INCLUDE");
	const workspace = await openWorkspace(directory, paths);
	async function shell(command: string, signal?: AbortSignal, probe = false) {
		const source = await mkdtemp("/tmp/jz-source-");
		try {
			if (!probe)
				await workspace.snapshot(source, omit, signal).catch((error) => {
					if (signal?.aborted) throw new Error("SANDBOX_CANCELLED");
					throw error;
				});
			return await execute(source, command, signal);
		} finally {
			await rm(source, { recursive: true, force: true });
		}
	}
	try {
		await shell("true", undefined, true);
	} catch {
		await workspace.close();
		throw new Error("SANDBOX_BACKEND_UNAVAILABLE");
	}
	return {
		root: workspace.root,
		identity: workspace.identity,
		omittedDirectories: [...omit],
		read: workspace.read,
		list: workspace.list,
		write: workspace.write,
		close: workspace.close,
		shell: (command: string, signal?: AbortSignal) => shell(command, signal),
	};
}
export type Restricted = Awaited<ReturnType<typeof openRestricted>>;
