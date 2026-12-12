import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { TerminalTitleFilter } from "./terminal-title-filter.js";

const ANSI_SEQUENCE = String.raw`\x1B\[[0-?]*[ -/]*[@-~]`;
const PI_RESUME_HINT = new RegExp(
	String.raw`(To resume this session:(?:${ANSI_SEQUENCE})*(?:[\t ]+|\r?\n))(pi --[^\r\n]+)(?=\r?\n|$)`,
	"g",
);

// Match only the arguments emitted by Pi's formatResumeCommand. Keep its shell quoting
// for explicit directories and external session files. Never evaluate the command.
const PI_ARG = String.raw`(?:[a-zA-Z0-9_./~:@-]+|'(?:[^'\r\n]|'\\'')*')`;
const PI_COMMAND = new RegExp(`^pi(?: --agent-dir ${PI_ARG})?(?: --session-dir (${PI_ARG}))? --session (${PI_ARG})$`);

function isDefaultRoot(path: string, root: string | undefined): boolean {
	if (path === root) return true;
	if (!root || !isAbsolute(path) || !isAbsolute(root)) return false;
	try {
		return realpathSync.native(path) === realpathSync.native(root);
	} catch {
		// Preserve explicit targets when either directory is unavailable.
		return false;
	}
}

export function jouzuResumeCommand(command: string, root = process.env.PI_CODING_AGENT_SESSION_DIR): string {
	const match = PI_COMMAND.exec(command);
	if (!match) return command;
	const [, directory, target] = match;
	const path = directory?.startsWith("'") ? directory.slice(1, -1).replaceAll("'\\''", "'") : directory;
	const args = ["jz"];
	if (directory && path && !isDefaultRoot(path, root)) args.push("--session-dir", directory);
	return [...args, "--session", target].join(" ");
}

/** Replace Pi's process-level exit hint without changing stock Pi or its session files. */
export function rewriteResumeHint(text: string, root = process.env.PI_CODING_AGENT_SESSION_DIR): string {
	return text.replace(PI_RESUME_HINT, (_, heading, command) => heading + jouzuResumeCommand(command, root));
}

const PI_WINDOW_TITLE_PREFIX = "\u001b]0;π - ";
const JOUZU_WINDOW_TITLE_PREFIX = "\u001b]0;Jouzu - ";

/** Brand Pi-owned terminal title sequences without changing other process output. */
export function rewritePiWindowTitle(text: string): string {
	return text.replaceAll(PI_WINDOW_TITLE_PREFIX, JOUZU_WINDOW_TITLE_PREFIX);
}

export interface JouzuOutputOptions {
	/** Brand Pi terminal-title sequences for an interactive TUI session. */
	interactive?: boolean;
	/** Protect titles on surfaces without a qualified ownership adapter. */
	protectTitles?: boolean;
	/**
	 * Rewrite process-level Pi output. Disable when stdout carries a protocol or event stream
	 * (`--mode rpc`, `--mode json`), which must reach the caller byte-exact.
	 */
	rewrite?: boolean;
}

/** Brand Pi output for the lifetime of one runtime invocation. */
export async function withJouzuOutput<T>(operation: () => Promise<T>, options: JouzuOutputOptions = {}): Promise<T> {
	if (options.rewrite === false) return operation();
	const interactive = options.interactive === true;
	const originalWrite = process.stdout.write;
	const titleFilter = options.protectTitles && interactive ? new TerminalTitleFilter() : undefined;
	const jouzuWrite = function (this: NodeJS.WriteStream, chunk: Uint8Array | string, ...args: unknown[]): boolean {
		let output = typeof chunk === "string" ? rewriteResumeHint(chunk) : chunk;
		if (interactive && typeof output === "string") output = rewritePiWindowTitle(output);
		if (titleFilter) output = titleFilter.filter(output);
		return Reflect.apply(originalWrite, this, [output, ...args]) as boolean;
	} as typeof process.stdout.write;

	process.stdout.write = jouzuWrite;
	try {
		return await operation();
	} finally {
		if (process.stdout.write === jouzuWrite) process.stdout.write = originalWrite;
	}
}
