// Adapt only the in-memory release entry. Keep the selection local to the command and its
// deferred goal-start builder; never stash it in a persisted objective or a session preference.
export function adaptMultiloop(source, modulePath) {
	function replace(anchor, replacement) {
		if (source.split(anchor).length !== 2) throw new Error(`Unexpected multiloop workflow anchor: ${anchor}`);
		source = source.replace(anchor, () => replacement);
	}
	const factory = "export default function (pi: ExtensionAPI) {";
	replace(
		factory,
		`${factory}
  const workflows = multiloopWorkflows(pi);
  const fleetAssignments = new WeakSet<LoopState>();
  function launchWorkflow(prompt: string, recipe: string | undefined, state: LoopState, ctx: ExtensionContext) {
    if (!recipe) return prompt;
    const { lane, runTag } = state;
    const sessionId = ctx.sessionManager.getSessionId();
    const active = () => state.status === "running" && activeStates.get(stateKey(state)) === state && runOwners.get(stateKey(state)) === sessionId;
    const remaining = () => state.tokenBudget === undefined ? undefined : Math.max(0, state.tokenBudget - accountedTokens(readAccounting(state)));
    if (active() && !fleetAssignments.has(state)) {
      fleetAssignments.add(state);
      let reservation = 0;
      pi.events.emit("jouzu:fleet-assignment", {
        sessionId, lane, runTag, recipe, task: state.goal, active, remaining,
        reserve(tokens: number) {
          if (!active() || reservation || tokens > (remaining() ?? Infinity)) throw Error("Fleet campaign budget changed.");
          const accounting = readAccounting(state);
          accounting.inputTokens += tokens;
          state.accounting = accounting;
          saveState(ctx.cwd, {lane, runTag}, state);
          reservation = tokens;
        },
        settle(input: number, output: number) {
          if (!reservation || !active()) return;
          const accounting = readAccounting(state);
          accounting.inputTokens += input - reservation;
          accounting.outputTokens += output;
          reservation = 0;
          state.accounting = accounting;
          saveState(ctx.cwd, {lane, runTag}, state);
        },
      });
    }
    return workflows.launch(prompt, recipe, state);
  }`,
	);
	for (const name of ["goal", "multiloop"]) {
		const start = source.indexOf(`pi.registerCommand("${name}", {`);
		const end = source.indexOf("const trimmed = args.trim();", start);
		if (start < 0 || end < 0) throw new Error(`Missing multiloop command: ${name}`);
		const header = source.slice(start, end);
		replace(
			header,
			`${header}const selection = workflows.command("${name}", args, ctx);
      if (!selection) return;
      args = selection.args;
      `,
		);
	}
	replace("async function startQuickGoal(", "async function startQuickGoal(recipe: string | undefined,");
	replace("await startQuickGoal(ctx,", "await startQuickGoal(selection.recipe, ctx,");
	const goal = "buildQuickGoalStartPrompt({ lane: state.lane, runTag: state.runTag, objective })";
	replace(goal, `launchWorkflow(${goal}, recipe, state, ctx)`);
	const setup =
		'if (trimmed === "guide" || trimmed === "wizard" || trimmed === "setup") {\n        pi.sendUserMessage(buildSetupGuidePrompt()';
	replace(
		setup,
		setup.replace("buildSetupGuidePrompt()", "workflows.setup(buildSetupGuidePrompt(), selection.recipe, ctx)"),
	);
	replace("buildSetupGuidePrompt(trimmed)", "workflows.setup(buildSetupGuidePrompt(trimmed), selection.recipe, ctx)");
	replace(
		'goal: Type.String({ description: "Confirmed user goal" }),',
		`goal: Type.String({ description: "Confirmed user goal" }),
    workflowSetup: Type.Optional(Type.String({ description: "Only for a workflow proposal: copy its setup ID after user approval." })),`,
	);
	replace(
		'markLoopTurn("multiloop_start");',
		`const recipe = workflows.consume(params.workflowSetup, ctx);
      markLoopTurn("multiloop_start");`,
	);
	replace(
		"return textResult(buildLoopStartPrompt(state));",
		"return textResult(launchWorkflow(buildLoopStartPrompt(state), recipe, state, ctx));",
	);
	return `import { multiloopWorkflows } from ${JSON.stringify(modulePath)};\n${source}`;
}
