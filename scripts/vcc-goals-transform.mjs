const replaceOnce = (source, before, after) => {
	if (source.split(before).length !== 2) throw new Error("VCC goal patch source anchor differs.");
	return source.replace(before, after);
};

export const transforms = {
	"src/hooks/before-compact.ts": (source) =>
		replaceOnce(
			`import { branchRequestIndices } from "../core/jouzu-goals";\n${source}`,
			"      sourceIndices,\n      previousSummary: preparation.previousSummary,",
			"      sourceIndices,\n      requestIndices: branchRequestIndices(branchEntries as any[], globalIndexById, firstKeptEntryId),\n      previousSummary: preparation.previousSummary,",
		),
	"src/core/summary-messages.ts": (source) =>
		replaceOnce(
			`import { goalMetadata } from "./jouzu-goals";\n${source}`,
			"    return { ...converted, injected: true };\n  }\n  return converted;",
			"    return { ...converted, injected: true, ...goalMetadata(message) };\n  }\n  return { ...converted, ...goalMetadata(message) };",
		),
	"src/types.ts": (source) =>
		replaceOnce(
			source,
			'{ kind: "user"; text: string; sourceIndex?: number; injected?: boolean }',
			'{ kind: "user"; text: string; sourceIndex?: number; injected?: boolean; goalEligible?: boolean; goalText?: string }',
		),
	"src/core/normalize.ts": (source) =>
		replaceOnce(
			source,
			'if (text) blocks.push({ kind: "user", text, sourceIndex: msgIndex, ...(injected ? { injected } : {}) });',
			'if (text) blocks.push({ kind: "user", text, sourceIndex: msgIndex, ...(injected ? { injected } : {}), goalEligible: (msg as any).jouzuGoalEligible, goalText: (msg as any).jouzuGoalText });',
		),
	"src/extract/user-messages.ts": (source) =>
		replaceOnce(
			source,
			'    if (b.kind !== "user" || b.injected) continue;\n    const line = userLine(b.text);',
			'    if (b.kind !== "user" || b.goalEligible === false || (b.injected && b.goalEligible !== true)) continue;\n    const line = userLine(b.goalText ?? b.text);',
		),
	"src/sections.ts": (source) =>
		replaceOnce(source, "  filesAndChanges: string[];", "  filesAndChanges: string[];\n  sessionGoals?: string[];"),
	"src/core/format.ts": (source) =>
		replaceOnce(
			source,
			'  const headerParts = [\n    section("Files And Changes",',
			'  const headerParts = [\n    section("Session Goal", data.sessionGoals ?? []),\n    section("Files And Changes",',
		),
	"src/core/summarize.ts": (source) => {
		source = replaceOnce(
			`import { extractGoals, mergeSessionGoals, retainRequestRefs, stripRequestRefs } from "./jouzu-goals";\n${source}`,
			'const HEADER_NAMES = ["Files And Changes", "Commits", "Tracked Commands", "User Messages"];',
			'const HEADER_NAMES = ["Session Goal", "Files And Changes", "Commits", "Tracked Commands", "User Messages"];',
		);
		source = replaceOnce(
			source,
			"const mergeHeaderSection = (header: string, prev: string, fresh: string): string => {",
			'const mergeHeaderSection = (header: string, prev: string, fresh: string): string => {\n  if (header === "Session Goal") return mergeSessionGoals(prev, fresh);',
		);
		source = replaceOnce(
			source,
			"const fresh = formatSummary(data,",
			"const fresh = formatSummary({ ...data, sessionGoals: extractGoals(blocks) },",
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
		return replaceOnce(
			source,
			"return wrapLongLines(merged + SEPARATOR + RECALL_NOTE);",
			'return (requestRefs ? requestRefs + SEPARATOR : "") + wrapLongLines(merged + SEPARATOR + RECALL_NOTE);',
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
		source = replaceOnce(
			source,
			"  dropped?: string[];\n}",
			"  dropped?: string[];\n  /** Other selected operations, in order, to run when the action names no existing entry. */\n  fallbacks?: RecallAction[];\n}",
		);
		source = replaceOnce(
			source,
			"  const hasRange = Array.isArray(params.range) && params.range.length > 0;",
			`  const touched = normalizeRecallMode(params.mode) === "touched";
  const declinedRange = (Boolean(q) || indices.length > 0 || touched) &&
    Array.isArray(params.range) && params.range.every((n) => typeof n === "number" && n <= 0);
  const hasRange = Array.isArray(params.range) && params.range.length > 0 && !declinedRange;`,
		);
		// One operation runs. It is never an error to fill in another, and a value that names no entry
		// must not stop an operation that can answer.
		return replaceOnce(
			source,
			`  if (set.expand) return req({ kind: "expand", indices }, ["expand"]);
  if (hasRange) return req({ kind: "range", range: params.range!, page: Math.max(1, params.page ?? 1) }, ["range", "page"]);
  if (q) return req({ kind: "search", query: params.query!, page: Math.max(1, params.page ?? 1) }, ["query", "page"]);
`,
			`  const page = Math.max(1, params.page ?? 1);
  const search: RecallAction[] = q ? [{ kind: "search", query: params.query!, page }] : [];
  const range: RecallAction[] = hasRange ? [{ kind: "range", range: params.range!, page }] : [];
  if (set.expand) {
    const [lo, hi] = hasRange ? (params.range as number[]) : [];
    const sameEntries = hasRange && indices.every((n) => n >= lo && n <= hi);
    return { ...req({ kind: "expand", indices }, sameEntries ? ["expand", "range"] : ["expand"]), fallbacks: [...range, ...search] };
  }
  if (hasRange) return { ...req(range[0], ["range", "page"]), fallbacks: search };
  if (q) return req(search[0], ["query", "page"]);
`,
		);
	},
	"src/core/recall-run.ts": (source) => {
		for (const [before, after] of [
			[
				`touched: "mode:'touched' runs alone"`,
				`touched: "mode:'touched' runs alone; to use the others, omit it or send mode:'hybrid'"`,
			],
			[
				'expand: "expand runs alone; send the rest in a separate call"',
				'expand: "expand runs alone; to use the others, omit it or send expand:[]"',
			],
			[
				'range: "range runs alone; send the rest in a separate call"',
				'range: "range runs alone; to search with query, omit it or send range:[0, 0]"',
			],
			[
				"IGNORED_REASON[request.action.kind]}",
				'request.ignored.join() === "page" ? IGNORED_REASON.recent : IGNORED_REASON[request.action.kind]}',
			],
			[
				`  capOutput(ignoredNote(request) + runAction(request, view, hints));
`,
				`{
  const action = [request.action, ...(request.fallbacks ?? [])].find((candidate) => namesEntries(candidate, view));
  if (!action || action === request.action) return capOutput(ignoredNote(request) + runAction(request, view, hints));
  return capOutput(
    \`\${actionEntries(request.action)} is not in session history; \${action.kind === "search" ? "searched for the query" : "read the range"} instead.\\n\\n\` +
    runAction({ ...request, action }, view, hints));
};

const actionEntries = (action: RecallRequest["action"]): string =>
  action.kind === "expand" ? action.indices.map((i) => \`#\${i}\`).join(", ")
    : action.kind === "range" ? \`#\${action.range[0]}..#\${action.range[1]}\`
    : "";

/** Whether an action has any entry to return, on this path or on an edited or retried one. */
const namesEntries = (action: RecallRequest["action"], view: RecallView): boolean => {
  const exists = (test: (index: number) => boolean) => view.widen().load(false).rendered.some((m) => test(m.index));
  if (action.kind === "expand") return exists((n) => action.indices.includes(n));
  if (action.kind === "range") return exists((n) => n >= (action.range[0] as number) && n <= (action.range[1] as number));
  return true;
};
`,
			],
			[
				`    case "range":
      return runRange(action.range, action.page, view);
`,
				`    case "range":
      // Every argument at its default: there is nothing at #0, so show what an empty call shows.
      if (action.range.every((n) => typeof n === "number" && n <= 0) && !namesEntries(action, view))
        return runAction({ ...request, action: { kind: "recent" } }, view, hints);
      return runRange(action.range, action.page, view);
`,
			],
		])
			source = replaceOnce(source, before, after);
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
