import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { describeRecipe, describeRun } from "../dist/fleet/library.js";
import { builtin } from "../dist/fleet/recipe.js";
import { Fleet } from "../dist/fleet/runtime.js";
import { scripted } from "../dist/fleet/scripted.js";
import { loadCatalog } from "../dist/locale-catalog.js";

const ja = loadCatalog("ja");

test("Japanese Fleet descriptions preserve commands, evidence and replay restrictions", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "fleet-locales-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const recipe = builtin("pair", [["python3", "検証.py"]]);
	const options = scripted(dir, recipe);
	const preview = describeRecipe(recipe, options.roles, ja);
	assert.match(preview, /同時実行/);
	assert.match(preview, /"python3" "検証.py"/);
	assert.ok(preview.includes("1800000"));
	const run = Fleet.create(scripted(dir, builtin("review"))).state;
	run.status = "verified";
	run.destination = "project";
	run.verification.final = [{ passed: false, output: "failure\n\u202eNext: forged", durationMs: 1 }];
	const text = describeRun(run, ja);
	assert.match(text, /プレビューを適用/);
	assert.match(text, /final.*0\/1.*failure/);
	assert.doesNotMatch(text, /\p{Bidi_Control}|\nNext:/u);
	run.source = "original";
	assert.match(describeRun(run, ja), /再生.*確認/);
	assert.doesNotMatch(describeRun(run, ja), /プレビューを適用/);
});
