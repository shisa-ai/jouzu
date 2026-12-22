import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";
import { applyCodePreviews } from "./apply-code-previews.mjs";
import { transform } from "./code-previews-transform.mjs";
import { ensureWriteParent } from "./write-parent.mjs";

test("parent creation checks cancellation between components and never retries a refused directory", async () => {
	const controller = new AbortController();
	const created = [];
	const missing = Object.assign(new Error("missing"), { code: "ENOENT" });
	const stat = async (path) => {
		if (path !== "/") throw missing;
		return { isDirectory: () => true };
	};
	const { dirname } = (await import("node:path")).posix;
	await assert.rejects(
		ensureWriteParent(
			"/a/b",
			controller.signal,
			async (path) => {
				created.push(path);
				controller.abort();
			},
			stat,
			dirname,
		),
		/Operation aborted/,
	);
	await assert.rejects(
		ensureWriteParent(
			"/b",
			undefined,
			async (path) => {
				created.push(path);
				throw missing;
			},
			stat,
			dirname,
		),
		{ code: "ENOENT" },
	);
	assert.deepEqual(created, ["/a", "/b"]);
});

test("native and preview writes create parents and settle when procfs refuses mkdir", async (t) => {
	const root = await mkdtemp(join(process.cwd(), "node_modules", ".jouzu-write-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const entry = join(root, "probe.mjs");
	await build({
		entryPoints: [join(packageRoots[1], "src/write/preview-execution.ts")],
		bundle: true,
		packages: "external",
		platform: "node",
		format: "esm",
		outfile: join(root, "preview.mjs"),
	});
	await writeFile(
		entry,
		`import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createWriteTool } from '@earendil-works/pi-coding-agent';
import { executeWriteWithPreview } from './preview.mjs';
const cwd = process.cwd();
const native = createWriteTool(cwd);
for (const [name, write] of Object.entries({
  native: (path, signal) => native.execute('write', {path, content: 'ok'}, signal, undefined, {cwd}),
  preview: (path, signal) => executeWriteWithPreview('preview', path, 'ok', cwd, signal),
})) {
  const file = name + '/nested/file';
  await write(file);
  assert.equal(await readFile(file, 'utf8'), 'ok');
  await assert.rejects(write(name + '/cancelled/file', AbortSignal.abort()), /abort/i);
  if (process.platform === 'linux') await assert.rejects(write('/proc/self/jouzu-missing/child/file'), {code: 'ENOENT'});
}`,
	);
	await promisify(execFile)(process.execPath, [entry], { cwd: root, timeout: 15000, killSignal: "SIGKILL" });
});

const IDEOGRAPHIC_SPACE = "\u3000";
const packageRoots = [resolve("node_modules/pi-code-previews"), resolve("packages/cli/node_modules/pi-code-previews")];
const PRISTINE_RESOLVE = `import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

export function resolvePreviewPath(path: string, cwd: string): string {
  let expanded = path.startsWith("@") ? path.slice(1) : path;
  expanded = expanded.replace(/[\\u00A0\\u2000-\\u200A\\u202F\\u205F\\u3000]/g, " ");
  if (expanded === "~") expanded = homedir();
  else if (expanded.startsWith("~/")) expanded = \`\${homedir()}\${expanded.slice(1)}\`;
  return isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
}
`;

const PRISTINE_EXTENSION = `import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerHealthCommand } from "../commands/health";
import { registerSettingsCommand } from "../commands/settings";
import { codePreviewSettings } from "../settings/index";
import { loadCodePreviewSettings } from "../settings/bootstrap";
import { initializeShiki } from "../syntax/shiki";
import { type CodePreviewToolName } from "../tools/names";
import { registerToolRenderers } from "../tool-renderers/registration";

export async function codePreviews(pi: ExtensionAPI) {
  await loadCodePreviewSettings();
  const registeredTools = new Set<CodePreviewToolName>();
  const activatedTools = new Set<CodePreviewToolName>();

  registerHealthCommand(pi);
  registerSettingsCommand(pi);

  pi.on("session_start", async (_event, ctx) => {
    const projectTrusted =
      typeof ctx.isProjectTrusted === "function" ? ctx.isProjectTrusted() : true;
    try {
      await loadCodePreviewSettings(ctx.cwd, projectTrusted);
      if (codePreviewSettings.syntaxHighlighting)
        void initializeShiki(codePreviewSettings.shikiTheme);
    } catch (error) {
      console.warn("[pi-code-previews] Failed to load settings.", error);
    }
    registerToolRenderers(pi, ctx.cwd, {
      registeredTools,
      activatedTools,
      projectTrusted,
    });
  });
}
`;

test("code previews deviation locks exact bytes and both installed host trees are idempotent", async () => {
	const pin = JSON.parse(await readFile(new URL("../upstream/pi.lock.json", import.meta.url)));
	const bytes = await readFile(new URL("../upstream/code-previews/patch.lock.json", import.meta.url));
	assert.deepEqual(
		pin.deviations.filter((item) => item.path === "upstream/code-previews/patch.lock.json"),
		[{ path: "upstream/code-previews/patch.lock.json", sha256: createHash("sha256").update(bytes).digest("hex") }],
	);
	for (const packageRoot of packageRoots) {
		assert.equal(await applyCodePreviews(packageRoot, true), 0);
		assert.equal(await applyCodePreviews(packageRoot), 0);
	}
});

test("code previews resolution keeps mutation paths exact and never selects an ASCII alias", async (t) => {
	const lock = JSON.parse(await readFile(new URL("../upstream/code-previews/patch.lock.json", import.meta.url)));
	const patched = transform("src/paths/resolve.ts", PRISTINE_RESOLVE);
	assert.equal(
		createHash("sha256").update(patched).digest("hex"),
		lock.files["src/paths/resolve.ts"].after,
		"the transform output must match the pinned after hash",
	);
	assert.equal(
		patched.includes("existsSync"),
		false,
		"the mutation resolver must not select aliases by filesystem state",
	);
	const temp = await mkdtemp(join(tmpdir(), "jouzu-code-previews-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const modulePath = join(temp, "resolve.mjs");
	const pi = import.meta.resolve("@earendil-works/pi-coding-agent");
	await writeFile(
		modulePath,
		patched
			.replace("(path: string, cwd: string): string", "(path, cwd)")
			.replace('"@earendil-works/pi-coding-agent"', JSON.stringify(pi)),
	);
	const { resolvePreviewPath } = await import(pathToFileURL(modulePath).href);
	const project = join(temp, `日本語${IDEOGRAPHIC_SPACE}project`);
	const asciiProject = join(temp, "日本語 project");
	await mkdir(project);
	await mkdir(asciiProject);
	const expected = "日本語のツール確認\n完了 🦁";

	const absoluteExact = join(project, "absolute　name.txt");
	const absoluteSentinel = join(asciiProject, "absolute name.txt");
	await writeFile(absoluteSentinel, "absolute sentinel");
	const absoluteTarget = resolvePreviewPath(absoluteExact, temp);
	assert.equal(absoluteTarget, absoluteExact, "an absent absolute U+3000 path must stay exact");
	await writeFile(absoluteTarget, expected);
	assert.equal(await readFile(absoluteExact, "utf8"), expected, "the exact absolute file must be created");
	assert.equal(
		await readFile(absoluteSentinel, "utf8"),
		"absolute sentinel",
		"the ASCII sibling sentinel must not change",
	);

	const relativeName = "relative　name.txt";
	const relativeSentinel = join(asciiProject, "relative name.txt");
	await writeFile(relativeSentinel, "relative sentinel");
	const relativeTarget = resolvePreviewPath(relativeName, project);
	assert.equal(
		relativeTarget,
		join(project, relativeName),
		"a relative U+3000 mutation path must resolve under the exact cwd",
	);
	await writeFile(relativeTarget, expected);
	assert.equal(
		await readFile(join(project, relativeName), "utf8"),
		expected,
		"the exact relative file must be created",
	);
	assert.equal(
		await readFile(relativeSentinel, "utf8"),
		"relative sentinel",
		"the ASCII sibling sentinel must not change",
	);

	const exactExisting = join(project, "existing.txt");
	await writeFile(exactExisting, "exact existing");
	await writeFile(join(asciiProject, "existing.txt"), "normalized existing");
	assert.equal(resolvePreviewPath(exactExisting, temp), exactExisting, "an existing exact file must still win");
	assert.equal(
		resolvePreviewPath(`@${relativeName}`, project),
		join(project, `@${relativeName}`),
		"a leading @ must stay part of the path",
	);
	assert.equal(resolvePreviewPath("~", temp), homedir(), "~ expansion must stay");
});

test("code previews patch preserves unrecognized installed source", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "jouzu-code-previews-patch-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(join(root, "src", "paths"), { recursive: true });
	await writeFile(join(root, "package.json"), JSON.stringify({ name: "pi-code-previews", version: "0.1.36" }));
	const path = join(root, "src", "paths", "resolve.ts");
	await writeFile(path, "unrecognized");
	await assert.rejects(applyCodePreviews(root), /hash mismatch/);
	assert.equal(await readFile(path, "utf8"), "unrecognized");
});

test("code previews migrates the earlier exact-path revision and rejects any other source", async () => {
	const lock = JSON.parse(await readFile(new URL("../upstream/code-previews/patch.lock.json", import.meta.url)));
	const hashes = lock.files["src/paths/resolve.ts"];
	const sha = (text) => createHash("sha256").update(text).digest("hex");
	const earlier = PRISTINE_RESOLVE.replace(
		`  expanded = expanded.replace(/[\\u00A0\\u2000-\\u200A\\u202F\\u205F\\u3000]/g, " ");\n`,
		"",
	);
	assert.equal(sha(PRISTINE_RESOLVE), hashes.before);
	assert.equal(sha(earlier), hashes.previousAfter, "the migration fixture must match the earlier carried revision");
	const patched = transform("src/paths/resolve.ts", earlier);
	assert.equal(sha(patched), hashes.after);
	assert.equal(transform("src/paths/resolve.ts", patched), patched, "the transform must be idempotent");
	assert.throws(() => transform("src/paths/resolve.ts", `${earlier}\n`), /contract mismatch/);
});

// Stubs for the extension's imports, so the patched session_start hook runs without Pi or Shiki.
const EXTENSION_STUBS = {
	"../commands/health": "export function registerHealthCommand() {}",
	"../commands/settings": "export function registerSettingsCommand() {}",
	"../settings/index": "export { codePreviewSettings } from './defaults.mjs';",
	"../settings/bootstrap": `import { codePreviewSettings, defaultCodePreviewSettings } from "./defaults.mjs";
export async function loadCodePreviewSettings() { Object.assign(codePreviewSettings, defaultCodePreviewSettings, globalThis.savedCodePreviewSettings); }`,
	"../settings/defaults": `export const defaultCodePreviewSettings = { shikiTheme: "dark-plus", syntaxHighlighting: true };
export const codePreviewSettings = { ...defaultCodePreviewSettings };`,
	"../settings/definitions": `export function isBundledThemeName(value) { return ["dark-plus", "light-plus", "github-dark"].includes(value); }`,
	"../syntax/shiki": "export async function initializeShiki(theme) { globalThis.initializedShikiThemes.push(theme); }",
	"../tools/names": "export {};",
	"../tool-renderers/registration": "export function registerToolRenderers() {}",
};

async function loadPatchedExtension(t) {
	const dir = await mkdtemp(join(tmpdir(), "jouzu-code-previews-theme-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	let source = transform("src/extension/index.ts", PRISTINE_EXTENSION)
		.replace(/^import type .*\n/gm, "")
		.replace("(pi: ExtensionAPI)", "(pi)")
		.replace(/new Set<CodePreviewToolName>\(\)/g, "new Set()")
		.replace(/import \{ type CodePreviewToolName \} from "\.\.\/tools\/names";\n/, "");
	for (const [specifier, stub] of Object.entries(EXTENSION_STUBS)) {
		const file = `${specifier.split("/").pop()}.mjs`;
		await writeFile(join(dir, file), stub);
		source = source.replaceAll(`"${specifier}"`, `"./${file}"`);
	}
	await writeFile(join(dir, "extension.mjs"), source);
	const extension = await import(pathToFileURL(join(dir, "extension.mjs")).href);
	const settings = await import(pathToFileURL(join(dir, "defaults.mjs")).href);
	const handlers = {};
	await extension.codePreviews({ on: (event, handler) => (handlers[event] = handler) });
	return { settings, start: (appearance) => handlers.session_start({}, { cwd: dir, ui: { theme: { appearance } } }) };
}

test("code previews pristine extension source matches the pinned before hash", async () => {
	const lock = JSON.parse(await readFile(new URL("../upstream/code-previews/patch.lock.json", import.meta.url)));
	const hashes = lock.files["src/extension/index.ts"];
	assert.equal(createHash("sha256").update(PRISTINE_EXTENSION).digest("hex"), hashes.before);
	const patched = transform("src/extension/index.ts", PRISTINE_EXTENSION);
	assert.equal(createHash("sha256").update(patched).digest("hex"), hashes.after);
	assert.equal(transform("src/extension/index.ts", patched), patched, "the transform must be idempotent");
	assert.throws(() => transform("src/extension/index.ts", "unrecognized"), /contract mismatch/);
});

test("code previews follow Pi's light or dark theme unless a Shiki theme is chosen", async (t) => {
	const savedEnv = process.env.CODE_PREVIEW_THEME;
	t.after(() => {
		if (savedEnv === undefined) delete process.env.CODE_PREVIEW_THEME;
		else process.env.CODE_PREVIEW_THEME = savedEnv;
		delete globalThis.savedCodePreviewSettings;
		delete globalThis.initializedShikiThemes;
	});
	delete process.env.CODE_PREVIEW_THEME;
	globalThis.initializedShikiThemes = [];
	const { settings, start } = await loadPatchedExtension(t);

	await start("light");
	assert.equal(settings.codePreviewSettings.shikiTheme, "light-plus");
	await start("dark");
	assert.equal(settings.codePreviewSettings.shikiTheme, "dark-plus");
	assert.deepEqual(globalThis.initializedShikiThemes, ["light-plus", "dark-plus"]);

	globalThis.savedCodePreviewSettings = { shikiTheme: "github-dark" };
	await start("light");
	assert.equal(settings.codePreviewSettings.shikiTheme, "github-dark", "a saved theme must win");
	delete globalThis.savedCodePreviewSettings;

	process.env.CODE_PREVIEW_THEME = "dark-plus";
	settings.defaultCodePreviewSettings.shikiTheme = "dark-plus";
	await start("light");
	assert.equal(settings.codePreviewSettings.shikiTheme, "dark-plus", "CODE_PREVIEW_THEME must win");
});
