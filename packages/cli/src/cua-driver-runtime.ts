import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ensurePrivateDirectory, validatePrivateDirectory } from "./private-fs.js";
import { acquireStateLock } from "./state-lock.js";

// The release manifest ships in dist. Verify the tag's Sigstore bundles before changing these pins.
export const CUA_VERSION = "0.76.3";
export interface CuaRelease {
	target: string;
	/** Archive file name on the release; its first path component is the name without the extension. */
	archive: string;
	size: number;
	sha256: string;
	/** Top-level archive entries to install. */
	entries: string[];
	files: Record<string, string>;
}
const unixNotices = {
	LICENSE: "c0779290c1d4783169aa3dbfb55feb505e563ef8a004bbf55298ceffcfbda8d9",
	"THIRD_PARTY_NOTICES.md": "86c61ad1c9e8067994e6df89e50497dd70b83e8a82fd6d43b2e197814f4bd6fc",
};
const windowsNotices = {
	LICENSE: "d0a32419a44fa38d5023d1431dfcbedd1457eb5e7b2e6c7c87ca064facb41b41",
	"THIRD_PARTY_NOTICES.md": "415d68c93ef8fdbcc935ae2e3c9a57d49e87143daf024fbb6cf95a6878ef3f23",
};
function standalone(
	target: string,
	size: number,
	sha256: string,
	driver: Record<string, string>,
	notices: Record<string, string>,
): CuaRelease {
	const files = { ...driver, ...notices };
	const extension = target.startsWith("windows") ? "zip" : "tar.gz";
	const archive = `cua-driver-rs-${CUA_VERSION}-${target}.${extension}`;
	return { target, archive, size, sha256, entries: Object.keys(files), files };
}
const darwin: CuaRelease = {
	target: "darwin-universal",
	archive: `cua-driver-rs-${CUA_VERSION}-darwin-universal.tar.gz`,
	size: 72938633,
	sha256: "75152a94d69f0fd3577aeb0c49049e4912af0e5e59c4976cddede0938c7f6bbb",
	entries: ["CuaDriver.app", "LICENSE", "THIRD_PARTY_NOTICES.md"],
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
		...unixNotices,
	},
};
const RELEASES: Readonly<Record<string, CuaRelease>> = {
	"darwin-arm64": darwin,
	"darwin-x64": darwin,
	"linux-x64": standalone(
		"linux-x86_64",
		31136897,
		"2e64775534a45cd8261759035f84916983e18f1b667bb17a0c116ac74bd20c9b",
		{ "cua-driver": "d680516a3f5abb4f7ff4d840c138a04d0ea6cedb56a801621a897b03bb2089a0" },
		unixNotices,
	),
	"linux-arm64": standalone(
		"linux-arm64",
		28974190,
		"6334ea57563bc93420f0baea8f40861ee30e7b366fac863a70a2bf4f0fd34619",
		{ "cua-driver": "2de3ad5d2031880ba299e102d3f7363ee387f593fe6e321085fb5da9fabb64c4" },
		unixNotices,
	),
	"win32-x64": standalone(
		"windows-x86_64",
		33423121,
		"736550bb9a846580e5767a11ba3f1cb71890a08e944b3ea32346bbb2d10e6382",
		{ "cua-driver.exe": "6227d4965e0abb8efde049f2df1e4adf1bc4cd83fde6cd81ddd0f965bf76149a" },
		windowsNotices,
	),
	"win32-arm64": standalone(
		"windows-arm64",
		31085557,
		"abdf10770957b87f078bf80ef301e57db326e9091bbbc8b304e4511eb77e22c9",
		{ "cua-driver.exe": "7f5b944353caf5a9b36e60c82544c4c7729ed5622fc92701da4575f5a3e4ea82" },
		windowsNotices,
	),
};
export function cuaRelease(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): CuaRelease | undefined {
	return Object.hasOwn(RELEASES, `${platform}-${arch}`) ? RELEASES[`${platform}-${arch}`] : undefined;
}
export function cuaUrl(release: CuaRelease) {
	return `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${CUA_VERSION}/${release.archive}`;
}
/** Path of the driver inside an installation: the signed bundle on macOS, one executable elsewhere. */
export function cuaProgram(directory: string, platform: NodeJS.Platform = process.platform) {
	if (platform === "darwin") return join(directory, "CuaDriver.app");
	return join(directory, platform === "win32" ? "cua-driver.exe" : "cua-driver");
}

// Bounds hashing of a replaced cache file. Programs unpack to more than the size of their archive.
const MAX_FILE_BYTES = 256 * 1024 * 1024;

function validFiles(directory: string, release: CuaRelease, cached = false) {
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
				stat.size > MAX_FILE_BYTES ||
				(process.platform !== "win32" && (key.includes("/MacOS/") || key === "cua-driver") && !(stat.mode & 0o100)) ||
				createHash("sha256").update(readFileSync(file)).digest("hex") !== release.files[key]
			)
				return false;
		}
		return true;
	}
	return visit("") && expected.size === 0;
}

function inspectRelease(stateDir: string, release: CuaRelease) {
	const parent = join(stateDir, "cua-driver-runtime");
	const directory = join(parent, `${CUA_VERSION}-${release.target}`);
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
export function inspectCuaRuntime(
	stateDir: string,
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
	release: CuaRelease | undefined = cuaRelease(platform, arch),
) {
	return release && cuaRelease(platform, arch)
		? inspectRelease(stateDir, release)
		: ({ directory: join(stateDir, "cua-driver-runtime"), status: "unsupported" } as const);
}

const systemOptions = { env: { PATH: "/usr/bin:/bin" }, stdio: "ignore", timeout: 30000 } as const;
function windowsEnvironment() {
	const root = process.env.SystemRoot ?? "C:\\Windows";
	return { SystemRoot: root, PATH: `${join(root, "System32")};${root}` };
}
/** Check the publisher's signature on macOS. Elsewhere, where files match the pins, check the driver can start. */
export function verifyCuaRuntime(directory: string, platform: NodeJS.Platform = process.platform) {
	const program = cuaProgram(directory, platform);
	if (platform !== "darwin") {
		// Fails before approval completes when the system lacks a library the driver needs.
		const output = execFileSync(program, ["--version"], {
			...systemOptions,
			...(platform === "win32" ? { env: windowsEnvironment(), windowsHide: true } : {}),
			stdio: ["ignore", "pipe", "ignore"],
			encoding: "utf8",
		});
		if (output.trim() !== `cua-driver ${CUA_VERSION}`) throw new Error("Unexpected Cua version");
		return;
	}
	execFileSync(
		"/usr/bin/codesign",
		[
			"--verify",
			"--deep",
			"--strict",
			'-R=anchor apple generic and identifier "com.trycua.driver" and certificate leaf[subject.OU] = "YCK386LBJ7"',
			program,
		],
		systemOptions,
	);
	execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", program], systemOptions);
}

export function extractCuaArchive(archive: string, directory: string, release: CuaRelease) {
	// Only run the system extractor after matching the complete, release-pinned archive.
	// Windows ships bsdtar, which detects the zip format from the file contents.
	const windows = process.platform === "win32";
	const environment = windowsEnvironment();
	const root = release.archive.replace(/\.(?:tar\.gz|zip)$/u, "");
	execFileSync(
		windows ? join(environment.SystemRoot, "System32", "tar.exe") : "/usr/bin/tar",
		[
			windows ? "-xf" : "-xzf",
			archive,
			"-C",
			directory,
			"--strip-components",
			"1",
			...release.entries.map((entry) => `${root}/${entry}`),
		],
		windows ? { ...systemOptions, env: environment, windowsHide: true } : systemOptions,
	);
}
interface InstallDependencies {
	release: CuaRelease;
	download: (signal: AbortSignal) => Promise<Response>;
	extract: (archive: string, directory: string, release: CuaRelease) => void | Promise<void>;
	verify: (directory: string) => void;
}

async function downloadArchive(response: Response, path: string, release: CuaRelease, signal: AbortSignal) {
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
	const native = cuaRelease();
	if (!dependencies && !native) throw new Error("Unsupported Cua platform");
	const { release, download, extract, verify } = dependencies ?? {
		release: native as CuaRelease,
		download: (signal: AbortSignal) => fetch(cuaUrl(native as CuaRelease), { signal }),
		extract: extractCuaArchive,
		verify: (installed: string) => verifyCuaRuntime(installed),
	};
	const signal = AbortSignal.any([AbortSignal.timeout(180000), ...(cancel ? [cancel] : [])]);
	const inspect = () => inspectRelease(stateDir, release);
	const directory = join(stateDir, "cua-driver-runtime", `${CUA_VERSION}-${release.target}`);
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
		await extract(archive, target, release);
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
