import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { decide, type Policy } from "./policy.js";

export interface ShellLimits {
	/** The program that applies the limits, and its arguments before the shell. */
	file: string;
	args: string[];
}

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** Paths the policy treats differently from the folder around them, outermost first. */
function boundaries(policy: Policy) {
	return (
		[...new Set(policy.rules.map((rule) => rule.path))]
			// The top folder is the default for everything, so it is not an exception.
			.filter((path) => dirname(path) !== path)
			.sort((left, right) => left.length - right.length)
			.map((path) => ({
				path,
				read: decide(policy, "read", path) === "allow",
				write: decide(policy, "write", path) === "allow",
			}))
	);
}

const program = "/usr/bin/bwrap";
let hidesWithPermissions: boolean | undefined;

/**
 * Arguments that put a folder nobody can open over a path, so it reports "Permission denied".
 * Bubblewrap before 0.5 has no `--perms`; there the folder looks empty.
 */
function hiddenFolder(path: string) {
	hidesWithPermissions ??= spawnSync(program, ["--help"], { encoding: "utf8" }).stdout?.includes("--perms") ?? false;
	return [...(hidesWithPermissions ? ["--perms", "0000"] : []), "--tmpfs", path];
}

/** An empty file nobody can open, to put over a hidden file. */
function hiddenFile(stateDir: string, path: string) {
	const blocked = join(stateDir, "sandbox", "blocked");
	if (!existsSync(blocked)) {
		mkdirSync(join(stateDir, "sandbox"), { recursive: true, mode: 0o700 });
		writeFileSync(blocked, "", { mode: 0 });
	}
	return ["--ro-bind", blocked, path];
}

function bubblewrap(policy: Policy, stateDir: string): ShellLimits {
	const args = ["--unshare-user", "--unshare-pid", "--cap-drop", "ALL"];
	args.push(
		decide(policy, "write", "/") === "allow" ? "--bind" : "--ro-bind",
		"/",
		"/",
		"--dev-bind",
		"/dev",
		"/dev",
		"--proc",
		"/proc",
	);
	// Files owned by root look foreign in a user namespace, and ssh refuses to include them.
	if (existsSync("/etc/ssh/ssh_config.d")) args.push("--tmpfs", "/etc/ssh/ssh_config.d");
	for (const { path, read, write } of boundaries(policy)) {
		const info = statSync(path, { throwIfNoEntry: false });
		if (!info) continue;
		if (!read) args.push(...(info.isDirectory() ? hiddenFolder(path) : hiddenFile(stateDir, path)));
		else args.push(write ? "--bind-try" : "--ro-bind-try", path, path);
	}
	return { file: program, args: [...args, "--"] };
}

function seatbelt(policy: Policy): ShellLimits {
	const text = (path: string) => `"${path.replace(/["\\]/g, "\\$&")}"`;
	const rules = boundaries(policy).map(
		({ path, read, write }) =>
			`(${read ? "allow" : "deny"} file-read* (subpath ${text(path)}))\n(${write ? "allow" : "deny"} file-write* (subpath ${text(path)}))`,
	);
	const profile = [
		"(version 1)",
		"(allow default)",
		...(decide(policy, "write", "/") === "allow" ? [] : ["(deny file-write*)"]),
		'(allow file-write* (subpath "/dev"))',
		// macOS refuses to start a program that runs as root from here, and ps is one. It only reads.
		'(allow process-exec (with no-sandbox) (literal "/bin/ps"))',
		...rules,
	].join("\n");
	return { file: "/usr/bin/sandbox-exec", args: ["-p", profile] };
}

/** Whether this system can limit commands. Windows cannot yet. */
export const limitsCommands = process.platform === "linux" || process.platform === "darwin";

export function shellLimits(policy: Policy, stateDir: string): ShellLimits | undefined {
	if (process.platform === "linux") return bubblewrap(policy, stateDir);
	if (process.platform === "darwin") return seatbelt(policy);
	return undefined;
}

/** The same command run under the limits. `$0` is the shell that Pi chose. */
export function limitedCommand({ file, args }: ShellLimits, command: string) {
	return `exec ${[file, ...args].map(quote).join(" ")} "$0" -c ${quote(command)}`;
}

/** Why the limits cannot be applied here, or undefined when they can. */
export function shellProblem(limits: ShellLimits): "missing" | { failed: string } | undefined {
	if (!existsSync(limits.file)) return "missing";
	const result = spawnSync(limits.file, [...limits.args, "/bin/sh", "-c", "exit 0"], {
		encoding: "utf8",
		timeout: 10_000,
	});
	if (result.status === 0) return undefined;
	return { failed: (result.stderr || result.error?.message || "").trim().slice(0, 500) };
}
