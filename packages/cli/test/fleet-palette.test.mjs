import assert from "node:assert/strict";
import { test } from "node:test";
import { KeybindingsManager, TUI_KEYBINDINGS, visibleWidth } from "@earendil-works/pi-tui";
import { builtin } from "../dist/fleet/recipe.js";
import { resolveCatalog } from "../dist/locale-catalog.js";
import { paletteHeightBudget } from "../dist/palette.js";
import { defaultAgentConfig } from "../dist/subagents/roles.js";
import { WorkflowComponent } from "../dist/workflow.js";

const enter = "\r",
	esc = "\x1b",
	down = "\x1b[B",
	up = "\x1b[A",
	end = "\x1b[F",
	page = "\x1b[6~";
const tick = () => new Promise((resolve) => setImmediate(resolve));
const definition = JSON.stringify({ ...builtin("compare"), name: "mine" }, null, 2);
const report = `${"日本語 🧪 verification\n".repeat(45)}final evidence`;
function fixture(locale = "en") {
	const calls = [];
	let notify;
	const group = {
		id: "r1",
		label: "batch",
		status: "waiting",
		details: report,
		actions: ["Pause", "Resume", "Replay", "Cancel", "Apply", "Accept", "Approve"],
	};
	const fleet = {
		recipes: () => [{ name: "比較", summary: "候補 🧪", definition }],
		runs: () => [group],
		save: (...args) => calls.push(["save", ...args]),
		preview: async (...args) => {
			calls.push(["preview", ...args]);
			return report;
		},
		start: async (...args) => {
			calls.push(["start", ...args]);
			return "r1";
		},
		test: async () => "checks passed",
		action: async (...args) => {
			calls.push(args);
			return "updated";
		},
	};
	const context = {
		catalog: resolveCatalog(locale).bundle,
		tui: { requestRender() {}, terminal: { rows: 28, columns: 90 } },
		keybindings: new KeybindingsManager(TUI_KEYBINDINGS),
		theme: { bg: (_role, text) => text, fg: (_role, text) => text, bold: (text) => text },
		styles: { apply: (_role, text) => text },
	};
	const view = new WorkflowComponent(context, {
		fleet,
		roles: () => ({ config: defaultAgentConfig() }),
		runs: () => [],
		models: () => [],
		activeRole: () => undefined,
		subagentsEnabled: () => true,
		subscribe: (listener) => {
			notify = listener;
			return () => {};
		},
	});
	view.focused = true;
	const text = (width = 48) => {
		const lines = view.render(width);
		assert.ok(lines.every((line) => visibleWidth(line) <= width));
		assert.ok(lines.length <= paletteHeightBudget(context.tui.terminal.rows));
		return lines.join("\n");
	};
	const keys = (...values) => {
		for (const value of values) view.handleInput(value);
	};
	const widths = () => {
		for (const width of [24, 48, 80, 120]) text(width);
	};
	text();
	const recipe = () => keys("\x1b[H", down, down, down, enter);
	return { view, context, fleet, group, text, keys, calls, widths, recipe, changed: () => notify() };
}

test("Fleet assignment preserves cursor edits and requires confirmation after a pageable preview", async () => {
	const choices = { files: "src/", checks: "" };
	const { view, context, recipe, keys, text, calls, widths } = fixture();
	widths();
	assert.match(text(), /Fleet recipes[\s\S]*New recipe[\s\S]*Fleet runs/u);
	recipe();
	assert.match(text(), /Use this recipe[\s\S]*Practice run[\s\S]*Edit[\s\S]*Duplicate/u);
	keys(enter, enter, "a", "b", "\x1b[D", "測", "\x1b[C", " ", "x", esc);
	assert.equal(view.allowsGlobalNavigation(), false);
	assert.match(text(), /→ Assignment/);
	keys(down, enter, "src/", esc);
	assert.match(text(), /→ Files +src\//);
	keys(down, down, enter, enter);
	assert.match(text(), /Preview/);
	await tick();
	context.tui.terminal.rows = 13;
	widths();
	assert.match(text(), /Start 比較/);
	assert.deepEqual(calls, [["preview", definition, "a測b x", choices]]);
	for (let i = 0; i < 20 && !text().includes("final evidence"); i++) keys(page);
	assert.match(text(), /final evidence/);
	keys(esc);
	assert.match(text(), /a測b x/);
	keys("\x1b[H", down, down, down, enter);
	await tick();
	keys(enter, enter);
	await tick();
	assert.deepEqual(calls.slice(1), [
		["preview", definition, "a測b x", choices],
		["start", definition, "a測b x", choices],
	]);
	context.tui.terminal.rows = 28;
	// Starting a run opens it, so the user can follow it without searching.
	assert.match(text(), /batch[\s\S]*Started/);
});

test("Fleet drafts cancel, retain failed edits, and save the prior revision only on edit", () => {
	const { view, recipe, keys, text, calls, widths, fleet } = fixture();
	const edit = () => {
		recipe();
		keys(down, down, enter);
	};
	edit();
	keys(enter, "\x7f", "3", esc);
	widths();
	assert.match(text(), /Attempts +3/);
	view.route({ view: "workflow", query: "runs" });
	keys("\t", "\x1b[Z", esc);
	assert.deepEqual(calls, []);

	// Esc returned to the recipe page.
	keys("\x1b[H", down, down, enter, enter);
	assert.match(text(), /Attempts ─/);
	keys("\x7f", "9", esc);
	// An invalid value explains itself and leaves the last valid draft in the form.
	assert.match(text(), /Attempts +4/);
	assert.match(text(), /Enter a number from 1 to 8\./);
	keys(enter, "\x7f", "2", esc, down);
	keys(enter, "node --test", esc);
	assert.match(text(), /→ Check command +node --test/);
	const save = fleet.save;
	fleet.save = () => {
		throw Error("revision conflict");
	};
	keys(end, enter);
	assert.match(text(), /revision conflict/);
	fleet.save = save;
	keys(enter);
	assert.equal(calls.length, 1);
	const [, saved, prior] = calls[0];
	assert.equal(prior, definition);
	const next = JSON.parse(saved);
	assert.equal(next.steps[0].count, 2);
	assert.deepEqual(next.suites.project, [["node", "--test"]]);

	recipe();
	keys(down, down, down, enter, end, enter);
	assert.deepEqual(calls[1], ["save", definition]);
	fleet.recipes = () => [];
	fleet.runs = () => [];
	assert.match(text(), /No Fleet runs yet/);
	keys("\x1b[H", down, down, down, enter);
	assert.match(text(), /JSON/);
	keys(end, enter);
	assert.deepEqual(calls[2], ["save", "{}"]);
});

test("a storage failure leaves agents and settings usable", () => {
	const { keys, text, fleet, widths } = fixture();
	fleet.recipes = () => {
		throw Error("recipe folder is not private");
	};
	fleet.runs = fleet.recipes;
	widths();
	assert.match(text(80), /Unavailable +recipe folder is not private[\s\S]*coder/);
	keys("\x1b[H", down, down, down, enter);
	assert.match(text(), /recipe folder is not private/);
	keys(enter);
	assert.match(text(), /Agents/);
});

test("an open run page follows the run and keeps the selected action", () => {
	const { keys, text, group, changed } = fixture();
	keys(end, enter, down);
	assert.match(text(), /→ Resume/);
	group.details = "Running: 3/4 attempts finished";
	group.actions = ["Resume", "Cancel"];
	changed();
	assert.match(text(), /3\/4 attempts/);
	assert.match(text(), /→ Resume/);
	group.actions = [];
	changed();
	assert.match(text(), /→ Back to runs/);
});

test("Fleet test blocks duplicate input, reports failures and uses rebound hints", async () => {
	const { recipe, keys, text, context, fleet } = fixture();
	recipe();
	context.keybindings = new KeybindingsManager(TUI_KEYBINDINGS, {
		"tui.select.confirm": ["ctrl+y"],
		"tui.select.cancel": ["ctrl+x"],
	});
	keys(down);
	assert.match(text(), /Ctrl\+Y practice run/);
	assert.match(text(), /Ctrl\+X/);
	const success = fleet.test;
	let count = 0;
	fleet.test = async () => {
		count++;
		throw Error("validation failed");
	};
	keys("\x19", "\x19");
	assert.match(text(), /Practice run: 比較/);
	assert.doesNotMatch(text(), /Ctrl\+Y/);
	await tick();
	assert.equal(count, 1);
	assert.match(text(), /validation failed/);
	fleet.test = success;
	keys("\x19");
	await tick();
	assert.match(text(), /checks passed/);
	keys(up);
	assert.doesNotMatch(text(), /checks passed/);
});

test("Fleet runs page through evidence, confirm irreversible actions and reject stale actions", async () => {
	const { keys, text, widths, group, calls } = fixture();
	keys(end, enter);
	widths();
	for (let i = 0; i < 10 && !text().includes("final evidence"); i++) keys(page);
	assert.match(text(), /final evidence/);
	keys("\x1b[H");
	const names = { Cancel: "Stop run", Apply: "Apply changes", Accept: "Mark done", Approve: "Approve" };
	group.labels = { Accept: "Mark done" };
	for (const [index, action] of group.actions.entries()) {
		const move = () => keys(...Array(index).fill(down), enter);
		move();
		if (index >= 3) {
			assert.match(text(), /\? *│/);
			assert.ok(text().includes(names[action]), action);
			keys(esc);
			assert.equal(calls.length, index);
			move();
			keys(enter);
		}
		await tick();
		assert.deepEqual(calls[index], ["r1", action]);
		assert.match(text(), /updated/);
	}
	keys(down, down, down, enter);
	group.actions = [];
	keys(enter);
	await tick();
	assert.match(text(), /Run changed/);
	assert.equal(calls.length, 7);
});

test("Japanese Fleet labels fit narrow frames", () => {
	const { recipe, keys, widths, text } = fixture("ja");
	widths();
	assert.match(text(), /レシピ/);
	recipe();
	widths();
	assert.match(text(), /複製/);
	keys(esc, end, enter);
	widths();
	assert.match(text(), /承認/);
});
