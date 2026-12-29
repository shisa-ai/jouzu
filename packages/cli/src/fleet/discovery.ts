import { z } from "zod";

export interface Revision {
	id: string;
	checks: { passed: boolean; output: string }[];
}

const text = z.string().regex(/\S/);
const candidate = z.looseObject({
	id: text,
	checks: z.array(z.looseObject({ passed: z.boolean(), output: z.string() })),
});
const observation = z.strictObject({
	requirement: text,
	severity: z.enum(["blocker", "minor"]),
	location: text,
	failure: text,
	evidence: text,
});
const review = z.strictObject({ revision: text, findings: z.array(observation) });
const decision = z.strictObject({
	revision: text,
	dispositions: z.array(
		z.union([
			z.strictObject({ id: text, disposition: z.enum(["repair", "dismiss", "disputed"]), rationale: text }),
			z.strictObject({ id: text, disposition: z.literal("duplicate"), duplicateOf: text, rationale: text }),
		]),
	),
});
const confirmation = z.strictObject({
	revision: text,
	scopeChanged: z.boolean(),
	results: z.array(z.strictObject({ id: text, status: z.enum(["resolved", "reopened"]), evidence: text })),
	regressions: z.array(observation),
	followUps: z.array(text),
});
const unavailable = z.strictObject({ revision: text, unevaluated: text });

type Finding = z.infer<typeof observation> & { id: string; revision: string; reviewer: string };
type Disposition = z.infer<typeof decision>["dispositions"][number];

export interface DiscoveryReport {
	complete: boolean;
	revision: Revision;
	unresolved: string[];
	resolved: string[];
	regressions: string[];
	exhausted: boolean;
	findings: Finding[];
	reviews: { reviewer: string; revision: string; focus: string; ids: string[] }[];
	dispositions: Disposition[];
	repairs: { key: string; from: string; to: string; ids: string[] }[];
	confirmations: (z.infer<typeof confirmation> & { reviewer: string })[];
	followUps: string[];
	summary: string;
}

function requireCoverage(expected: Finding[], replies: { id: string }[]): void {
	const missing = new Set(expected.map((f) => f.id));
	for (const { id } of replies) {
		if (!missing.delete(id)) throw new Error(`Unknown or repeated finding ID: ${id}`);
	}
	if (missing.size) throw new Error(`Missing finding IDs: ${[...missing].join(", ")}`);
}

const focuses = ["correctness", "integration", "test coverage"];
const shape = '{"requirement":"...","severity":"blocker|minor","location":"...","failure":"...","evidence":"..."}';

export async function discover(options: {
	initial: Revision;
	reviewers: number;
	rounds: number;
	reviewOnly: boolean;
	/** `schema` accepts a valid reply, so a malformed one can be requested again. */
	ask: (key: string, prompt: string, revision: Revision, schema: z.ZodType) => Promise<unknown>;
	repair: (key: string, prompt: string, revision: Revision) => Promise<Revision>;
	save: (report: DiscoveryReport) => void;
}): Promise<DiscoveryReport> {
	const { reviewers, rounds, reviewOnly, ask, repair, save } = options;
	z.int().positive().parse(reviewers);
	z.int().nonnegative().parse(rounds);
	z.boolean().parse(reviewOnly);
	const report: DiscoveryReport = {
		complete: false,
		revision: candidate.parse(options.initial),
		unresolved: [],
		resolved: [],
		regressions: [],
		exhausted: false,
		findings: [],
		reviews: [],
		dispositions: [],
		repairs: [],
		confirmations: [],
		followUps: [],
		summary: "",
	};
	const seen = new Set([report.revision.id]);
	const decisions = new Map<string, Disposition>();
	const resolved = new Set<string>();
	function primary(id: string) {
		const d = decisions.get(id);
		return d?.disposition === "duplicate" ? d.duplicateOf : id;
	}
	function checkpoint(message: string) {
		report.unresolved = [];
		report.resolved = [];
		for (const { id } of report.findings) {
			const root = primary(id);
			if (resolved.has(root)) report.resolved.push(id);
			else if (decisions.get(root)?.disposition !== "dismiss") report.unresolved.push(id);
		}
		report.summary = `${message} Open: ${report.unresolved.join(", ") || "none"}. Resolved: ${report.resolved.join(", ") || "none"}.`;
		save(structuredClone(report));
		return report;
	}
	function record(reviewer: string, observations: z.infer<typeof observation>[]) {
		return observations.map((item) => {
			const finding = { ...item, reviewer, revision: report.revision.id, id: `F${report.findings.length + 1}` };
			report.findings.push(finding);
			return finding;
		});
	}
	async function respond<T extends z.ZodType<{ revision: string }>>(
		key: string,
		task: string,
		schema: T,
		batch?: Finding[],
	) {
		const id = JSON.stringify(report.revision.id);
		const prompt = `Read-only. Return the exact JSON shape shown, no extra fields or Markdown. Use nonempty strings and choose one value for | alternatives. ${task} If unable to evaluate, return {"revision":${id},"unevaluated":"reason"}.`;
		const reply = await ask(
			key,
			batch ? `${prompt}\nFindings: ${JSON.stringify(batch)}` : prompt,
			structuredClone(report.revision),
			z.union([unavailable, schema]),
		);
		const skipped = unavailable.safeParse(reply);
		if (skipped.success) {
			checkpoint(`${key} unevaluated: ${skipped.data.unevaluated}. Supervisor must review.`);
			return;
		}
		const result = schema.parse(reply);
		if (result.revision !== report.revision.id) {
			checkpoint(`Stale ${key} evidence for ${result.revision}. Supervisor must verify the revision.`);
			return;
		}
		return result;
	}

	// Each fresh reviewer sees only its focus and the same checked snapshot.
	for (let i = 0; i < reviewers; i++) {
		const reviewer = `review-${i + 1}`;
		const focus = focuses.filter((_, j) => j % reviewers === i).join(", ") || focuses[i % focuses.length];
		const reply = await respond(
			reviewer,
			`Review ${focus}. Report reproducible failures; use [] if none. {"revision":${JSON.stringify(report.revision.id)},"findings":[${shape}]}`,
			review,
		);
		if (!reply) return report;
		const ids = record(reviewer, reply.findings).map((f) => f.id);
		report.reviews.push({ reviewer, revision: reply.revision, focus, ids });
		checkpoint(`${reviewer} evaluated ${focus}.`);
	}

	let pending = report.findings.slice();
	for (let round = 0; ; round++) {
		if (pending.length) {
			const reply = await respond(
				`decide-${round}`,
				`As supervisor, decide each ID once. Keep contested blockers disputed. For duplicates only, add duplicateOf naming a nonduplicate ID in this batch. {"revision":${JSON.stringify(report.revision.id)},"dispositions":[{"id":"...","disposition":"repair|dismiss|disputed|duplicate","rationale":"..."}]}`,
				decision,
				pending,
			);
			if (!reply) return report;
			requireCoverage(pending, reply.dispositions);
			const roots = new Set(reply.dispositions.filter((d) => d.disposition !== "duplicate").map((d) => d.id));
			for (const d of reply.dispositions) {
				if (d.disposition === "duplicate" && !roots.has(d.duplicateOf))
					throw new Error(`Invalid duplicate target: ${d.duplicateOf}`);
				decisions.set(d.id, d);
			}
			report.dispositions.push(...reply.dispositions);
			checkpoint("Supervisor recorded dispositions.");
		}
		const accepted = report.findings.filter((f) => decisions.get(f.id)?.disposition === "repair");
		const targets = accepted.filter((f) => !resolved.has(f.id));
		if (reviewOnly) {
			report.complete = true;
			return checkpoint("Review complete. Supervisor must decide any open findings.");
		}
		if (report.dispositions.some((d) => d.disposition === "disputed")) {
			return checkpoint("Supervisor must settle disputed findings.");
		}
		if (!targets.length) {
			report.complete = report.revision.checks.every((c) => c.passed);
			return checkpoint(
				report.revision.checks.some((c) => !c.passed)
					? "Supervisor must investigate failing checks."
					: "No open findings.",
			);
		}
		if (round === rounds) {
			report.exhausted = true;
			return checkpoint("Confirmation limit reached. Supervisor must decide whether to authorize further repairs.");
		}

		const key = `repair-${round + 1}`;
		const from = report.revision.id;
		const prompt = `Repair only these named failures in revision ${JSON.stringify(from)}. Preserve unrelated behavior.\nFindings: ${JSON.stringify(targets)}`;
		const next = candidate.parse(await repair(key, prompt, structuredClone(report.revision)));
		report.repairs.push({ key, from, to: next.id, ids: targets.map((f) => f.id) });
		report.revision = next;
		// A new snapshot invalidates even earlier confirmations until rechecked.
		resolved.clear();
		if (seen.has(next.id)) return checkpoint("Stale repair revision. Supervisor must verify the change.");
		seen.add(next.id);
		checkpoint(`Awaiting confirmation of ${key}.`);
		const reviewer = `confirm-${round + 1}`;
		const reply = await respond(
			reviewer,
			`Verify every ID once, including previous fixes. Reopen unproven fixes. Report only regressions introduced since ${JSON.stringify(from)}; put unrelated observations in followUps. Flag scope changes. Use [] for none. {"revision":${JSON.stringify(next.id)},"scopeChanged":false,"results":[{"id":"...","status":"resolved|reopened","evidence":"..."}],"regressions":[${shape}],"followUps":["..."]}`,
			confirmation,
			accepted,
		);
		if (!reply) return report;
		requireCoverage(accepted, reply.results);
		report.confirmations.push({ reviewer, ...reply });
		report.followUps.push(...reply.followUps);
		pending = record(reviewer, reply.regressions);
		report.regressions.push(...pending.map((f) => f.id));
		if (reply.scopeChanged) return checkpoint("Scope changed. Supervisor must review the assignment.");
		for (const result of reply.results) {
			if (result.status === "resolved") resolved.add(result.id);
		}
		checkpoint(`${reviewer} evaluated ${next.id}.`);
	}
}

export function scriptedDiscovery(key: string, prompt: string, revision: Revision): unknown {
	const failed = revision.checks.find((c) => !c.passed);
	const base = { revision: revision.id };
	if (key.startsWith("review-")) {
		return {
			...base,
			findings: failed
				? [
						{
							requirement: "Pass acceptance checks",
							severity: "blocker",
							location: `check ${revision.checks.indexOf(failed) + 1}`,
							failure: "Acceptance check failed",
							evidence: failed.output.trim() || "Nonzero check status",
						},
					]
				: [],
		};
	}
	const batch: Finding[] = JSON.parse(prompt.split("\nFindings: ")[1]);
	if (key.startsWith("decide-")) {
		return {
			...base,
			dispositions: batch.map(({ id }, i) =>
				i
					? { id, disposition: "duplicate", duplicateOf: batch[0].id, rationale: "Same failed check" }
					: { id, disposition: "repair", rationale: "The failure violates the assignment" },
			),
		};
	}
	if (key.startsWith("confirm-")) {
		return {
			...base,
			scopeChanged: false,
			regressions: [],
			followUps: [],
			results: batch.map(({ id }) => ({
				id,
				status: failed ? "reopened" : "resolved",
				evidence: failed ? "Check still fails" : "Checks passed",
			})),
		};
	}
	throw new Error(`Unknown discovery key: ${key}`);
}
