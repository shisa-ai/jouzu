import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
	cuaProgram,
	cuaRelease,
	cuaUrl,
	extractCuaArchive,
	inspectCuaRuntime,
	installCuaRuntime,
} from "../dist/cua-driver-runtime.js";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "cua runtime "));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const content = "signed fixture";
	const counts = { downloads: 0, extracts: 0, checks: 0 };
	const release = {
		...cuaRelease("darwin", "arm64"),
		size: content.length,
		sha256: digest(content),
		files: { "CuaDriver.app/Contents/MacOS/cua-driver": digest(content) },
	};
	const deps = {
		release,
		async download() {
			counts.downloads++;
			return new Response(content);
		},
		async extract(_archive, directory) {
			counts.extracts++;
			const file = join(directory, Object.keys(release.files)[0]);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, content, { mode: 0o700 });
		},
		verify() {
			counts.checks++;
		},
	};
	const inspect = () => inspectCuaRuntime(root, "darwin", "arm64", release);
	const install = (overrides = {}, signal, allowDownload) =>
		installCuaRuntime(root, signal, { ...deps, ...overrides }, allowDownload);
	return { root, counts, install, inspect, release, content };
}
test("Cua inspection is offline and supports only the pinned targets", (t) => {
	const { root, inspect } = fixture(t);
	assert.equal(inspect().status, "absent");
	for (const [platform, arch] of [
		["freebsd", "x64"],
		["darwin", "ia32"],
		["linux", "riscv64"],
	]) {
		assert.equal(cuaRelease(platform, arch), undefined);
		assert.equal(inspectCuaRuntime(root, platform, arch).status, "unsupported");
	}
	const targets = {
		"darwin-arm64": "darwin-universal.tar.gz",
		"darwin-x64": "darwin-universal.tar.gz",
		"linux-x64": "linux-x86_64.tar.gz",
		"linux-arm64": "linux-arm64.tar.gz",
		"win32-x64": "windows-x86_64.zip",
		"win32-arm64": "windows-arm64.zip",
	};
	for (const [key, archive] of Object.entries(targets)) {
		const [platform, arch] = key.split("-");
		const release = cuaRelease(platform, arch);
		assert.ok(cuaUrl(release).endsWith(`/cua-driver-rs-v0.76.3/cua-driver-rs-0.76.3-${archive}`));
		assert.ok(
			Object.values({ ...release.files, archive: release.sha256 }).every((hash) => /^[0-9a-f]{64}$/.test(hash)),
		);
		const program = cuaProgram("", platform);
		assert.ok(Object.keys(release.files).some((file) => file === program || file.startsWith(`${program}/`)));
		const result = inspectCuaRuntime(root, platform, arch);
		assert.equal(result.status, "absent");
		assert.ok(result.directory.endsWith(release.target));
	}
	assert.deepEqual(readdirSync(root), []);
});
test("Cua extraction installs only the listed entries", { skip: process.platform === "win32" }, (t) => {
	const { root } = fixture(t);
	const release = cuaRelease("linux", "x64");
	const top = release.archive.replace(".tar.gz", "");
	mkdirSync(join(root, top));
	for (const file of [...release.entries, "libcua_driver_sdk.so"]) writeFileSync(join(root, top, file), file);
	const archive = join(root, "archive");
	execFileSync("tar", ["-czf", archive, "-C", root, top]);
	const target = join(root, "out");
	mkdirSync(target);
	extractCuaArchive(archive, target, release);
	assert.deepEqual(readdirSync(target).sort(), [...release.entries].sort());
});
test("failed Cua downloads release the response body and preserve the HTTP status", async (t) => {
	const { install, counts } = fixture(t);
	let cancelled = false;
	const body = new ReadableStream({
		cancel() {
			cancelled = true;
			throw new Error("cleanup failed");
		},
	});
	await assert.rejects(install({ download: async () => new Response(body, { status: 503 }) }), /HTTP 503/);
	assert.equal(cancelled, true);
	assert.equal(counts.extracts, 0);
});

test("installed files may be larger than the compressed archive", async (t) => {
	const { install, inspect, release } = fixture(t);
	const [file] = Object.keys(release.files);
	const unpacked = "unpacked driver ".repeat(64);
	release.files[file] = digest(unpacked);
	assert.ok(unpacked.length > release.size);
	await install({
		async extract(_archive, directory) {
			mkdirSync(dirname(join(directory, file)), { recursive: true });
			writeFileSync(join(directory, file), unpacked, { mode: 0o700 });
		},
	});
	assert.equal(inspect().status, "ready");
});
test("concurrent callers publish once; warm use rechecks cached bytes", async (t) => {
	const { install, inspect, counts } = fixture(t);
	await assert.rejects(install({}, undefined, false));
	assert.equal(counts.downloads, 0);
	const [a, b] = await Promise.all([install(), install()]);
	assert.equal(a, b);
	assert.equal(inspect().status, "ready");
	assert.equal(await install({}, undefined, false), a);
	assert.equal(counts.downloads, 1);
	assert.equal(counts.extracts, 1);
	writeFileSync(join(a, "CuaDriver.app/Contents/MacOS/cua-driver"), "tampered");
	assert.equal(inspect().status, "invalid");
	await assert.rejects(install(), /invalid/i);
	assert.equal(counts.downloads, 1);
});
test("incorrect size or digest never reaches extraction; cancellation, signature and layout failures allow retry", async (t) => {
	const { install, inspect, counts, content } = fixture(t);
	for (const payload of [`${content}x`, content.slice(1), "x".repeat(content.length)])
		await assert.rejects(install({ download: async () => new Response(payload) }));
	assert.equal(counts.extracts, 0);
	await assert.rejects(install({ extract: async () => {} }));
	await assert.rejects(
		install({
			verify() {
				throw Error("bad signature");
			},
		}),
		/bad signature/,
	);
	const control = new AbortController();
	await assert.rejects(
		install(
			{
				async extract() {
					control.abort();
				},
			},
			control.signal,
		),
		{ name: "AbortError" },
	);
	assert.equal(inspect().status, "absent");
	assert.deepEqual(readdirSync(dirname(inspect().directory)), []);
	assert.ok(existsSync(await install()));
});
test("stale installation lock recovers; unexpected files invalidate the bundle", async (t) => {
	const { inspect, install } = fixture(t);
	const { directory } = inspect();
	mkdirSync(dirname(directory), { recursive: true });
	writeFileSync(
		`${directory}.lock`,
		JSON.stringify({ pid: process.pid, startedAt: new Date(0).toISOString(), token: "old" }),
	);
	await install();
	writeFileSync(join(directory, "unexpected"), "");
	assert.equal(inspect().status, "invalid");
});
test("Finder metadata beside a cached app is harmless, not inside it or via a symlink", async (t) => {
	const { install, inspect } = fixture(t);
	const directory = await install();
	const metadata = join(directory, ".DS_Store");
	writeFileSync(metadata, "Finder");
	assert.equal(inspect().status, "ready");
	assert.equal(await install({}, undefined, false), directory);
	const nested = join(directory, "CuaDriver.app", ".DS_Store");
	writeFileSync(nested, "unknown");
	assert.equal(inspect().status, "invalid");
	if (process.platform !== "win32") {
		rmSync(nested);
		rmSync(metadata);
		symlinkSync("/dev/null", metadata);
		assert.equal(inspect().status, "invalid");
	}
});
test("Cua refuses replaced directories and non-executable drivers", {
	skip: process.platform === "win32",
}, async (t) => {
	const { root, install, inspect } = fixture(t);
	const file = join(await install(), "CuaDriver.app/Contents/MacOS/cua-driver");
	chmodSync(file, 0o600);
	assert.equal(inspect().status, "invalid");
	chmodSync(file, 0o700);
	rmSync(file);
	symlinkSync("/dev/null", file);
	assert.equal(inspect().status, "invalid");
	const other = join(root, "second");
	mkdirSync(other);
	symlinkSync(root, join(other, "cua-driver-runtime"));
	assert.equal(inspectCuaRuntime(other, "darwin", "arm64").status, "invalid");
});
