import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { JouzuPaths } from "../paths.js";
import { destinationOrPath } from "../protected-state-policy.js";

export type Access = "read" | "write";
export type Decision = "allow" | "ask" | "deny";
export interface Rule {
	path: string;
	access: Access;
	decision: Decision;
}

/**
 * What the agent may do. A default for each kind of access, and exceptions for paths. The longest
 * matching path wins, and a later rule wins over an earlier one for the same path, so an approval is
 * one more rule. Other presets are other values of this type, not other code.
 */
export interface Policy extends Record<Access, Decision> {
	rules: Rule[];
}

const foldsCase = process.platform === "win32" || process.platform === "darwin";
const fold = (path: string) => (foldsCase ? path.normalize("NFC").toLowerCase() : path);

export function inside(folder: string, path: string) {
	const rel = relative(fold(folder), fold(path));
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The rule that applies to a path, or undefined when the default does. */
export function matching(policy: Policy, access: Access, path: string): Rule | undefined {
	let found: Rule | undefined;
	for (const rule of policy.rules)
		if (rule.access === access && inside(rule.path, path) && rule.path.length >= (found?.path.length ?? 0))
			found = rule;
	return found;
}

export function decide(policy: Policy, access: Access, path: string): Decision {
	return matching(policy, access, path)?.decision ?? policy[access];
}

/** Paths below this one that still need an answer before they can be read. */
export const hiddenBelow = (policy: Policy, path: string) =>
	[...new Set(policy.rules.map((rule) => rule.path))].filter(
		(inner) => inner !== path && inside(path, inner) && decide(policy, "read", inner) !== "allow",
	);

/** Changing a file includes reading it. */
export const allow = (path: string, access: Access): Rule[] =>
	(access === "write" ? (["read", "write"] as const) : (["read"] as const)).map((kind) => ({
		path,
		access: kind,
		decision: "allow",
	}));

/** Where Git keeps this folder's data. It is elsewhere for a linked worktree or a repository subfolder. */
export function gitFolders(start: string): string[] {
	for (let folder = start; ; folder = dirname(folder)) {
		const entry = join(folder, ".git");
		const info = statSync(entry, { throwIfNoEntry: false });
		if (info) {
			try {
				const own = info.isDirectory()
					? entry
					: resolve(
							folder,
							readFileSync(entry, "utf8")
								.replace(/^gitdir:\s*/, "")
								.trim(),
						);
				if (!existsSync(join(own, "HEAD"))) return [];
				const shared = join(own, "commondir");
				const common = existsSync(shared) ? resolve(own, readFileSync(shared, "utf8").trim()) : own;
				return [...new Set([own, common])];
			} catch {
				return [];
			}
		}
		if (dirname(folder) === folder) return [];
	}
}

/** Folders package managers and compilers write outside the project, and the program that owns each. */
function caches(home: string, env: NodeJS.ProcessEnv): [tool: string | undefined, ...paths: string[]][] {
	const cargo = env.CARGO_HOME ?? join(home, ".cargo");
	const go = env.GOPATH?.split(delimiter)[0] ?? join(home, "go");
	return [
		[undefined, env.XDG_CACHE_HOME ?? join(home, ".cache"), join(home, "Library", "Caches")],
		["npm", env.npm_config_cache ?? join(home, ".npm")],
		["cargo", join(cargo, "registry"), join(cargo, "git")],
		// Cargo keeps its locks beside those folders.
		[undefined, ...[".package-cache", ".package-cache-mutate", ".global-cache"].map((name) => join(cargo, name))],
		["go", env.GOMODCACHE ?? join(go, "pkg"), ...(env.GOCACHE ? [env.GOCACHE] : [])],
		["gradle", join(home, ".gradle")],
		["mvn", join(home, ".m2", "repository")],
		["dotnet", join(home, ".nuget", "packages")],
		["bun", join(home, ".bun", "install", "cache")],
		["yarn", join(home, ".yarn")],
		["pnpm", join(home, ...(process.platform === "darwin" ? ["Library"] : [".local", "share"]), "pnpm", "store")],
		// Chrome crashes at startup without a folder for crash reports. Playwright and Puppeteer run it.
		...(process.platform === "linux"
			? [
					[
						"npx",
						...["google-chrome-for-testing", "google-chrome", "chromium"].map((name) =>
							join(env.XDG_CONFIG_HOME ?? join(home, ".config"), name, "Crash Reports"),
						),
					] satisfies [string, ...string[]],
				]
			: []),
		["xcodebuild", join(home, "Library", "Developer", "Xcode", "DerivedData")],
	];
}

/**
 * Create the cache folder of each installed program, as its first run would. A command in the sandbox
 * cannot create it, because the folder around it is read-only.
 */
export function createCaches(home = homedir(), env: NodeJS.ProcessEnv = process.env) {
	if (process.platform === "win32") return;
	const folders = (env.PATH ?? "").split(delimiter).filter(isAbsolute);
	const create = (path: string, make: () => void) => {
		try {
			if (!existsSync(path)) make();
		} catch {
			// The program then reports the problem itself, and the agent can ask for access.
		}
	};
	for (const [tool, ...paths] of caches(home, env)) {
		if (!tool || !folders.some((folder) => existsSync(join(folder, tool)))) continue;
		for (const path of paths) create(path, () => mkdirSync(path, { recursive: true }));
		const lock = join(env.CARGO_HOME ?? join(home, ".cargo"), ".package-cache");
		if (tool === "cargo") create(lock, () => writeFileSync(lock, ""));
	}
}

function temporary(env: NodeJS.ProcessEnv) {
	if (process.platform === "win32") return [tmpdir()];
	const own = tmpdir();
	return [
		"/tmp",
		"/var/tmp",
		own,
		// macOS gives each user a temporary folder and a cache folder side by side.
		...(/^(?:\/private)?\/var\/folders\//.test(own) ? [dirname(own)] : []),
		...(env.XDG_RUNTIME_DIR ? [env.XDG_RUNTIME_DIR] : []),
	];
}

/** Private SSH keys have no fixed names, so this is every file there that is known not to be one. */
function sshKeys(folder: string) {
	try {
		return readdirSync(folder, { withFileTypes: true })
			.filter(
				(entry) =>
					entry.isFile() && !/^(?:config.*|known_hosts.*|authorized_keys.*|environment|rc|.*\.pub)$/.test(entry.name),
			)
			.map((entry) => join(folder, entry.name));
	} catch {
		return [];
	}
}

/**
 * Saved logins and cookies in each browser profile. The rest of a profile stays readable, because a
 * browser that cannot read its settings folder crashes at startup, and browser tests use one.
 */
function browserLogins(home: string) {
	const logins = /^(?:(?:Extension )?Cookies|Login Data.*|logins\.json|key4\.db|cookies\.sqlite.*)$/;
	const list = (folder: string) => {
		try {
			return readdirSync(folder, { withFileTypes: true });
		} catch {
			return [];
		}
	};
	const files = (folder: string) =>
		list(folder)
			.filter((entry) => entry.isFile() && logins.test(entry.name))
			.map((entry) => join(folder, entry.name));
	return [
		".config/google-chrome",
		".config/chromium",
		".config/BraveSoftware/Brave-Browser",
		".config/microsoft-edge",
		".mozilla/firefox",
		"Library/Application Support/Google/Chrome",
		"Library/Application Support/Chromium",
		"Library/Application Support/BraveSoftware/Brave-Browser",
		"Library/Application Support/Microsoft Edge",
		"Library/Application Support/Firefox/Profiles",
		"AppData/Local/Google/Chrome/User Data",
		"AppData/Local/Microsoft/Edge/User Data",
		"AppData/Roaming/Mozilla/Firefox/Profiles",
	].flatMap((name) => {
		const browser = join(home, ...name.split("/"));
		return list(browser)
			.filter((entry) => entry.isDirectory())
			.flatMap(({ name: profile }) => [...files(join(browser, profile)), ...files(join(browser, profile, "Network"))]);
	});
}

/**
 * Private keys and saved passwords. Logins of command-line programs, such as `gh`, cloud tools and
 * package managers, are left out: an agent runs those programs, and they cannot start without them.
 */
function secrets(home: string, paths: Pick<JouzuPaths, "agentDir">) {
	return [
		...sshKeys(join(home, ".ssh")),
		...browserLogins(home),
		...[
			".gnupg/private-keys-v1.d",
			".local/share/keyrings",
			"Library/Keychains",
			"Library/Cookies",
			"Library/Safari",
		].map((name) => join(home, ...name.split("/"))),
		join(paths.agentDir, "auth.json"),
	];
}

/** Change anything in the starting folder, read anything, and ask before anything else. */
export function projectPolicy(
	root: string,
	paths: Pick<JouzuPaths, "agentDir" | "cacheDir">,
	home = homedir(),
	env: NodeJS.ProcessEnv = process.env,
): Policy {
	const real = (path: string) => destinationOrPath(resolve(path));
	const ask = (path: string, ...kinds: Access[]): Rule[] =>
		kinds.map((access) => ({ path: real(path), access, decision: "ask" }));
	return {
		read: "allow",
		write: "ask",
		rules: [
			...[...caches(home, env).flatMap(([, ...paths]) => paths), ...temporary(env)].flatMap((path) =>
				allow(real(path), "write"),
			),
			// Jouzu's cache holds scan results it trusts. It sits inside the shared cache folder.
			...ask(paths.cacheDir, "write"),
			...secrets(home, paths).flatMap((path) => ask(path, "read", "write")),
			...gitFolders(root).flatMap((path) => allow(real(path), "write")),
			...allow(real(root), "write"),
		],
	};
}
