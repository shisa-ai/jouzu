export interface FleetCharge {
	stage: string;
	/** Includes cached input. */
	input: number | null;
	cached: number | null;
	output: number | null;
	cost: number | null;
	durationMs: number;
	queueMs: number;
	retry?: boolean;
	reused?: boolean;
}

export interface FleetRow {
	task: string;
	repeat: number;
	arm: string;
	passed: boolean;
	grades: Record<string, boolean>;
	selected?: string;
	abstained?: boolean;
	verificationFailed?: boolean;
	refinement?: boolean;
	hashes?: Record<string, string>;
	failure?: string;
	elapsedMs: number;
	charges: FleetCharge[];
	decisions: { round: string; order: string[]; pick?: string }[];
	repair?: { resolved: number; regressions: number; unresolved: number; exhausted: boolean };
}

function grouped<T>(items: T[], key: (item: T) => string) {
	const groups = new Map<string, T[]>();
	for (const item of items) {
		const name = key(item);
		const group = groups.get(name);
		if (group) group.push(item);
		else groups.set(name, [item]);
	}
	return groups;
}

function rate(n: number, denominator: number) {
	return denominator ? n / denominator : null;
}

function sum(values: number[]) {
	return values.reduce((a, b) => a + b, 0);
}

function timing(values: number[]) {
	values.sort((a, b) => a - b);
	const n = values.length;
	return {
		median: n ? (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2 : null,
		p95: values[Math.ceil(n * 0.95) - 1] ?? null,
	};
}

function measured(value: number | null): value is number {
	return value !== null && Number.isFinite(value) && value >= 0;
}

function usage(charges: FleetCharge[], missingRows = 0) {
	function metric(field: "input" | "cached" | "output" | "cost" | "durationMs" | "queueMs" | "tokens") {
		const known = charges
			.map((c) => {
				if (field !== "tokens") return c[field];
				return measured(c.input) && measured(c.output) ? c.input + c.output : null;
			})
			.filter(measured);
		const observed = sum(known);
		return {
			total: missingRows || known.length !== charges.length ? null : observed,
			observed: known.length ? observed : null,
			known,
			coverage: rate(known.length, charges.length),
		};
	}
	const input = metric("input"),
		cached = metric("cached"),
		output = metric("output"),
		tokens = metric("tokens"),
		duration = metric("durationMs"),
		queue = metric("queueMs"),
		cost = metric("cost");
	return {
		charges: charges.length,
		retries: charges.filter((c) => c.retry).length,
		input: input.total,
		cached: cached.total,
		output: output.total,
		tokens: tokens.total,
		tokensCoverage: tokens.coverage,
		cost: cost.total,
		pricedCharges: cost.known.length,
		observedInput: input.observed,
		observedCached: cached.observed,
		observedOutput: output.observed,
		observedTokens: tokens.observed,
		inputCoverage: input.coverage,
		cachedCoverage: cached.coverage,
		outputCoverage: output.coverage,
		costCoverage: cost.coverage,
		observedCost: cost.observed,
		// Summed service time, not elapsed time for parallel work.
		outputPerSecond:
			output.total === null || duration.total === null ? null : rate(output.total * 1000, duration.total),
		totalDurationMs: duration.total,
		totalQueueMs: queue.total,
		durationCoverage: duration.coverage,
		queueCoverage: queue.coverage,
		durationMs: timing(duration.known),
		queueMs: timing(queue.known),
	};
}

function selection(pools: { grades: FleetRow["grades"]; selected?: string }[]) {
	let gradedPools = 0,
		mixedPools = 0,
		mixedFailingPicks = 0,
		mixedPassingPicks = 0,
		anyPass = 0,
		selectedPass = 0;
	for (const { grades, selected } of pools) {
		const values = Object.values(grades);
		if (!values.length || values.some((v) => typeof v !== "boolean")) continue;
		gradedPools++;
		const passed = selected !== undefined && grades[selected] === true;
		if (passed) selectedPass++;
		if (!values.includes(true)) continue;
		anyPass++;
		if (values.includes(false)) {
			mixedPools++;
			if (passed) mixedPassingPicks++;
			else if (selected !== undefined && grades[selected] === false) mixedFailingPicks++;
		}
	}
	return {
		gradedPools,
		gradeCoverage: rate(gradedPools, pools.length),
		anyPassRate: rate(anyPass, gradedPools),
		selectedPassRate: rate(selectedPass, gradedPools),
		mixedFailingPicks,
		mixedPools,
		mixedPassingPicks,
		mixedPickRate: rate(mixedPassingPicks, mixedPools),
	};
}

type Presentation = FleetRow["decisions"][number] & { row: FleetRow };

function roundStats(decisions: Presentation[], originals?: Presentation[]) {
	let discardedPassing = 0,
		abstentions = 0,
		reversedPairs = 0,
		changedPicks = 0,
		failingToPassing = 0,
		passingToFailing = 0;
	const picksByPosition: number[] = [],
		presentationsByPosition: number[] = [];
	const seen = new Map<string, string[]>();
	// Consume each original once. Only the reversed arm uses a separate reference arm.
	function key(row: FleetRow, order: string[]) {
		const pool = Object.keys(row.grades)
			.sort()
			.map((id) => [id, row.grades[id], row.hashes?.[id]]);
		return JSON.stringify([assignment(row), pool, order]);
	}
	function remember(row: FleetRow, order: string[], pick: string) {
		const id = key(row, order);
		const picks = seen.get(id) ?? [];
		picks.push(pick);
		seen.set(id, picks);
	}
	for (const { row, order, pick } of originals ?? []) {
		if (pick !== undefined && order.includes(pick)) remember(row, order, pick);
	}
	const pools = decisions.map(({ row, order, pick }) => {
		const grades = Object.fromEntries(order.map((id) => [id, row.grades[id]]));
		discardedPassing += order.filter((id) => id !== pick && grades[id] === true).length;
		while (picksByPosition.length < order.length) picksByPosition.push(0);
		for (let i = 0; i < order.length; i++) presentationsByPosition[i] = (presentationsByPosition[i] ?? 0) + 1;
		if (pick === undefined) abstentions++;
		else if (order.includes(pick)) {
			picksByPosition[order.indexOf(pick)]++;
			if (order.length > 1 && order.every((id) => typeof grades[id] === "boolean")) {
				const previous = seen.get(key(row, [...order].reverse()))?.shift();
				if (previous !== undefined) {
					reversedPairs++;
					if (previous !== pick) changedPicks++;
					if (!grades[previous] && grades[pick]) failingToPassing++;
					if (grades[previous] && !grades[pick]) passingToFailing++;
				} else if (!originals) remember(row, order, pick);
			}
		}
		return { grades, selected: pick };
	});
	return {
		decisions: decisions.length,
		...selection(pools),
		discardedPassing,
		abstentions,
		picksByPosition,
		presentationsByPosition,
		positionPickRates: picksByPosition.map((n, i) => rate(n, presentationsByPosition[i])),
		reversedPairs,
		changedPicks,
		changedPickRate: rate(changedPicks, reversedPairs),
		failingToPassing,
		passingToFailing,
	};
}

function success(row: FleetRow) {
	return row.passed && row.failure === undefined && !row.abstained && !row.verificationFailed;
}

function presentations(rows: FleetRow[]) {
	return grouped(
		rows.flatMap((row) => row.decisions.filter((d) => d.round !== "score").map((d) => ({ ...d, row }))),
		(d) => d.round,
	);
}

function summarize(rows: FleetRow[], reference?: FleetRow[]) {
	const successes = rows.filter(success).length;
	const failures = rows.filter((r) => r.failure !== undefined).length;
	const timeouts = rows.filter((r) => /time[ _-]?out|timed[ _-]?out|deadline exceeded/i.test(r.failure ?? "")).length;
	const modelFailures = rows.filter((r) =>
		/^(?:Output token limit|Invalid JSON|Unexpected reply format|No worker returned|Judge returned|Incomplete response|\[\s*\{)/.test(
			r.failure ?? "",
		),
	).length;
	const incompletePools = rows.filter((r) =>
		/^(?:Incomplete (?:generation|replay) pool|Missing (?:semifinals|contestant))/.test(r.failure ?? ""),
	).length;
	const budgetFailures = rows.filter((r) =>
		/^(?:Evaluation budget exhausted|Fleet (?:budget exhausted|start limit reached))/.test(r.failure ?? ""),
	).length;
	const repair = { runs: 0, resolved: 0, regressions: 0, unresolved: 0, exhausted: 0 };
	for (const { repair: r } of rows) {
		if (!r) continue;
		repair.runs++;
		repair.resolved += r.resolved;
		repair.regressions += r.regressions;
		repair.unresolved += r.unresolved;
		if (r.exhausted) repair.exhausted++;
	}
	const eligible = rows.filter((r) => !r.refinement);
	const rounds = presentations(eligible);
	const originals = reference && presentations(reference.filter((r) => !r.refinement));
	const elapsed = rows
		.filter((r) => measured(r.elapsedMs) && !(r.failure !== undefined && !r.elapsedMs))
		.map((r) => r.elapsedMs);
	const charges = rows.flatMap((r) => r.charges);
	const missingChargeRows = rows.filter((r) => !r.charges.length).length;
	const total = usage(charges, missingChargeRows);
	const stages = grouped(charges, (c) => c.stage);
	const selectors = charges.filter((c) =>
		/^(select(or|ion)?|judge|judging|check(s)?|tournament|cross-test)$/i.test(c.stage),
	);
	const selectorUsage = usage(selectors, missingChargeRows);
	const unknownReuse = rows.some(
		(r) =>
			r.arm === "stronger-final" &&
			r.charges.some((c) => c.stage === "judge") &&
			!r.charges.some((c) => c.stage === "judge" && c.reused),
	);
	return {
		assigned: rows.length,
		successes,
		passRate: rate(successes, rows.length),
		...selection(eligible),
		verificationFailures: rows.filter((r) => r.verificationFailed).length,
		abstentions: rows.filter((r) => r.abstained && !r.verificationFailed && r.failure === undefined).length,
		failures,
		timeouts,
		modelFailures,
		incompletePools,
		budgetFailures,
		infrastructureFailures: failures - timeouts - modelFailures - incompletePools - budgetFailures,
		repair,
		rounds: Object.fromEntries(
			[...rounds].map(([name, group]) => [name, roundStats(group, originals && (originals.get(name) ?? []))]),
		),
		elapsedMs: timing(elapsed),
		elapsedCoverage: rate(elapsed.length, rows.length),
		missingChargeRows,
		usage: total,
		stages: Object.fromEntries([...stages].map(([name, group]) => [name, usage(group)])),
		selectorCost: selectorUsage.cost,
		selectorUsage,
		incrementalSelectorUsage: unknownReuse
			? null
			: usage(
					selectors.filter((c) => !c.reused),
					missingChargeRows,
				),
		costPerSuccess: total.cost === null ? null : rate(total.cost, successes),
	};
}

const draws = 10000;

// Percentile bootstrap of task means, keeping every task's matched repeats together.
function bootstrap(deltas: number[], seed: number) {
	if (deltas.length < 2) return null;
	let state = seed >>> 0;
	const samples = Array.from({ length: draws }, () => {
		let total = 0;
		for (let i = 0; i < deltas.length; i++) {
			state = (Math.imul(1664525, state) + 1013904223) >>> 0;
			total += deltas[Math.floor((state / 4294967296) * deltas.length)];
		}
		return total / deltas.length;
	}).sort((a, b) => a - b);
	return [samples[draws * 0.025 - 1], samples[draws * 0.975 - 1]];
}

function assignment(row: FleetRow) {
	return JSON.stringify([row.task, row.repeat]);
}

function compare(rows: FleetRow[], solo: Map<string, FleetRow>, seed: number) {
	const matched: FleetRow[] = [],
		baseline: FleetRow[] = [];
	for (const row of rows) {
		const other = solo.get(assignment(row));
		if (other) {
			matched.push(row);
			baseline.push(other);
		}
	}
	const pairs = matched.length;
	const byTask = grouped(
		matched.map((row, i) => ({ task: row.task, arm: success(row), solo: success(baseline[i]) })),
		(pair) => pair.task,
	);
	const taskRates = [...byTask.values()].map((group) => ({
		arm: group.filter((pair) => pair.arm).length / group.length,
		solo: group.filter((pair) => pair.solo).length / group.length,
	}));
	const deltas = taskRates.map((p) => p.arm - p.solo);
	const arm = summarize(matched),
		control = summarize(baseline);
	const gain = arm.successes - control.successes;
	const cost = arm.usage.cost,
		soloCost = control.usage.cost;
	return {
		pairs,
		tasks: deltas.length,
		missingSolo: rows.length - pairs,
		missingArm: solo.size - pairs,
		incomplete: pairs !== rows.length || pairs !== solo.size,
		soloPassRate: control.passRate,
		passRate: arm.passRate,
		gradedPools: arm.gradedPools,
		anyPassRate: arm.anyPassRate,
		selectedPassRate: arm.selectedPassRate,
		// The paired estimate gives each task equal weight, unlike the raw assignment rates.
		taskPassRate: rate(sum(taskRates.map((p) => p.arm)), taskRates.length),
		taskSoloPassRate: rate(sum(taskRates.map((p) => p.solo)), taskRates.length),
		difference: rate(sum(deltas), deltas.length),
		constantTaskDelta: deltas.length > 0 && new Set(deltas).size === 1,
		ci95: bootstrap(deltas, seed),
		additionalSuccesses: pairs ? gain : null,
		costPerAdditionalSuccess: gain > 0 && cost !== null && soloCost !== null ? (cost - soloCost) / gain : null,
	};
}

/** One model and split, one assignment per (arm, task, repeat). */
export function fleetReport(rows: FleetRow[], seed: number) {
	const groups = grouped(rows, (r) => r.arm);
	for (const group of groups.values()) {
		group.sort((a, b) => (a.task === b.task ? a.repeat - b.repeat : a.task < b.task ? -1 : 1));
		if (new Set(group.map(assignment)).size !== group.length) throw new Error("Duplicate Fleet assignment");
	}
	const solo = new Map((groups.get("solo") ?? []).map((r) => [assignment(r), r]));
	const arms = Object.fromEntries(
		[...groups].map(([name, group]) => [
			name,
			{
				...summarize(group, name === "reversed" ? (groups.get("tournament") ?? []) : undefined),
				vsSolo: name === "solo" ? null : compare(group, solo, seed),
			},
		]),
	);
	return { seed, draws, arms };
}
