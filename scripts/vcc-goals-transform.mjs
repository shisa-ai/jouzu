const replaceOnce = (source, before, after) => {
	if (source.split(before).length !== 2) throw new Error("VCC goal patch source anchor differs.");
	return source.replace(before, after);
};

export const transforms = {
	"src/hooks/before-compact.ts": (source) =>
		replaceOnce(
			replaceOnce(
				`import { branchRequestIndices, goalMetadata } from "../core/jouzu-goals";\n${source}`,
				"message: converted[0],",
				"message: { ...converted[0], ...goalMetadata(agentMessages[i]) },",
			),
			"      sourceIndices,\n      previousSummary: preparation.previousSummary,",
			"      sourceIndices,\n      requestIndices: branchRequestIndices(branchEntries as any[], globalIndexById, firstKeptEntryId),\n      previousSummary: preparation.previousSummary,",
		),
	"src/types.ts": (source) =>
		replaceOnce(
			source,
			'{ kind: "user"; text: string; sourceIndex?: number }',
			'{ kind: "user"; text: string; sourceIndex?: number; goalEligible?: boolean; goalText?: string }',
		),
	"src/core/normalize.ts": (source) =>
		replaceOnce(
			source,
			'if (text) blocks.push({ kind: "user", text, sourceIndex: msgIndex });',
			'if (text) blocks.push({ kind: "user", text, sourceIndex: msgIndex, goalEligible: (msg as any).jouzuGoalEligible, goalText: (msg as any).jouzuGoalText });',
		),
	"src/core/filter-noise.ts": (source) =>
		replaceOnce(source, 'out.push({ kind: "user", text: cleaned });', "out.push({ ...b, text: cleaned });"),
	"src/extract/goals.ts": (source) => {
		source = `import { isGoalCandidate, isNotificationGoal } from "../core/jouzu-goals";\n${source}`;
		source = replaceOnce(
			source,
			'if (b.kind !== "user") continue;',
			'if (b.kind !== "user" || b.goalEligible === false || (b.goalEligible === undefined && isNotificationGoal(b.text))) continue;',
		);
		source = replaceOnce(
			source,
			"const rawLines = nonEmptyLines(b.text);",
			"const goalText = b.goalText ?? b.text;\n    const rawLines = nonEmptyLines(goalText);",
		);
		source = replaceOnce(
			source,
			`    const leading = b.text.slice(0, LEADING_CHARS);
    if (SCOPE_CHANGE_RE.test(leading)) {
      latestScopeChange = lines.slice(0, 3).map((l) => clip(l, MAX_GOAL_CHARS));
    } else if (TASK_RE.test(leading) && lines[0].length > 15) {
      latestScopeChange = lines.slice(0, 2).map((l) => clip(l, MAX_GOAL_CHARS));
    }`,
			`    if (isGoalCandidate(goalText)) {
      latestScopeChange = lines.slice(0, 3).map((l) => clip(l, MAX_GOAL_CHARS));
    }`,
		);
		return replaceOnce(source, "return goals.slice(0, 8);", "return goals.slice(0, 12);");
	},
	"src/core/summarize.ts": (source) => {
		source = replaceOnce(
			`import { mergeSessionGoals, retainRequestRefs, stripRequestRefs } from "./jouzu-goals";\n${source}`,
			"  // Outstanding Context is volatile -- always use fresh only",
			'  if (header === "Session Goal") return mergeSessionGoals(prev, fresh);\n  // Outstanding Context is volatile -- always use fresh only',
		);
		source = replaceOnce(
			source,
			"  sourceIndices?: Array<number | undefined>;\n",
			"  sourceIndices?: Array<number | undefined>;\n  /** Session-global indices of the branch's user requests before the kept context. */\n  requestIndices?: readonly number[];\n",
		);
		source = replaceOnce(
			source,
			"  const blocks = filterNoise(normalize(input.messages, input.sourceIndices));",
			'  const requestRefs = retainRequestRefs(input.previousSummary ?? "", input.messages, input.sourceIndices, input.requestIndices);\n  const blocks = filterNoise(normalize(input.messages, input.sourceIndices));',
		);
		source = replaceOnce(
			source,
			"stripRecallNote(input.previousSummary)",
			"stripRecallNote(stripRequestRefs(input.previousSummary))",
		);
		source = replaceOnce(source, '  if (!merged) return "";', "  if (!merged) return requestRefs;");
		source = replaceOnce(
			source,
			"return wrapLongLines(merged + SEPARATOR + RECALL_NOTE);",
			'return (requestRefs ? requestRefs + SEPARATOR : "") + wrapLongLines(merged + SEPARATOR + RECALL_NOTE);',
		);
		return replaceOnce(
			source,
			'  if (idx < 0) return "";',
			`  if (idx < 0) return HEADER_NAMES.some((header) => text.startsWith(\`[\${header}]\`)) ? "" : text.trim();`,
		);
	},
	// A provider that requires every declared property leaves the model no way to omit range, which
	// has no empty value of its own, so read [0, 0] beside another selector as that omission.
	"src/core/recall-request.ts": (source) => {
		source = replaceOnce(
			source,
			"  const dropped: string[] = [];\n  const drop =",
			`  const dropped: string[] = [];
  for (const key of Object.keys(p)) if (p[key] === null) delete p[key];
  if (Array.isArray(p.range) && p.range.length === 0) delete p.range;
  const drop =`,
		);
		return replaceOnce(
			source,
			"  const hasRange = Array.isArray(params.range) && params.range.length > 0;",
			`  const touched = normalizeRecallMode(params.mode) === "touched";
  const declinedRange = (Boolean(q) || indices.length > 0 || touched) &&
    Array.isArray(params.range) && params.range.every((n) => n === 0);
  const hasRange = Array.isArray(params.range) && params.range.length > 0 && !declinedRange;`,
		);
	},
	"src/core/recall-run.ts": (source) => {
		source = replaceOnce(
			source,
			'expand: "expand runs alone; send the rest in a separate call"',
			'expand: "expand runs alone; to use the others, omit it or send expand:[]"',
		);
		source = replaceOnce(
			source,
			'range: "range runs alone; send the rest in a separate call"',
			'range: "range runs alone; to search with query, omit it or send range:[0, 0]"',
		);
		// Recall output labels entries by role, so a search for the label means the entries under it.
		return replaceOnce(
			source,
			"const runSearch = (query: string, page: number, view: RecallView, hints: RecallPagingHints, skip?: Set<number>): string => {\n",
			`const USER_LABEL_RE = /^\\\\?\\[user\\\\?\\]$/i;

const runUserRequests = (query: string, page: number, view: RecallView, hints: RecallPagingHints): string => {
  const entries = view.load(false).rendered.filter((m) => m.role === "user");
  if (entries.length === 0) return "No user requests in session history.";
  const totalPages = Math.ceil(entries.length / RANGE_PAGE_SIZE);
  const counts = \`\${entries.length} user request\${entries.length === 1 ? "" : "s"}\${view.scope === "all" ? ", scope: all" : ""}\`;
  if (page > totalPages) return \`Page \${page} is outside the available range 1-\${totalPages} (\${counts}).\`;
  const start = (page - 1) * RANGE_PAGE_SIZE;
  return formatRecallOutput(
    entries.slice(start, start + RANGE_PAGE_SIZE),
    undefined,
    totalPages > 1 ? \`Page \${page}/\${totalPages} (\${counts})\` : counts,
  ) + (page < totalPages ? hints.nextPage(query, view.scope, page + 1) : "");
};

const runSearch = (query: string, page: number, view: RecallView, hints: RecallPagingHints, skip?: Set<number>): string => {
  if (USER_LABEL_RE.test(query.trim())) return runUserRequests(query, page, view, hints);
`,
		);
	},
	"src/tools/recall.ts": (source) =>
		replaceOnce(
			replaceOnce(
				source,
				"A regex pattern also works. '#N:path' instead",
				"A regex pattern also works. '[user]' lists the user's requests. '#N:path' instead",
			),
			'#N is the number in summary refs like (#12) and in recall results.",\n        }),',
			'#N is the number in summary refs like (#12) and in recall results. Omit it, or send [0, 0], to use query, expand or mode.",\n        }),',
		),
};
