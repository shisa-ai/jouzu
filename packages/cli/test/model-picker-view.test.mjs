import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseAndValidateModelCatalog } from "../dist/model-catalog.js";
import { catalogPickerModel } from "../dist/model-picker.js";
import {
	catalogRoutePolicy,
	countryName,
	endpointGroupSizes,
	filterPolicyRows,
	pickerItemKey,
	pickerItems,
	policyFilterActive,
	policyLocations,
	policyMatch,
} from "../dist/model-picker-view.js";

test("route policy needs a valid check date and keeps other fields independently", () => {
	assert.deepEqual(
		catalogRoutePolicy({ policy: { processing: ["JP", "JP"], storage: ["JP"], zdr: true, checkedAt: "2026-12-01" } }),
		{ processing: ["JP"], storage: ["JP"], zdr: true, checkedAt: "2026-12-01" },
	);
	// Only exact, assigned country codes count. "ß" would uppercase to SS, a real country; AB is unassigned.
	for (const code of ["jp", "ß", "ZZ", "EU", "EZ", "UN", "UK", "XK", "AA", "QM", "XA", "AB", "J", "JPN", 81]) {
		assert.deepEqual(
			catalogRoutePolicy({
				policy: { processing: ["JP", code], storage: [code], zdr: false, checkedAt: "2026-12-01" },
			}),
			{ zdr: false, checkedAt: "2026-12-01" },
			`${code} makes its whole list unknown`,
		);
	}
	for (const checkedAt of [undefined, "", "2026-02-30", "2026-12-1", "yesterday", 20261201]) {
		assert.equal(catalogRoutePolicy({ policy: { processing: ["JP"], zdr: true, checkedAt } }), undefined, checkedAt);
	}
	assert.deepEqual(
		catalogRoutePolicy({ policy: { processing: ["Japan"], storage: [], zdr: "yes", checkedAt: "2026-12-01" } }),
		{ checkedAt: "2026-12-01" },
		"malformed fields are unknown without discarding the policy",
	);
	assert.equal(catalogRoutePolicy(undefined), undefined);
	assert.equal(catalogRoutePolicy({ policy: [] }), undefined);
	assert.equal(catalogRoutePolicy({ price: {} }), undefined);
});

test("a location filter needs in-country processing and either no retention or in-country storage", () => {
	const japan = { location: "JP", zdr: false };
	const cases = [
		[{ processing: ["JP"], zdr: true }, "match"],
		[{ processing: ["JP"], storage: ["JP"], zdr: false }, "match"],
		[{ processing: ["JP"], storage: ["JP"] }, "match"],
		[{ processing: ["JP"], storage: ["US"], zdr: false }, "mismatch"],
		[{ processing: ["JP", "US"], zdr: true }, "mismatch"],
		[{ processing: ["US"] }, "mismatch"],
		[{ processing: ["JP"] }, "unknown"],
		[{ processing: ["JP"], zdr: false }, "unknown"],
		[{ storage: ["JP"] }, "unknown"],
		[{ zdr: true }, "unknown"],
		[undefined, "unknown"],
		[{ storage: ["US"] }, "mismatch"],
	];
	for (const [policy, expected] of cases) {
		const model = policy ? { policy: { ...policy, checkedAt: "2026-12-01" } } : {};
		assert.equal(policyMatch(model, japan), expected, JSON.stringify(policy));
	}
});

test("a ZDR filter matches only an explicit zero-retention claim", () => {
	const zdr = { zdr: true };
	assert.equal(policyMatch({ policy: { zdr: true, checkedAt: "2026-12-01" } }, zdr), "match");
	assert.equal(policyMatch({ policy: { zdr: false, checkedAt: "2026-12-01" } }, zdr), "mismatch");
	assert.equal(policyMatch({ policy: { processing: ["JP"], checkedAt: "2026-12-01" } }, zdr), "unknown");
	assert.equal(policyMatch({}, { zdr: false }), "match", "no filter matches everything");
	assert.equal(
		policyMatch({ policy: { processing: ["US"], checkedAt: "2026-12-01" } }, { location: "JP", zdr: true }),
		"mismatch",
		"a known mismatch outranks an unknown field",
	);
	assert.equal(policyFilterActive({ zdr: false }), false);
	assert.equal(policyFilterActive({ location: "JP", zdr: false }), true);
});

test("location choices come from published processing countries", () => {
	assert.deepEqual(
		policyLocations([
			{ policy: { processing: ["US", "JP"], checkedAt: "2026-12-01" } },
			{ policy: { processing: ["JP"], checkedAt: "2026-12-01" } },
			{ policy: { zdr: true, checkedAt: "2026-12-01" } },
			{},
		]),
		["JP", "US"],
	);
	assert.equal(countryName("JP", "en"), "Japan");
	assert.equal(countryName("JP", "ja"), "日本");
	assert.equal(countryName("JP", "not a locale tag"), "JP");
});

function row(modelId, overrides = {}) {
	return {
		section: "other",
		model: { provider: "p", modelId, name: modelId, available: true, ...overrides },
		contextFit: "unknown",
		favorite: false,
		projectDefault: false,
		rank: 0,
	};
}

test("endpoints of one model fold within one catalog only", () => {
	const shared = { catalogId: "a", canonicalModelId: "glm" };
	const rows = [
		row("zai/glm", shared),
		row("other"),
		row("glm", shared),
		row("glm", { catalogId: "b", canonicalModelId: "glm" }),
		row("route/glm", shared),
		row("solo", { catalogId: "a", canonicalModelId: "solo" }),
	];
	const folded = pickerItems(rows, new Set());
	assert.deepEqual(
		folded.map((item) => [item.row.model.modelId, item.group?.size, item.endpoint]),
		[
			["zai/glm", 3, undefined],
			["other", undefined, undefined],
			["glm", undefined, undefined],
			["solo", undefined, undefined],
		],
		"the group takes its first member's position; another catalog stays separate",
	);
	const groupKey = folded[0].group.key;
	const open = pickerItems(rows, new Set([groupKey]), endpointGroupSizes([...rows, row("x/glm", shared)]));
	assert.deepEqual(
		open.slice(0, 4).map((item) => [item.row.model.modelId, item.group?.total, item.endpoint?.last]),
		[
			["zai/glm", 4, undefined],
			["zai/glm", undefined, false],
			["glm", undefined, false],
			["route/glm", undefined, true],
		],
	);
	assert.notEqual(pickerItemKey(open[0]), pickerItemKey(open[1]), "a model row and its endpoint row are distinct");
	const lone = pickerItems([rows[0]], new Set([groupKey]), new Map([[groupKey, 3]]));
	assert.deepEqual(
		lone.map((item) => item.group),
		[{ key: groupKey, size: 1, total: 3, expanded: false }],
		"a lone listed endpoint keeps its hidden count but never expands",
	);
});

// The policy fixture backs manual checks of the Models filter, so it must stay a valid remote
// catalog whose offerings exercise each match rule.
test("the policy fixture catalog is valid and covers each location and retention outcome", () => {
	const text = readFileSync(join(import.meta.dirname, "..", "catalog", "fixtures", "policy-catalog-v1.json"), "utf8");
	const catalog = parseAndValidateModelCatalog(text, { remote: true });
	const models = catalog.modelOfferings.map((offering) =>
		catalogPickerModel(
			{ provider: offering.providerId, id: offering.modelId, name: offering.modelId, contextWindow: 1, maxTokens: 1 },
			catalog,
		),
	);
	const matching = (filter) =>
		models.filter((model) => policyMatch(model, filter) === "match").map((model) => model.modelId);
	assert.deepEqual(policyLocations(models), ["DE", "JP", "SG", "US"]);
	assert.deepEqual(matching({ location: "JP", zdr: false }), ["example-large", "tokyo/example-large", "example-fast"]);
	assert.deepEqual(matching({ location: "JP", zdr: true }), ["tokyo/example-large", "example-fast"]);
	assert.deepEqual(matching({ zdr: true }), [
		"tokyo/example-large",
		"example-fast",
		"sg/example-fast",
		"example-coder",
	]);
	assert.deepEqual(matching({ location: "DE", zdr: true }), []);
	assert.equal(models.find((model) => model.modelId === "example-undated").policy, undefined);
	assert.equal(
		policyMatch(
			models.find((model) => model.modelId === "example-partial"),
			{ location: "JP", zdr: false },
		),
		"unknown",
	);
	assert.deepEqual(
		[...endpointGroupSizes(models.map((model) => ({ model }))).values()],
		[3, 2],
		"two models offer several endpoints",
	);
});

test("filterPolicyRows keeps matches and counts hidden rows and unknowns", () => {
	const make = (modelId, policy) => ({ model: { provider: "p", modelId, ...(policy ? { policy } : {}) } });
	const rows = [
		make("jp", { processing: ["JP"], zdr: true, checkedAt: "2026-12-01" }),
		make("us", { processing: ["US"], zdr: true, checkedAt: "2026-12-01" }),
		make("none"),
	];
	const japan = filterPolicyRows(rows, { location: "JP", zdr: true });
	assert.deepEqual(
		japan.rows.map((row) => row.model.modelId),
		["jp"],
	);
	assert.deepEqual(japan.hidden, { total: 2, unknown: 1 });
	const all = filterPolicyRows(rows, { zdr: false });
	assert.equal(all.rows.length, 3);
	assert.deepEqual(all.hidden, { total: 0, unknown: 0 });
});
