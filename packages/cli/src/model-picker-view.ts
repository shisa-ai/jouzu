import type { ModelRoutePolicy, PickerModel, PickerRow } from "./model-picker-ranking.js";
import { modelReferenceKey } from "./model-picker-state.js";

/** The Models filter. It hides rows only; selection, cycling, and requests never consult it. */
export interface ModelPolicyFilter {
	/** ISO 3166-1 alpha-2 code; offerings must process, and store or not retain, data only there. */
	location?: string;
	/** Require an offering whose terms retain no request or response data. */
	zdr: boolean;
}

export const NO_POLICY_FILTER: ModelPolicyFilter = Object.freeze({ zdr: false });

export function policyFilterActive(filter: ModelPolicyFilter): boolean {
	return filter.location !== undefined || filter.zdr;
}

// The 249 officially assigned ISO 3166-1 alpha-2 codes. Reserved and withdrawn codes (UK, EU, UN,
// XK, ZZ, ...) and user-assigned ranges are not countries, so a list containing one is unknown.
const COUNTRY_CODES: ReadonlySet<string> = new Set(
	(
		"AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
		"CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
		"GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT " +
		"JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY " +
		"MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM " +
		"PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ " +
		"TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
	).split(" "),
);
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** A list with any code that is not an assigned, uppercase country code is unknown as a whole. */
function countryCodes(value: unknown): string[] | undefined {
	if (!Array.isArray(value) || value.length === 0) return undefined;
	const valid = value.every((code) => typeof code === "string" && COUNTRY_CODES.has(code));
	return valid ? [...new Set(value as string[])] : undefined;
}

function calendarDate(value: unknown): string | undefined {
	if (typeof value !== "string" || !CALENDAR_DATE.test(value)) return undefined;
	const time = Date.parse(`${value}T00:00:00Z`);
	// Date.parse rolls 2026-02-30 forward; the round trip rejects such dates.
	return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value ? undefined : value;
}

/**
 * Read `metadata.policy`. A policy without a valid `checkedAt` date is ignored
 * whole; any other missing or malformed field is unknown on its own.
 */
export function catalogRoutePolicy(metadata: unknown): ModelRoutePolicy | undefined {
	if (!isRecord(metadata) || !isRecord(metadata.policy)) return undefined;
	const policy = metadata.policy;
	const checkedAt = calendarDate(policy.checkedAt);
	if (!checkedAt) return undefined;
	const processing = countryCodes(policy.processing);
	const storage = countryCodes(policy.storage);
	return {
		...(processing ? { processing } : {}),
		...(storage ? { storage } : {}),
		...(typeof policy.zdr === "boolean" ? { zdr: policy.zdr } : {}),
		checkedAt,
	};
}

export type PolicyMatch = "match" | "mismatch" | "unknown";

function within(codes: string[] | undefined, country: string): boolean | undefined {
	return codes ? codes.every((code) => code === country) : undefined;
}

/** A known mismatch outranks an unknown field; an unknown field never matches. */
export function policyMatch(model: Pick<PickerModel, "policy">, filter: ModelPolicyFilter): PolicyMatch {
	const policy = model.policy;
	const results: Array<boolean | undefined> = [];
	if (filter.zdr) results.push(policy?.zdr);
	if (filter.location !== undefined) {
		// Processing must stay in the country, and retained data must either not exist or stay there too.
		results.push(
			within(policy?.processing, filter.location),
			policy?.zdr === true ? true : within(policy?.storage, filter.location),
		);
	}
	if (results.includes(false)) return "mismatch";
	return results.includes(undefined) ? "unknown" : "match";
}

/** Processing countries published anywhere in the inventory, sorted by code. */
export interface PolicyFilterResult {
	rows: PickerRow[];
	/** Rows the filter hides, and how many of those lack a value the filter needs. */
	hidden: { total: number; unknown: number };
}

/** Apply the filter to listed rows. The list and the filter form's match count both use this. */
export function filterPolicyRows(rows: readonly PickerRow[], filter: ModelPolicyFilter): PolicyFilterResult {
	if (!policyFilterActive(filter)) return { rows: [...rows], hidden: { total: 0, unknown: 0 } };
	const kept: PickerRow[] = [];
	let unknown = 0;
	for (const row of rows) {
		const verdict = policyMatch(row.model, filter);
		if (verdict === "match") kept.push(row);
		else if (verdict === "unknown") unknown += 1;
	}
	return { rows: kept, hidden: { total: rows.length - kept.length, unknown } };
}

export function policyLocations(models: readonly Pick<PickerModel, "policy">[]): string[] {
	return [...new Set(models.flatMap((model) => model.policy?.processing ?? []))].sort();
}

const countryNames = new Map<string, Intl.DisplayNames | null>();

/** The localized country name, or the code when the runtime has no name for it. */
export function countryName(code: string, locale: string): string {
	let names = countryNames.get(locale);
	if (names === undefined) {
		try {
			names = new Intl.DisplayNames([locale], { type: "region", fallback: "code" });
		} catch {
			names = null;
		}
		countryNames.set(locale, names);
	}
	try {
		return names?.of(code) ?? code;
	} catch {
		return code;
	}
}

/** Endpoints of one model share a group only within one catalog. */
export function endpointGroupKey(model: Pick<PickerModel, "catalogId" | "canonicalModelId">): string | undefined {
	return model.catalogId && model.canonicalModelId ? `${model.catalogId}\0${model.canonicalModelId}` : undefined;
}

export interface PickerItem {
	row: PickerRow;
	/**
	 * Set on the row that stands for the listed endpoints of one model: two or more, or a single
	 * one when the filter hides the rest. Only a group of two or more expands.
	 */
	group?: { key: string; size: number; total: number; expanded: boolean };
	/** Set on an endpoint row listed under an expanded group. */
	endpoint?: { groupKey: string; last: boolean };
}

export function pickerItemKey(item: PickerItem): string {
	const key = modelReferenceKey(item.row.model);
	return item.endpoint ? `endpoint\0${key}` : key;
}

/** Endpoint counts per group, used to report endpoints a filter hides. */
export function endpointGroupSizes(rows: readonly PickerRow[]): Map<string, number> {
	const sizes = new Map<string, number>();
	for (const row of rows) {
		const key = endpointGroupKey(row.model);
		if (key) sizes.set(key, (sizes.get(key) ?? 0) + 1);
	}
	return sizes;
}

/**
 * Fold endpoints of one model under its highest-ranked member, keeping the
 * list order. A group with one listed endpoint is an ordinary row.
 */
export function pickerItems(
	rows: readonly PickerRow[],
	expanded: ReadonlySet<string>,
	totals: ReadonlyMap<string, number> = new Map(),
): PickerItem[] {
	const members = new Map<string, PickerRow[]>();
	for (const row of rows) {
		const key = endpointGroupKey(row.model);
		if (!key) continue;
		const group = members.get(key);
		if (group) group.push(row);
		else members.set(key, [row]);
	}
	const items: PickerItem[] = [];
	const placed = new Set<string>();
	for (const row of rows) {
		const key = endpointGroupKey(row.model);
		const group = key ? members.get(key) : undefined;
		const total = key && group ? Math.max(group.length, totals.get(key) ?? 0) : 0;
		if (!key || !group || total < 2) {
			items.push({ row });
			continue;
		}
		if (placed.has(key)) continue;
		placed.add(key);
		const open = group.length > 1 && expanded.has(key);
		items.push({ row, group: { key, size: group.length, total, expanded: open } });
		if (open) {
			for (const [index, member] of group.entries()) {
				items.push({ row: member, endpoint: { groupKey: key, last: index === group.length - 1 } });
			}
		}
	}
	return items;
}
