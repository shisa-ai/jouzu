// Exact-source changes for the bundled pi-code-previews extension. Hashes are checked by apply-code-previews.mjs.
import { ensureWriteParent } from "./write-parent.mjs";

function replace(text, before, after) {
	const parts = text.split(before);
	if (parts.length !== 2) throw new Error(`Code previews path contract mismatch: ${before.slice(0, 100)}`);
	return parts.join(after);
}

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

// The earlier carried revision only dropped the Unicode-space replacement.
const EXACT_RESOLVE = replace(
	PRISTINE_RESOLVE,
	`  expanded = expanded.replace(/[\\u00A0\\u2000-\\u200A\\u202F\\u205F\\u3000]/g, " ");\n`,
	"",
);

// The write override resolves a path with the same function as Pi's write and edit tools, so one path
// names one file whichever tool receives it.
const PI_RESOLVE = `import { resolveToCwd } from "@earendil-works/pi-coding-agent";

export function resolvePreviewPath(path: string, cwd: string): string {
  return resolveToCwd(path, cwd);
}
`;

const PRISTINE_IMPORT = `import { loadCodePreviewSettings } from "../settings/bootstrap";
`;

const THEME_IMPORT = `import { loadCodePreviewSettings } from "../settings/bootstrap";
import { defaultCodePreviewSettings } from "../settings/defaults";
import { isBundledThemeName } from "../settings/definitions";
`;

const PRISTINE_LOAD = `    try {
      await loadCodePreviewSettings(ctx.cwd, projectTrusted);`;

// Pi fires session_start after the terminal reports its colors, so the theme's appearance is
// settled here. Changing the default keeps saved settings and CODE_PREVIEW_THEME authoritative,
// and the settings panel still compares against the same loaded baseline when it saves.
const THEME_LOAD = `    try {
      if (!isBundledThemeName(process.env.CODE_PREVIEW_THEME))
        defaultCodePreviewSettings.shikiTheme =
          ctx.ui?.theme?.appearance === "light" ? "light-plus" : "dark-plus";
      await loadCodePreviewSettings(ctx.cwd, projectTrusted);`;

function transformResolve(source) {
	if (![PRISTINE_RESOLVE, EXACT_RESOLVE, PI_RESOLVE].includes(source))
		throw new Error("Code previews path contract mismatch");
	return PI_RESOLVE;
}

function transformExtension(source) {
	// Code previews follow Pi's light or dark theme unless the user chose a Shiki theme.
	if (source.includes(THEME_LOAD)) return source;
	return replace(replace(source, PRISTINE_IMPORT, THEME_IMPORT), PRISTINE_LOAD, THEME_LOAD);
}

export function transform(path, source) {
	if (path === "src/write/preview-execution.ts") {
		const imported = replace(source, "import { mkdir, writeFile }", "import { mkdir, stat, writeFile }");
		return (
			replace(
				imported,
				"await mkdir(dirname(absolutePath), { recursive: true });",
				"await ensureWriteParent(dirname(absolutePath), signal, mkdir, stat, dirname);",
			) + `\n${ensureWriteParent}\n`
		);
	}
	if (path === "src/paths/resolve.ts") return transformResolve(source);
	if (path === "src/extension/index.ts") return transformExtension(source);
	throw new Error(`Unknown patch path ${path}`);
}
