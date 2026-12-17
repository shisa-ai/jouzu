import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JouzuPaths } from "../paths.js";
import { openInspection } from "./inspect.js";

const windows = process.platform === "win32";
const helper = fileURLToPath(
	new URL(`./command-${process.platform}-${process.arch}${windows ? ".exe" : ""}`, import.meta.url),
);
const unavailable = () => new Error("SANDBOX_BACKEND_UNAVAILABLE");
const cancelled = () => new Error("SANDBOX_CANCELLED");
const denied = () => new Error("SANDBOX_PATH_DENIED");
const maxFiles = 64;
const maxBytes = 4 << 20;

function execute(command: string, files: Record<string, string>, seconds: number, signal: AbortSignal) {
	return new Promise<string>((resolve, reject) => {
		if (signal.aborted) return reject(cancelled());
		const temp = join(homedir(), "AppData", "Local", "Temp");
		const child = execFile(
			helper,
			[],
			{
				cwd: dirname(helper),
				env: windows ? { SystemRoot: process.env.SystemRoot, TMP: temp, TEMP: temp } : { TMPDIR: "/private/tmp" },
				windowsHide: true,
				encoding: "utf8",
				maxBuffer: 8 << 20,
				timeout: (seconds + 15) * 1000,
			},
			(error, stdout) => {
				signal.removeEventListener("abort", stop);
				if (signal.aborted) return reject(cancelled());
				if (error) return reject(unavailable());
				try {
					const { text, code, error: failure } = JSON.parse(stdout);
					if (failure)
						return reject(
							new Error(
								[
									"SANDBOX_PATH_DENIED",
									"SANDBOX_OUTPUT_LIMIT",
									"SANDBOX_TIMEOUT",
									"SANDBOX_CLEANUP_FAILED",
									"SANDBOX_INVALID_OUTPUT",
									"SANDBOX_INVALID_COMMAND",
								].includes(failure)
									? failure
									: "SANDBOX_BACKEND_UNAVAILABLE",
							),
						);
					if (typeof text !== "string" || !Number.isSafeInteger(code) || code < 0) return reject(unavailable());
					if (code !== 0) return reject(new Error(`SANDBOX_EXIT_${code}: ${text}`));
					resolve(text);
				} catch {
					reject(unavailable());
				}
			},
		);
		// EOF cancels the job. Let the broker reap its children and remove scratch
		// storage before resolving the tool, including when the caller aborts.
		function stop() {
			child.stdin?.destroy();
		}
		signal.addEventListener("abort", stop, { once: true });
		child.stdin?.on("error", stop);
		child.stdin?.write(JSON.stringify({ command, files, seconds }));
	});
}

export function validateOfflineSettings(project = false) {
	for (const [key, value] of Object.entries(process.env)) {
		if (!key.startsWith("JOUZU_SANDBOX_")) continue;
		if (["JOUZU_SANDBOX_REVIEWER", "JOUZU_SANDBOX_EXPECTED_POLICY", "JOUZU_SANDBOX_TIMEOUT"].includes(key)) continue;
		if (["JOUZU_SANDBOX_NETWORK", "JOUZU_SANDBOX_GIT"].includes(key) && value === "off") continue;
		if (project && key === "JOUZU_SANDBOX_APPROVAL") continue;
		throw new Error("SANDBOX_UNSUPPORTED_SETTING");
	}
}

export async function openNativeCommand(directory: string, paths: JouzuPaths, projectProfile = false) {
	if (!windows && process.platform !== "darwin") throw unavailable();
	validateOfflineSettings(projectProfile);
	const timeout = process.env.JOUZU_SANDBOX_TIMEOUT ?? "120";
	if (!/^[1-9]\d{0,2}$/.test(timeout) || Number(timeout) > 300) throw new Error("SANDBOX_INVALID_TIMEOUT");
	const limits = { timeoutSeconds: Number(timeout), maxFiles, maxBytes, maxOutputBytes: 1 << 20 };
	const project = await openInspection(directory, paths);
	const lifetime = new AbortController();
	const active = new Set<Promise<string>>();
	async function run(command: string, files: string[], signal: AbortSignal) {
		if (signal.aborted) throw cancelled();
		if (!command || command.includes("\0") || Buffer.byteLength(command) > 8192 || /\p{Cs}/u.test(command))
			throw new Error("SANDBOX_INVALID_COMMAND");
		if (!Array.isArray(files) || files.length > maxFiles) throw denied();
		const snapshot: Record<string, string> = Object.create(null);
		let total = 0;
		for (const path of files) {
			if (signal.aborted) throw cancelled();
			if (
				typeof path !== "string" ||
				Buffer.byteLength(path) > 512 ||
				/[\\:\0]/.test(path) ||
				path.split("/").some((part) => !part || part.endsWith(".") || part.endsWith(" ")) ||
				Object.hasOwn(snapshot, path)
			)
				throw denied();
			const text = await project.read(path);
			total += Buffer.byteLength(text);
			if (total > maxBytes) throw new Error("SANDBOX_COPY_BYTE_LIMIT");
			snapshot[path] = text;
		}
		return execute(command, snapshot, limits.timeoutSeconds, signal);
	}
	try {
		const check = await execute(windows ? "echo jouzu-ready" : "printf jouzu-ready", {}, 10, lifetime.signal);
		if (check.trim() !== "jouzu-ready") throw unavailable();
	} catch {
		await project.close();
		throw unavailable();
	}
	return {
		...project,
		limits,
		network: "off" as const,
		profile: "restricted" as const,
		backend: windows ? "win32-appcontainer" : "darwin-seatbelt",
		interpreter: windows ? "cmd.exe batch" : "Bash",
		async nativeCommand(command: string, files: string[], signal?: AbortSignal) {
			if (active.size >= 2) throw new Error("SANDBOX_BUSY");
			const job = run(command, files, signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal);
			active.add(job);
			try {
				return await job;
			} finally {
				active.delete(job);
			}
		},
		async close() {
			lifetime.abort();
			await Promise.allSettled(active);
			await project.close();
		},
	};
}
export type NativeCommand = Awaited<ReturnType<typeof openNativeCommand>>;
