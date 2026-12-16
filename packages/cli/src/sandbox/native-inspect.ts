import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type JouzuPaths, resolveJouzuPaths } from "../paths.js";

const denied = () => new Error("SANDBOX_PATH_DENIED");
const unavailable = () => new Error("SANDBOX_BACKEND_UNAVAILABLE");
const windows = process.platform === "win32";
const helper = fileURLToPath(
	new URL(`./inspect-${process.platform}-${process.arch}${windows ? ".exe" : ""}`, import.meta.url),
);
const key = (path: string) => path.normalize("NFD").toLowerCase();
function contains(parent: string, child: string) {
	const path = relative(key(parent), key(child));
	return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

interface Reply {
	identity?: string;
	text: string;
	entries: string[];
}
// Never use a shell, PATH lookup, project cwd or provider environment for the broker.
function request(
	root: string,
	op: string,
	identity?: string,
	path?: string,
	change?: { expected: string; content: string },
) {
	return new Promise<Reply>((accept, reject) => {
		const child = execFile(
			helper,
			[],
			{
				cwd: dirname(helper),
				env: windows ? { SystemRoot: process.env.SystemRoot } : {},
				windowsHide: true,
				timeout: 10000,
				maxBuffer: 26 << 20,
				encoding: "utf8",
			},
			(error, out) => {
				if (error) return reject(error.code === 1 ? denied() : unavailable());
				try {
					accept(JSON.parse(out));
				} catch {
					reject(unavailable());
				}
			},
		);
		child.stdin?.on("error", () => reject(unavailable()));
		child.stdin?.end(JSON.stringify({ root, op, identity, path, ...change }));
	});
}

export const nativePrivateName = (name: string) =>
	/^(?:appdata|library|system volume information|\$recycle\.bin|ntuser\.dat|desktop\.ini)$/i.test(name);

export async function publishNative(root: string, identity: string, path: string, expected: string, content: string) {
	await request(root, "publish", identity, path, { expected, content });
}

export async function nativeInspection(
	directory: string,
	paths: JouzuPaths,
	privateName: (name: string) => boolean,
	gitControl: (path: string) => Promise<boolean>,
) {
	const root = await realpath(directory);
	const home = await realpath(homedir());
	const volume = parse(root).root;
	const hidden = (name: string) => privateName(name) || nativePrivateName(name);
	if (windows && !/^[a-z]:\\$/i.test(volume)) throw denied();
	if (contains(root, home) || root.split(sep).some(hidden) || dirname(root) === volume) throw denied();
	const system = windows
		? ["Windows", "Program Files", "Program Files (x86)", "ProgramData"].map((name) => join(volume, name))
		: ["/System", "/usr", "/etc", "/dev", "/bin", "/sbin", "/private/etc", "/private/var/db", "/Applications"];
	for (const target of new Set([
		...system,
		...Object.values(paths),
		...Object.values(resolveJouzuPaths({ env: {} })),
	])) {
		const canonical = await realpath(target).catch((error) => {
			if (error.code === "ENOENT") return resolve(target);
			throw denied();
		});
		if (contains(root, canonical) || contains(canonical, root)) throw denied();
	}
	for (let parent = dirname(root); parent !== volume; parent = dirname(parent))
		if (await gitControl(parent)) throw denied();
	const { identity } = await request(root, "open");
	if (!identity) throw unavailable();
	let closed = false;
	function checked(path: string) {
		if (closed || /\p{Cs}/u.test(path) || path.includes("\0") || path.split(/[\\/]/).includes("..")) throw denied();
		const target = resolve(root, path);
		if (target !== root && !target.startsWith(root + sep)) throw denied();
		const parts = relative(root, target).split(sep);
		if (parts.some(hidden)) throw denied();
		return parts.join("/") || ".";
	}
	return {
		root,
		identity,
		async close() {
			closed = true;
		},
		async read(path: string) {
			return (await request(root, "read", identity, checked(path))).text;
		},
		async list(path: string) {
			const result = await request(root, "list", identity, checked(path));
			return result.entries.filter((name) => !hidden(name.replace(/\/$/, "")));
		},
	};
}
