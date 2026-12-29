import assert from "node:assert/strict";
import { test } from "node:test";
import { KeybindingsManager, TUI_KEYBINDINGS, visibleWidth } from "@earendil-works/pi-tui";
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
const definition = '{"name":"比較"}';
const report = `${"日本語 🧪 verification\n".repeat(45)}final evidence`;
function fixture(locale = "en") {
	const calls = [];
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
			return "started";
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
		subscribe: () => () => {},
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
	return { view, context, fleet, group, text, keys, calls, widths, recipe };
}

test("Fleet assignment preserves cursor edits and requires confirmation after a pageable preview", async () => {
	const { view, context, recipe, keys, text, calls, widths } = fixture();
	widths();
	assert.match(text(), /Recipes[\s\S]*New recipe[\s\S]*Grouped runs/u);
	recipe();
	assert.match(text(), /Run[\s\S]*Edit[\s\S]*Duplicate[\s\S]*Test/u);
	keys(enter, enter, "a", "b", "\x1b[D", "測", "\x1b[C", " ", "x", esc);
	assert.equal(view.allowsGlobalNavigation(), false);
	keys(down, enter, enter);
	assert.match(text(), /Preview/);
	await tick();
	context.tui.terminal.rows = 13;
	widths();
	assert.match(text(), /Launch 比較/);
	assert.deepEqual(calls, [["preview", definition, "a測b x"]]);
	for (let i = 0; i < 20 && !text().includes("final evidence"); i++) keys(page);
	assert.match(text(), /final evidence/);
	keys(esc);
	assert.match(text(), /a測b x/);
	keys(down, enter);
	await tick();
	keys(enter, enter);
	await tick();
	assert.deepEqual(calls.slice(1), [
		["preview", definition, "a測b x"],
		["start", definition, "a測b x"],
	]);
	assert.match(text(), /started/);
});

test("Fleet JSON drafts cancel, retain failed edits, and save the prior revision only on edit", () => {
	const { view, recipe, keys, text, calls, widths, fleet } = fixture();
	recipe();
	keys(down, enter, enter, " ", esc);
	widths();
	view.route({ view: "workflow", query: "runs" });
	keys("\t", "\x1b[Z", esc);
	assert.deepEqual(calls, []);
	keys(down, enter, enter, " ", esc, down);
	const save = fleet.save;
	fleet.save = () => {
		throw Error("revision conflict");
	};
	keys(enter);
	assert.match(text(), /revision conflict/);
	fleet.save = save;
	keys(enter);
	assert.deepEqual(calls, [["save", `${definition} `, definition]]);
	recipe();
	keys(down, down, enter, down, enter);
	assert.deepEqual(calls[1], ["save", definition]);
	fleet.recipes = () => [];
	fleet.runs = () => [];
	assert.match(text(), /No grouped runs/);
	keys("\x1b[H", down, down, down, enter, down, enter);
	assert.deepEqual(calls[2], ["save", "{}"]);
});

test("Fleet test blocks duplicate input, reports failures and uses rebound hints", async () => {
	const { recipe, keys, text, context, fleet } = fixture();
	recipe();
	context.keybindings = new KeybindingsManager(TUI_KEYBINDINGS, {
		"tui.select.confirm": ["ctrl+y"],
		"tui.select.cancel": ["ctrl+x"],
	});
	keys(end);
	assert.match(text(), /Ctrl\+Y test/);
	assert.match(text(), /Ctrl\+X/);
	const success = fleet.test;
	let count = 0;
	fleet.test = async () => {
		count++;
		throw Error("validation failed");
	};
	keys("\x19", "\x19");
	assert.match(text(), /Test 比較/);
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

test("Grouped runs page through evidence, confirm irreversible actions and reject stale actions", async () => {
	const { keys, text, widths, group, calls } = fixture();
	keys(end, enter);
	widths();
	for (let i = 0; i < 10 && !text().includes("final evidence"); i++) keys(page);
	assert.match(text(), /final evidence/);
	keys("\x1b[H");
	for (const [index, action] of group.actions.entries()) {
		const move = () => keys(...Array(index).fill(down), enter);
		move();
		if (index >= 3) {
			assert.ok(text().includes(`${action} batch (r1)?`));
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
