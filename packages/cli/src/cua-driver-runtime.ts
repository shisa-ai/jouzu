import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ensurePrivateDirectory, validatePrivateDirectory } from "./private-fs.js";
import { acquireStateLock } from "./state-lock.js";

// The release manifest ships in dist. Verify the tag's Sigstore bundle before changing these pins.
export const CUA_RELEASE = {
	version: "0.76.3",
	size: 72938633,
	sha256: "75152a94d69f0fd3577aeb0c49049e4912af0e5e59c4976cddede0938c7f6bbb",
	files: {
		"CuaDriver.app/Contents/CodeResources": "d8ed1247baa1754dca08bd8a7eaf95cfc48f5a5807dcf4be51154e72af858c52",
		"CuaDriver.app/Contents/Info.plist": "112b6c0dd1b0fa00b11cc8f035be9a60ccad33eee38524fc1d43ebb1cc7a8edc",
		"CuaDriver.app/Contents/MacOS/cua-cursor-theme": "37b8424bf0093a331fbe4145bba0d97121fa6642b68728f4ea102e3d16b88147",
		"CuaDriver.app/Contents/MacOS/cua-driver": "7267c9a5bf2c5698dc9cbc30c1941e6e2b7272b175834c52c2b08ee4fe97021c",
		"CuaDriver.app/Contents/Resources/AppIcon.icns": "0507ded04c8d2a4d8420d5ceefad21c1376a51c3c2894c8539068fce249a32ac",
		"CuaDriver.app/Contents/_CodeSignature/CodeResources":
			"e43ca8bd9d35e5e6a9f67ab7965173410ed75b739233bdb9d33b1842d8979c8f",
		"CuaDriver.app/Contents/embedded.provisionprofile":
			"6d0ef96f919a526c5245089d62319f53c81345a0a92cc3ef2a5911ca2e871b91",
		LICENSE: "c0779290c1d4783169aa3dbfb55feb505e563ef8a004bbf55298ceffcfbda8d9",
		"THIRD_PARTY_NOTICES.md": "86c61ad1c9e8067994e6df89e50497dd70b83e8a82fd6d43b2e197814f4bd6fc",
	} as Record<string, string>,
};
const archiveRoot = `cua-driver-rs-${CUA_RELEASE.version}-darwin-universal`;
export const CUA_URL = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${CUA_RELEASE.version}/${archiveRoot}.tar.gz`;
export function cuaSupported(platform: NodeJS.Platform = process.platform, arch: string = process.arch) {
	return platform === "darwin" && (arch === "arm64" || arch === "x64");
}

function validFiles(directory: string, release: typeof CUA_RELEASE, cached = false) {
	const expected = new Set(Object.keys(release.files));
	function visit(prefix: string): boolean {
		for (const name of readdirSync(join(directory, prefix))) {
			const key = prefix + name;
			const file = join(directory, key);
			const stat = lstatSync(file);
			// Finder creates this beside the app when users locate it in Privacy & Security.
			if (cached && key === ".DS_Store" && stat.isFile() && stat.nlink === 1) continue;
			if (stat.isDirectory()) {
				if (!Object.keys(release.files).some((k) => k.startsWith(`${key}/`)) || !visit(`${key}/`)) return false;
			} else if (
				!expected.delete(key) ||
				!stat.isFile() ||
				stat.nlink !== 1 ||
				stat.size > release.size ||
				(process.platform !== "win32" && key.includes("/MacOS/") && !(stat.mode & 0o100)) ||
				createHash("sha256").update(readFileSync(file)).digest("hex") !== release.files[key]
			)
				return false;
		}
		return true;
	}
	return visit("") && expected.size === 0;
}

export function inspectCuaRuntime(
	stateDir: string,
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
	release = CUA_RELEASE,
) {
	const parent = join(stateDir, "cua-driver-runtime");
	const directory = join(parent, `${release.version}-darwin-universal`);
	if (!cuaSupported(platform, arch)) return { directory, status: "unsupported" } as const;
	try {
		validatePrivateDirectory(stateDir);
		validatePrivateDirectory(parent);
		validatePrivateDirectory(directory);
		if (!lstatSync(directory, { throwIfNoEntry: false })) return { directory, status: "absent" } as const;
		if (validFiles(directory, release, true)) return { directory, status: "ready" } as const;
	} catch {
		/* Unreadable installations are not eligible for execution. */
	}
	return { directory, status: "invalid" } as const;
}

const systemOptions = { env: { PATH: "/usr/bin:/bin" }, stdio: "ignore", timeout: 30000 } as const;
export function verifyCuaSignature(directory: string) {
	const app = join(directory, "CuaDriver.app");
	execFileSync(
		"/usr/bin/codesign",
		[
			"--verify",
			"--deep",
			"--strict",
			'-R=anchor apple generic and identifier "com.trycua.driver" and certificate leaf[subject.OU] = "YCK386LBJ7"',
			app,
		],
		systemOptions,
	);
	execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", app], systemOptions);
}

export function extractCuaArchive(archive: string, directory: string) {
	// Only run the system extractor after matching the complete, release-pinned archive.
	execFileSync(
		"/usr/bin/tar",
		[
			"-xzf",
			archive,
			"-C",
			directory,
			"--strip-components",
			"1",
			...["CuaDriver.app", "LICENSE", "THIRD_PARTY_NOTICES.md"].map((file) => `${archiveRoot}/${file}`),
		],
		systemOptions,
	);
}
interface InstallDependencies {
	release: typeof CUA_RELEASE;
	download: (signal: AbortSignal) => Promise<Response>;
	extract: (archive: string, directory: string) => void | Promise<void>;
	verify: (directory: string) => void;
}

async function downloadArchive(response: Response, path: string, release: typeof CUA_RELEASE, signal: AbortSignal) {
	if (!response.ok || !response.body) {
		await response.body?.cancel().catch(() => {});
		throw new Error(`Cua download failed: HTTP ${response.status}`);
	}
	const hash = createHash("sha256");
	let size = 0;
	const body = response.body;
	async function* chunks() {
		for await (const chunk of body) {
			size += chunk.byteLength;
			if (size > release.size) throw new Error("Oversized Cua archive");
			hash.update(chunk);
			yield chunk;
		}
	}
	// Await file closure even when the first chunk is rejected before an async stream opens.
	await writeFile(path, chunks(), { flag: "wx", mode: 0o600, signal });
	if (size !== release.size || hash.digest("hex") !== release.sha256) throw new Error("Invalid Cua archive digest");
}

export async function installCuaRuntime(
	stateDir: string,
	cancel?: AbortSignal,
	dependencies?: InstallDependencies,
	allowDownload = true,
): Promise<string> {
	if (!dependencies && !cuaSupported()) throw new Error("Unsupported Cua platform");
	const { release, download, extract, verify } = dependencies ?? {
		release: CUA_RELEASE,
		download: (signal: AbortSignal) => fetch(CUA_URL, { signal }),
		extract: extractCuaArchive,
		verify: verifyCuaSignature,
	};
	const signal = AbortSignal.any([AbortSignal.timeout(180000), ...(cancel ? [cancel] : [])]);
	const inspect = () => inspectCuaRuntime(stateDir, "darwin", "arm64", release);
	const directory = join(stateDir, "cua-driver-runtime", `${release.version}-darwin-universal`);
	const parent = dirname(directory);
	signal.throwIfAborted();
	ensurePrivateDirectory(stateDir, parent);
	const busy = new Error("held-live");
	let unlock: (() => void) | undefined;
	while (!unlock) {
		signal.throwIfAborted();
		try {
			unlock = acquireStateLock({
				path: `${directory}.lock`,
				describe: "cua-driver",
				staleMs: 240000,
				onBusy: (info) => (info.status === "held-live" ? busy : new Error(info.status)),
			});
		} catch (error) {
			if (error !== busy) throw error;
			await delay(150, undefined, { signal });
		}
	}
	let staging: string | undefined;
	try {
		const status = inspect().status;
		if (status === "ready") return directory;
		if (status !== "absent" || !allowDownload) throw new Error("Invalid Cua installation");
		staging = mkdtempSync(join(parent, ".install-"));
		const archive = join(staging, "archive");
		const target = join(staging, "runtime");
		await mkdir(target, { mode: 0o700 });
		await downloadArchive(await download(signal), archive, release, signal);
		signal.throwIfAborted();
		await extract(archive, target);
		signal.throwIfAborted();
		if (!validFiles(target, release)) throw new Error("Invalid Cua bundle");
		verify(target);
		signal.throwIfAborted();
		renameSync(target, directory);
		return directory;
	} finally {
		try {
			if (staging) rmSync(staging, { recursive: true, force: true });
		} finally {
			unlock();
		}
	}
}
