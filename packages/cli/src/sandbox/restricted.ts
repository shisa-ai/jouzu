import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { JouzuPaths } from "../paths.js";
import { generatedDirectories, openWorkspace } from "./inspect.js";
import { openProxy } from "./network.js";

// No live project mount. Commands only see a filtered, read-only export and a private build tree.
async function execute(source: string, command: string, signal?: AbortSignal, proxy?: string): Promise<string> {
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
		...(proxy
			? [
					"--ro-bind",
					proxy,
					"/connect.sock",
					"--ro-bind",
					"/etc/ssl/certs/ca-certificates.crt",
					"/etc/ssl/certs/ca-certificates.crt",
					"--setenv",
					"HTTPS_PROXY",
					"http://127.0.0.1:8181",
					"--setenv",
					"https_proxy",
					"http://127.0.0.1:8181",
					"--setenv",
					"SSL_CERT_FILE",
					"/etc/ssl/certs/ca-certificates.crt",
				]
			: []),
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
		[
			...(proxy
				? [
						"socat TCP4-LISTEN:8181,bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:/connect.sock &",
						"bridge=$!",
						"for i in {1..100}; do if (echo >/dev/tcp/127.0.0.1/8181) 2>/dev/null; then break; fi; sleep 0.01; done",
						'kill -0 "$bridge" && (echo >/dev/tcp/127.0.0.1/8181) || exit 125',
					]
				: []),
			'cp -R /src/. . && exec /bin/bash --noprofile --norc -c "$1"',
		].join("\n"),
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
	const network = process.env.JOUZU_SANDBOX_NETWORK ?? "off";
	if (network !== "off" && network !== "public-443") throw new Error("SANDBOX_INVALID_NETWORK");
	const workspace = await openWorkspace(directory, paths);
	async function shell(command: string, signal?: AbortSignal, probe = false) {
		const staging = await mkdtemp("/tmp/jz-source-");
		const source = join(staging, "project");
		let proxy: Awaited<ReturnType<typeof openProxy>> | undefined;
		try {
			await mkdir(source);
			if (!probe)
				await workspace.snapshot(source, omit, signal).catch((error) => {
					if (signal?.aborted) throw new Error("SANDBOX_CANCELLED");
					throw error;
				});
			if (network === "public-443") proxy = await openProxy(staging);
			return await execute(source, command, signal, proxy?.path);
		} finally {
			proxy?.close();
			await rm(staging, { recursive: true, force: true });
		}
	}
	try {
		await shell("true", undefined, true);
	} catch {
		await workspace.close();
		throw new Error("SANDBOX_BACKEND_UNAVAILABLE");
	}
	const lifetime = new AbortController();
	const pending = new Set<Promise<unknown>>();
	let closing: Promise<void> | undefined;
	async function run<T>(operation: () => Promise<T>) {
		if (lifetime.signal.aborted) throw new Error("SANDBOX_CLOSED");
		const task = operation();
		pending.add(task);
		try {
			return await task;
		} finally {
			pending.delete(task);
		}
	}
	async function shutdown() {
		lifetime.abort();
		await Promise.allSettled(pending);
		await workspace.close();
	}
	return {
		root: workspace.root,
		identity: workspace.identity,
		omittedDirectories: [...omit],
		network,
		read: (path: string) => run(() => workspace.read(path)),
		list: (path: string) => run(() => workspace.list(path)),
		write: (path: string, content: string) => run(() => workspace.write(path, content)),
		close: () => (closing ??= shutdown()),
		shell: (command: string, signal?: AbortSignal) =>
			run(() => shell(command, signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal)),
	};
}
export type Restricted = Awaited<ReturnType<typeof openRestricted>>;
