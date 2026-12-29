import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	accessSync,
	closeSync,
	constants,
	fchmodSync,
	fstatSync,
	fsyncSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readlinkSync,
	readSync,
	realpathSync,
	renameSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";

export type Tree = Record<string, string>;

const maxFiles = 8192;
const maxFile = 1024 * 1024;
const maxTree = 32 * maxFile;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const sensitive =
	/^(?:\.git|\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|\.ssh|\.aws|\.gnupg|id_(?:rsa|dsa|ed25519|ecdsa).*|.*(?:credentials?|secrets?)(?:\..*)?|.*\.(?:key|pem|p12|pfx|jks))$/i;

// The goal and loop registry belongs to the supervisor, even when Git lists it.
const campaignState = /^\.multiloop(?:\/|$)/i;

/** Why a project file cannot be copied into a run. The keys name messages in the interface catalog. */
export type OmitReason = "credential" | "executable" | "link" | "submodule" | "binary" | "large" | "path";
export interface Omitted {
	path: string;
	reason: OmitReason;
}
class Unsupported extends Error {
	constructor(
		readonly reason: OmitReason,
		message: string,
	) {
		super(message);
	}
}

function checkPath(path: string) {
	const parts = path.split("/");
	if (parts.some((part) => sensitive.test(part)))
		throw new Unsupported("credential", `Unsupported or sensitive workspace path: ${JSON.stringify(path)}`);
	if (
		campaignState.test(path) ||
		Buffer.byteLength(path) > 1024 ||
		parts.length > 64 ||
		/[\\:\p{Cc}\p{Cs}]/u.test(path) ||
		parts.some((part) => !part || /[. ]$/.test(part) || part === "__proto__" || Buffer.byteLength(part) > 255)
	) {
		throw new Unsupported("path", `Unsupported or sensitive workspace path: ${JSON.stringify(path)}`);
	}
}

function checkText(value: string) {
	if (typeof value !== "string" || /[\0\p{Cs}]/u.test(value)) throw new Unsupported("binary", "Expected UTF-8 text");
	if (Buffer.byteLength(value) > maxFile) throw new Unsupported("large", "Expected at most 1 MiB per file");
	if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/u.test(value))
		throw new Unsupported("credential", "Expected text without credentials");
}

export function validateTree(tree: Tree): void {
	if (
		!tree ||
		typeof tree !== "object" ||
		![null, Object.prototype].includes(Object.getPrototypeOf(tree)) ||
		Reflect.ownKeys(tree).length > maxFiles
	)
		throw new Error("Expected a workspace of at most 8192 files");
	let bytes = 0;
	for (const path of Reflect.ownKeys(tree)) {
		const entry = Object.getOwnPropertyDescriptor(tree, path);
		if (typeof path !== "string" || !entry?.enumerable || !("value" in entry))
			throw new Error("Invalid workspace entry");
		checkPath(path);
		for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
			if (Object.hasOwn(tree, path.slice(0, i))) throw new Error("Workspace file blocks a directory");
		}
		checkText(entry.value);
		bytes += Buffer.byteLength(entry.value);
		if (bytes > maxTree) throw new Error("Workspace exceeds 32 MiB");
	}
}

function root(cwd: string) {
	if (!lstatSync(cwd).isDirectory()) throw new Error("Expected a workspace directory, not a link");
	return realpathSync(cwd);
}

// Check every component: O_NOFOLLOW alone only protects the last one.
function destination(cwd: string, path: string) {
	checkPath(path);
	const parts = path.split("/");
	let dir = cwd;
	for (const part of parts.slice(0, -1)) {
		dir = join(dir, part);
		const stat = lstatSync(dir, { throwIfNoEntry: false });
		if (stat && !stat.isDirectory()) throw new Error(`Unsafe workspace directory: ${part}`);
	}
	return join(cwd, path);
}

function readText(file: string): string | undefined {
	const stat = lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return undefined;
	if (!stat.isFile() || stat.nlink !== 1) throw new Unsupported("link", "Expected a plain file, not a link");
	if (stat.mode & 0o7111) throw new Unsupported("executable", "Expected a non-executable file");
	if (stat.size > maxFile) throw new Unsupported("large", "Expected a file of at most 1 MiB");
	const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const current = fstatSync(fd);
		const data = Buffer.alloc(stat.size + 1);
		if (stat.ino !== current.ino || stat.dev !== current.dev || readSync(fd, data) !== stat.size)
			throw new Error("Workspace changed during capture");
		let value: string;
		try {
			value = utf8.decode(data.subarray(0, stat.size));
		} catch {
			throw new Unsupported("binary", "Expected UTF-8 text");
		}
		checkText(value);
		return value;
	} finally {
		closeSync(fd);
	}
}

function capture(cwd: string, paths: Iterable<string>, allowDeleted: boolean, omitted?: Omitted[]): Tree {
	const tree: Tree = {};
	let bytes = 0;
	let files = 0;
	for (const path of paths) {
		let value: string | undefined;
		try {
			value = readText(destination(cwd, path));
		} catch (error) {
			if (!omitted || !(error instanceof Unsupported)) throw error;
			omitted.push({ path, reason: error.reason });
			continue;
		}
		if (value === undefined) {
			if (allowDeleted) continue;
			throw new Error("Workspace changed during capture");
		}
		bytes += Buffer.byteLength(value);
		if (++files > maxFiles || bytes > maxTree) throw new Error("Workspace exceeds 8192 files or 32 MiB");
		tree[path] = value;
	}
	return tree;
}

/**
 * Working files only. Excludes Git and campaign state, ignored untracked files, deletions
 * and empty directories. Files a run cannot copy are listed in `omitted`, never dropped silently.
 */
export function inspect(cwd: string): { files: Tree; omitted: Omitted[] } {
	cwd = root(cwd);
	function git(...args: string[]) {
		return utf8.decode(
			execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
				cwd,
				timeout: 10000,
				maxBuffer: maxTree,
				env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_NO_LAZY_FETCH: "1" },
			}),
		);
	}
	if (git("rev-parse", "--show-toplevel").slice(0, -1) !== cwd) throw new Error("Start Fleet at the Git root");
	const paths = new Set<string>();
	const omitted: Omitted[] = [];
	const modes: Record<string, OmitReason> = { "100755": "executable", "120000": "link", "160000": "submodule" };
	for (const record of git("ls-files", "--stage", "-z").split("\0")) {
		if (!record) continue;
		const path = record.slice(record.indexOf("\t") + 1);
		if (campaignState.test(path)) continue;
		const [, mode, stage] = /^(\d{6}) [a-f0-9]+ (\d)\t/.exec(record) ?? [];
		if (stage !== "0") throw new Error("Finish or abort the Git merge before starting Fleet");
		if (mode === "100644") paths.add(path);
		else omitted.push({ path, reason: modes[mode] ?? "path" });
	}
	for (const path of git("ls-files", "--others", "--exclude-standard", "-z").split("\0"))
		if (path && !campaignState.test(path)) paths.add(path);
	const files = capture(cwd, paths, true, omitted);
	return { files, omitted: omitted.sort((a, b) => (a.path < b.path ? -1 : 1)) };
}
export const snapshot = (cwd: string): Tree => inspect(cwd).files;

export class FileChoiceError extends Error {
	constructor(
		readonly pattern: string,
		readonly omitted?: Omitted,
	) {
		super(`Cannot send ${JSON.stringify(omitted?.path ?? pattern)}.`);
	}
}
/** Match paths, directories and `*` or `**` patterns against the copied files. */
export function chooseFiles(files: Tree, omitted: Omitted[], patterns: string[]): string[] {
	const chosen = new Set<string>();
	for (const raw of patterns) {
		const pattern = raw.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
		const source = pattern
			.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
			.replace(/\*\*\/|\*\*|\*/g, (glob) => (glob === "**/" ? "(?:.*/)?" : glob === "**" ? ".*" : "[^/]*"));
		const expression = new RegExp(`^${source}(?:/.*)?$`);
		const matches =
			pattern && pattern !== "." ? Object.keys(files).filter((path) => expression.test(path)) : Object.keys(files);
		if (!matches.length) {
			const blocked = omitted.find((item) => expression.test(item.path));
			throw new FileChoiceError(raw, blocked);
		}
		for (const path of matches) chosen.add(path);
	}
	return [...chosen].sort();
}

export function readTree(cwd: string): Tree {
	cwd = root(cwd);
	function* walk(prefix: string): Generator<string> {
		for (const entry of readdirSync(join(cwd, prefix), { withFileTypes: true, encoding: "buffer" })) {
			const path = prefix + utf8.decode(entry.name);
			checkPath(path);
			if (entry.isDirectory()) yield* walk(`${path}/`);
			else yield path;
		}
	}
	return capture(cwd, walk(""), false);
}

function create(file: string, text: string) {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	writeFileSync(file, text, { flag: "wx", mode: 0o600 });
}

export function materialize(cwd: string, tree: Tree): void {
	validateTree(tree);
	mkdirSync(cwd, { mode: 0o700 });
	try {
		for (const [path, value] of Object.entries(tree)) create(join(cwd, path), value);
	} catch (error) {
		rmSync(cwd, { recursive: true, force: true });
		throw error;
	}
}

export function diff(before: Tree, after: Tree): string {
	// Only changed files reach Git, so the cost does not grow with the project.
	const changed = new Set(
		[...Object.keys(before), ...Object.keys(after)].filter((path) => before[path] !== after[path]),
	);
	const only = (tree: Tree): Tree => Object.fromEntries(Object.entries(tree).filter(([path]) => changed.has(path)));
	const base = only(before);
	const next = only(after);
	const cwd = mkdtempSync(join(tmpdir(), "fleet-diff-"));
	try {
		materialize(join(cwd, "a"), base);
		materialize(join(cwd, "b"), next);
		const result = spawnSync(
			"git",
			["diff", "--no-index", "--no-prefix", "--no-ext-diff", "--no-textconv", "--text", "--", "a", "b"],
			{
				cwd,
				encoding: "utf8",
				timeout: 10000,
				maxBuffer: 4 * maxTree,
				env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", HOME: cwd, GIT_CEILING_DIRECTORIES: dirname(cwd) },
			},
		);
		if (result.status !== 0 && result.status !== 1)
			throw result.error ?? new Error(result.stderr || "Cannot generate workspace diff");
		return result.stdout;
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
}

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

// Linux procfs lets each syscall resolve just one name relative to an open directory.
// Remember directory identities across preflight and publication without retaining one fd per path.
function workspaceParents(cwd: string, rootFd: number) {
	const identities = new Map<string, string>();
	const missing = new Set<string>();
	return function visit(path: string, createParents: boolean, action: (file: string, check: () => void) => void) {
		const parts = path.split("/");
		function walk(fd: number, dir: string, index: number): void {
			const anchor = `/proc/self/fd/${fd}`;
			const stat = fstatSync(fd, { bigint: true });
			const id = `${stat.dev}:${stat.ino}`;
			if (identities.has(dir) && identities.get(dir) !== id) throw new Error(`Workspace parent changed: ${path}`);
			identities.set(dir, id);
			function check() {
				if (readlinkSync(anchor) !== dir) throw new Error(`Workspace parent changed: ${path}`);
			}
			check();
			const part = parts[index];
			const file = join(anchor, part);
			if (index === parts.length - 1) {
				action(file, check);
				check();
				return;
			}
			const child = join(dir, part);
			if (!lstatSync(file, { throwIfNoEntry: false })) {
				if (identities.has(child)) throw new Error(`Workspace parent changed: ${path}`);
				if (!createParents) {
					missing.add(child);
					return;
				}
				mkdirSync(file, { mode: 0o700 });
				missing.delete(child);
			} else if (missing.has(child)) throw new Error(`Workspace parent changed: ${path}`);
			const childFd = openSync(file, directoryFlags);
			try {
				walk(childFd, child, index + 1);
			} finally {
				closeSync(childFd);
			}
		}
		walk(rootFd, cwd, 0);
	};
}

function publish(file: string, value: string, adding: boolean, verify: () => void) {
	const temp = join(dirname(file), `.fleet-${randomUUID()}`);
	const mode = adding ? undefined : lstatSync(file).mode & 0o666;
	const fd = openSync(temp, "wx", 0o600);
	function ownsTemp() {
		const staged = fstatSync(fd, { bigint: true });
		const named = lstatSync(temp, { bigint: true, throwIfNoEntry: false });
		return named?.dev === staged.dev && named.ino === staged.ino;
	}
	let renamed = false;
	try {
		writeFileSync(fd, value);
		if (mode !== undefined) fchmodSync(fd, mode);
		fsyncSync(fd);
		if (!ownsTemp() || readText(temp) !== value) throw new Error("Workspace staging file changed");
		verify();
		// link never replaces a competing addition. Replacement is a single same-directory rename.
		if (adding) linkSync(temp, file);
		else {
			renameSync(temp, file);
			renamed = true;
		}
	} finally {
		try {
			if (!renamed && ownsTemp()) unlinkSync(temp);
		} finally {
			closeSync(fd);
		}
	}
}

export function applyTree(cwd: string, base: Tree, next: Tree, recover = false): void {
	if (process.platform !== "linux") throw new Error("Fleet application requires Linux");
	validateTree(base);
	validateTree(next);
	cwd = root(cwd);
	const rootFd = openSync(cwd, directoryFlags);
	try {
		const visit = workspaceParents(cwd, rootFd);
		const actual = snapshot(cwd);
		const get = (tree: Tree, path: string) => (Object.hasOwn(tree, path) ? tree[path] : undefined);
		const pending: string[] = [];
		// Check the whole visible tree and also probe additions hidden by Git ignore rules.
		for (const path of new Set([...Object.keys(base), ...Object.keys(next), ...Object.keys(actual)])) {
			const before = get(base, path);
			const after = get(next, path);
			const current = get(actual, path);
			if (current !== before && (!recover || current !== after)) throw new Error("Workspace changed since capture");
			if (before === after) continue;
			let disk: string | undefined;
			visit(path, false, (file) => {
				disk = readText(file);
			});
			if (disk !== current) throw new Error(`Workspace conflict: ${path}`);
			if (current !== after) pending.push(path);
		}
		for (const path of pending) {
			const before = get(base, path);
			const after = get(next, path);
			visit(path, before === undefined, (file, check) => {
				function verify() {
					if (readText(file) !== before) throw new Error(`Workspace conflict: ${path}`);
					check();
				}
				verify();
				if (after === undefined) unlinkSync(file);
				else publish(file, after, before === undefined, verify);
			});
		}
	} finally {
		closeSync(rootFd);
	}
}

const bwrap = "/usr/bin/bwrap";
const env = { PATH: "/opt/fleet:/usr/bin:/bin", HOME: "/tmp", TMPDIR: "/tmp", LANG: "C.UTF-8" };

function isProgram(file: string) {
	const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
	try {
		const magic = Buffer.alloc(4);
		return fstatSync(fd).isFile() && readSync(fd, magic) === 4 && magic.toString("latin1") === "\x7fELF";
	} finally {
		closeSync(fd);
	}
}

/**
 * The Node binary that `node` means in the user's shell. Version managers and official
 * images keep it outside /usr/bin. A shim script or launcher cannot run in the sandbox,
 * so fall back to the binary running Jouzu.
 */
export function nodeProgram(path = process.env.PATH ?? ""): string | undefined {
	for (const file of [...path.split(delimiter).map((dir) => join(dir, "node")), process.execPath]) {
		try {
			if (!isAbsolute(file)) continue;
			accessSync(file, constants.X_OK);
			const real = realpathSync(file);
			if (basename(real) === "node" && isProgram(real)) return real;
		} catch {
			/* Not installed here. */
		}
	}
	return undefined;
}

function sandbox(input: string, argv: string[], cpuSeconds = 60) {
	const args = [
		"--unshare-all",
		"--unshare-user",
		"--disable-userns",
		"--die-with-parent",
		"--new-session",
		"--cap-drop",
		"ALL",
		"--hostname",
		"fleet",
	];
	for (const name of ["bin", "lib", "lib64"]) {
		const source = realpathSync(`/${name}`);
		if (!source.startsWith("/usr/")) throw new Error("Fleet requires system tools under /usr");
		args.push("--ro-bind", source, `/${name}`, "--ro-bind", source, `/usr/${name}`);
	}
	// Share the one file, never the directory that holds it.
	const node = nodeProgram();
	if (node) args.push("--ro-bind", node, "/opt/fleet/node");
	// Only tmpfs is writable. No host checkout, home, /proc, sockets or device tree.
	return [
		...args,
		"--dev-bind",
		"/dev/null",
		"/dev/null",
		"--ro-bind",
		input,
		"/input",
		"--size",
		"67108864",
		"--tmpfs",
		"/tmp",
		"--remount-ro",
		"/",
		"--chdir",
		"/tmp",
		"--",
		"/usr/bin/prlimit",
		"--core=0",
		"--nofile=128",
		"--fsize=16777216",
		"--nproc=64",
		`--cpu=${cpuSeconds}`,
		"--as=4294967296",
		"--",
		"/bin/sh",
		"-ec",
		'mkdir work; cp -R /input/. work/; cd work; exec "$@"',
		"fleet",
		...argv,
	];
}

export function sandboxProblem(): string | undefined {
	if (process.platform !== "linux") return "Fleet checks require Linux with Bubblewrap and prlimit";
	let dir: string | undefined;
	try {
		dir = mkdtempSync("/tmp/fleet-probe-");
		const result = spawnSync(bwrap, sandbox(dir, ["/bin/true"]), {
			cwd: "/",
			env,
			timeout: 3000,
			killSignal: "SIGKILL",
			encoding: "utf8",
		});
		if (result.status !== 0) return `Cannot start Fleet sandbox: ${result.error?.message ?? result.stderr.trim()}`;
	} catch (error) {
		return String(error);
	} finally {
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
	return undefined;
}

export async function runCheck(
	tree: Tree,
	argv: string[],
	timeoutMs: number,
	signal: AbortSignal,
): Promise<{ passed: boolean; output: string; durationMs: number }> {
	if (
		process.platform !== "linux" ||
		!Array.isArray(argv) ||
		!argv[0] ||
		argv[0].startsWith("-") ||
		argv.some((arg) => typeof arg !== "string" || arg.includes("\0")) ||
		!Number.isSafeInteger(timeoutMs) ||
		timeoutMs <= 0 ||
		timeoutMs > 1800000
	)
		throw new Error("Expected a Linux check command and timeout of 1 ms to 30 minutes");
	if (signal.aborted) return { passed: false, output: "Check cancelled", durationMs: 0 };
	const started = performance.now();
	const dir = mkdtempSync("/tmp/fleet-check-");
	try {
		const input = join(dir, "input");
		materialize(input, tree);
		const child = spawn(bwrap, sandbox(input, argv, Math.max(60, Math.ceil(timeoutMs / 1000))), {
			cwd: "/",
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let reason = "";
		const stop = (message: string) => {
			reason ||= message;
			child.kill("SIGKILL");
		};
		const cancel = () => stop("Check cancelled");
		const timer = setTimeout(() => stop("Check timed out"), timeoutMs - (performance.now() - started));
		signal.addEventListener("abort", cancel, { once: true });
		if (signal.aborted) cancel();
		const buffer = Buffer.alloc(65536);
		let used = 0;
		function collect(data: Buffer) {
			if (reason) return;
			const copied = data.copy(buffer, used);
			used += copied;
			if (copied !== data.length) stop("Check output exceeded 64 KiB");
		}
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		try {
			const code = await new Promise<number | null>((resolve, reject) => {
				child.once("error", reject);
				child.once("close", resolve);
			});
			return {
				passed: code === 0 && !reason,
				output: buffer.toString("utf8", 0, used) + (reason ? `\n${reason}` : ""),
				durationMs: Math.round(performance.now() - started),
			};
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
