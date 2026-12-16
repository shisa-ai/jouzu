import assert from "node:assert/strict";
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
import { CUA_RELEASE, cuaSupported, inspectCuaRuntime, installCuaRuntime } from "../dist/cua-driver-runtime.js";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "cua runtime "));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const content = "signed fixture";
	const counts = { downloads: 0, extracts: 0, checks: 0 };
	const release = {
		...CUA_RELEASE,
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
test("Cua inspection is offline and supports only the reviewed Mac targets", (t) => {
	const { root, inspect } = fixture(t);
	assert.equal(inspect().status, "absent");
	assert.equal(inspectCuaRuntime(root, "linux", "x64").status, "unsupported");
	assert.deepEqual(readdirSync(root), []);
	assert.ok(cuaSupported("darwin", "arm64"));
	assert.ok(cuaSupported("darwin", "x64"));
	assert.ok(!cuaSupported("win32", "x64"));
	assert.ok(!cuaSupported("darwin", "ia32"));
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
