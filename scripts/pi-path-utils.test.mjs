import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const IDEOGRAPHIC_SPACE = "\u3000";
const NO_BREAK_SPACE = "\u00A0";

test("file tools preserve an exact cwd and filename containing U+3000", async (t) => {
	const { createEditTool, createLsTool, createReadTool, createWriteTool } = await import(
		"@earendil-works/pi-coding-agent"
	);
	const temp = await mkdtemp(join(tmpdir(), "jouzu-path-utils-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const project = join(temp, `日本語${IDEOGRAPHIC_SPACE}project`);
	await mkdir(project);
	const exactPath = join(project, "確認-結果.txt");
	const asciiSiblingDir = join(temp, "日本語 project");
	const asciiSibling = join(asciiSiblingDir, "確認-結果.txt");
	const expected = "日本語のツール確認\n完了 🦁";
	const ctx = { cwd: project };
	const call = (tool, args) => tool.execute("call", args, undefined, undefined, ctx);

	const write = createWriteTool(project);
	await call(write, { path: exactPath, content: expected });
	assert.equal(await readFile(exactPath, "utf8"), expected, "absolute write did not use the exact path");
	assert.equal(existsSync(asciiSibling), false, "absolute write created an ASCII-space sibling");

	const read = createReadTool(project);
	assert.equal(
		(await call(read, { path: exactPath })).content[0].text,
		expected,
		"absolute read missed the exact file",
	);
	assert.equal(
		(await call(read, { path: "確認-結果.txt" })).content[0].text,
		expected,
		"relative read missed the exact file",
	);

	const edit = createEditTool(project);
	await call(edit, { path: exactPath, edits: [{ oldText: "完了 🦁", newText: "完了 🦁!" }] });
	assert.equal(await readFile(exactPath, "utf8"), "日本語のツール確認\n完了 🦁!", "edit did not use the exact path");
	await call(edit, { path: "確認-結果.txt", edits: [{ oldText: "🦁!", newText: "🦁!!" }] });
	assert.equal(
		await readFile(exactPath, "utf8"),
		"日本語のツール確認\n完了 🦁!!",
		"relative edit missed the exact file",
	);
	assert.equal(existsSync(asciiSibling), false, "edit created an ASCII-space sibling");

	await call(write, { path: "相対-結果.txt", content: "relative" });
	assert.equal(await readFile(join(project, "相対-結果.txt"), "utf8"), "relative");
	assert.equal(existsSync(asciiSiblingDir), false, "relative write created an ASCII-space sibling");

	const nested = join(project, `新規${IDEOGRAPHIC_SPACE}dir`, "ファイル.txt");
	await call(write, { path: nested, content: "nested" });
	assert.equal(await readFile(nested, "utf8"), "nested");
	assert.equal(existsSync(join(project, "新規 dir")), false, "nested write created an ASCII-space sibling");

	const listing = (await call(createLsTool(project), { path: "." })).content[0].text;
	assert.match(listing, /確認-結果\.txt/);
	assert.match(listing, /相対-結果\.txt/);
});

test("write creates the exact path while edit reports and uses an existing normalized spelling", async (t) => {
	const { createEditTool, createWriteTool } = await import("@earendil-works/pi-coding-agent");
	const temp = await mkdtemp(join(tmpdir(), "jouzu-path-utils-exact-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const ctx = { cwd: temp };
	const call = (tool, args) => tool.execute("call", args, undefined, undefined, ctx);

	const write = createWriteTool(temp);
	const relativeExact = `name${IDEOGRAPHIC_SPACE}file.txt`;
	await writeFile(join(temp, "name file.txt"), "relative sentinel");
	await call(write, { path: relativeExact, content: "relative exact" });
	assert.equal(await readFile(join(temp, relativeExact), "utf8"), "relative exact");
	assert.equal(await readFile(join(temp, "name file.txt"), "utf8"), "relative sentinel");

	const absoluteExact = join(temp, `absolute${IDEOGRAPHIC_SPACE}file.txt`);
	await writeFile(join(temp, "absolute file.txt"), "absolute sentinel");
	await call(write, { path: absoluteExact, content: "absolute exact" });
	assert.equal(await readFile(absoluteExact, "utf8"), "absolute exact");
	assert.equal(await readFile(join(temp, "absolute file.txt"), "utf8"), "absolute sentinel");

	const edit = createEditTool(temp);
	await writeFile(join(temp, "edit file.txt"), "relative edit sentinel");
	const relativeFallback = await call(edit, {
		path: `edit${IDEOGRAPHIC_SPACE}file.txt`,
		edits: [{ oldText: "sentinel", newText: "changed" }],
	});
	assert.match(relativeFallback.content[0].text, /edit file\.txt/);
	assert.equal(await readFile(join(temp, "edit file.txt"), "utf8"), "relative edit changed");
	assert.equal(existsSync(join(temp, `edit${IDEOGRAPHIC_SPACE}file.txt`)), false);

	const absoluteEdit = join(temp, `edit${IDEOGRAPHIC_SPACE}absolute.txt`);
	await writeFile(join(temp, "edit absolute.txt"), "absolute edit sentinel");
	const absoluteFallback = await call(edit, {
		path: absoluteEdit,
		edits: [{ oldText: "sentinel", newText: "changed" }],
	});
	assert.match(absoluteFallback.content[0].text, /edit absolute\.txt/);
	assert.equal(await readFile(join(temp, "edit absolute.txt"), "utf8"), "absolute edit changed");
	assert.equal(existsSync(absoluteEdit), false);

	const exactExisting = join(temp, `edit${IDEOGRAPHIC_SPACE}exact.txt`);
	await writeFile(exactExisting, "exact sentinel");
	await writeFile(join(temp, "edit exact.txt"), "normalized sentinel");
	await call(edit, { path: exactExisting, edits: [{ oldText: "sentinel", newText: "changed" }] });
	assert.equal(await readFile(exactExisting, "utf8"), "exact changed");
	assert.equal(await readFile(join(temp, "edit exact.txt"), "utf8"), "normalized sentinel");
});

test("read-only unicode-space fallback resolves an existing normalized path", async (t) => {
	const { createReadTool } = await import("@earendil-works/pi-coding-agent");
	const temp = await mkdtemp(join(tmpdir(), "jouzu-path-utils-fallback-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	await writeFile(join(temp, "file name.txt"), "legacy");
	const read = createReadTool(temp);
	const relative = await read.execute("call", { path: `file${NO_BREAK_SPACE}name.txt` }, undefined, undefined, {
		cwd: temp,
	});
	assert.equal(relative.content[0].text, "legacy");
	const absolute = await read.execute(
		"call",
		{ path: join(temp, `file${NO_BREAK_SPACE}name.txt`) },
		undefined,
		undefined,
		{
			cwd: temp,
		},
	);
	assert.equal(absolute.content[0].text, "legacy");
});

test("file tools keep a leading @ in paths", async (t) => {
	const { createEditTool, createReadTool, createWriteTool } = await import("@earendil-works/pi-coding-agent");
	const temp = await mkdtemp(join(tmpdir(), "jouzu-path-utils-at-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const ctx = { cwd: temp };
	const call = (tool, args) => tool.execute("call", args, undefined, undefined, ctx);
	const path = "@types/global.d.ts";

	await call(createWriteTool(temp), { path, content: "export type Fixture = string;\n" });
	assert.equal(await readFile(join(temp, "@types", "global.d.ts"), "utf8"), "export type Fixture = string;\n");
	assert.equal(existsSync(join(temp, "types")), false, "write dropped the leading @");
	assert.equal((await call(createReadTool(temp), { path })).content[0].text, "export type Fixture = string;\n");
	await call(createEditTool(temp), {
		path,
		edits: [{ oldText: "string", newText: "number" }],
	});
	assert.equal(await readFile(join(temp, "@types", "global.d.ts"), "utf8"), "export type Fixture = number;\n");
});
