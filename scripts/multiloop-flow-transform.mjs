export const extensionPath = "extensions/pi-multiloop/index.ts";

// Resolve saved budget targets without activating a lane. Charge observed usage
// before removing a paused goal from the states settled by agent_end.
export function recoverGoalBudget(source, reverse = false) {
	const changes = [
		['  pi.on("turn_end", (event) => {\n    const usage = collectAssistantUsage([event.message]);', '  // Charge a finalized response even if the deadline interrupts its tools.\n  pi.on("message_end", (event) => {\n    const usage = collectAssistantUsage([event.message]);'],
		['      const command = parseGoalCommand(options.args);', `      const budgetTarget = !options.persistence && /^tokens(?:\\s+(\\S+))?\\s+([^\\s/]+\\/[^\\s/]+)$/i.exec(trimmed);
      const command = parseGoalCommand(budgetTarget ? "tokens " + (budgetTarget[1] ?? "") : options.args);`],
		['      const goal = attachedQuickGoal();\n\n      switch (command.kind)', `      let goal = attachedQuickGoal();
      if ((command.kind === "showBudget" || command.kind === "setBudget") && (budgetTarget || !goal)) {
        const target = budgetTarget?.[2];
        const saved = goals.filter(loop => loop.status !== "archived" && (target ? formatLaneId(loop) === target : loop.status === "paused"));
        if (saved.length === 1) {
          const key = stateKey(saved[0]);
          goal = activeStates.get(key) ?? (pausedQuickGoal && stateKey(pausedQuickGoal) === key ? pausedQuickGoal : loadState(ctx.cwd, saved[0]));
        } else if (target || saved.length > 1) {
          ctx.ui.notify("Select a saved goal with /goal tokens [N|off] <lane/run-tag>. Use /goal to list goals.", "error");
          return;
        }
      }

      switch (command.kind)`],
		['              "  /goal tokens <N|off>         Change or remove the token cap.",','              "  /goal tokens [N|off] [lane/run-tag]   Inspect, change or remove a saved goal cap.",'],
		['    await multiloopFlow(ctx.sessionManager.getSessionId())?.transition?.(id, "paused");\n    state.status = "paused";', `    await multiloopFlow(ctx.sessionManager.getSessionId())?.transition?.(id, "paused");
    // If agent_end won the race it already accounted for this turn. Otherwise
    // this state will be absent from accountTurn; other lanes still need observed.
    if (agentRunning && isQuickGoal(state) && activeStates.get(key) === state) {
      const accounting = readAccounting(state);
      accounting.inputTokens += observed.input;
      accounting.outputTokens += observed.output;
      state.accounting = accounting;
    }
    state.status = "paused";`],
	];
	for (const [from, to] of reverse ? changes.reverse() : changes) source = reverse ? replace(source, to, from) : replace(source, from, to);
	return source;
}

// All resume entry points share this check before activation, timer renewal or dispatch.
export function guardGoalResume(source, reverse = false) {
	const signature = "  async function resumeLoop(ctx: ExtensionContext | ExtensionCommandContext, id: LaneId): Promise<LoopState | null> {";
	const start = `${signature}\n    const state = resumeState(ctx, id);\n    if (!state) return null;`;
	const changes = [[start, `${start.replace("LoopState | null", "LoopState | string | null")}
    if (isQuickGoal(state) && budgetExhausted(state)) {
      return "Goal token budget reached. Raise or clear the cap with /goal tokens <N|off>, then resume.";
    }`]];
	for (const [indent, variable, target, tool] of [
		[6, "state", "resolution.id", true],
		[8, "resumed", "resolution.id", false],
		[10, "resumed", "goalId(goal)", false],
		[8, "state", "resolution.id", false],
	]) {
		const prefix = "\n" + " ".repeat(indent);
		const call = `${prefix}const ${variable} = await resumeLoop(ctx, ${target});`;
		const report = tool ? `return textResult(${variable});` : `{ ctx.ui.notify(${variable}, "error"); return; }`;
		changes.push([call, `${call}${prefix}if (typeof ${variable} === "string") ${report}`]);
	}
	for (const [from, to] of reverse ? changes.reverse() : changes) source = reverse ? replace(source, to, from) : replace(source, from, to);
	return source;
}

// Keep goal ownership, budget pauses and continuation scheduling inside multiloop.
export function persistentGoals(source, reverse = false) {
	const changes = [
		['  pi.on("agent_start", async () => {\n    agentRunning = true;', `  // An aborted agent_end may contain only the synthetic failure message.
  // Retain observed usage so a budget stop still charges the completed requests.
  let observed = { input: 0, output: 0 };
  pi.on("turn_end", (event) => {
    const usage = collectAssistantUsage([event.message]);
    observed.input += usage.input;
    observed.output += usage.output;
  });
  pi.on("agent_start", async () => {
    observed = { input: 0, output: 0 };
    agentRunning = true;`],
		['    const checkpointFailed = accountTurn(ctx, collectAssistantUsage(event.messages ?? []), elapsedSeconds, turnToolCalls);', `    const usage = collectAssistantUsage(event.messages ?? []);
    const checkpointFailed = accountTurn(ctx, {
      input: Math.max(usage.input, observed.input),
      output: Math.max(usage.output, observed.output),
    }, elapsedSeconds, turnToolCalls);
    observed = { input: 0, output: 0 };`],
		['    queueExplicitFlow(pi, ctx, state, "goal-start", () => buildQuickGoalStartPrompt({ lane: state.lane, runTag: state.runTag, objective }));', `    queueExplicitFlow(pi, ctx, state, "goal-start", () => {
      const prompt = buildQuickGoalStartPrompt({ lane: state.lane, runTag: state.runTag, objective });
      if (pi.getActiveTools?.().includes("multiloop_log")) return prompt;
      // Only edit the instructions after the escaped objective, never the user's text.
      const end = prompt.lastIndexOf("</untrusted_objective>");
      return prompt.slice(0, end) + prompt.slice(end).replace(
        "Record progress with multiloop_log when a step is done, and keep working",
        "Report progress in your replies and keep working"
      );
    });`],
		["    kind?: \"goal\" | \"measured\";", "    kind?: \"goal\" | \"measured\";\n    persistence?: { durationMs?: number };"],
		["    ensureLaneDir(ctx.cwd, id);\n    saveState(ctx.cwd, id, state);\n\n    const entry: RegistryEntry", `    if (config.persistence) Object.assign(state, { persistence: { ...config.persistence, since: Date.now() } });
    ensureLaneDir(ctx.cwd, id);
    saveState(ctx.cwd, id, state);

    const entry: RegistryEntry`],
		["    tokenBudget: number | undefined\n  ): Promise<LoopState>", "    tokenBudget: number | undefined,\n    persistence?: { durationMs?: number }\n  ): Promise<LoopState>"],
		['      kind: "goal",\n      tokenBudget,', '      kind: "goal",\n      persistence,\n      tokenBudget,'],
		['      const command = parseGoalCommand(args);', `      const options: { args: string; persistence?: { durationMs?: number }; error?: string } = { args };
      if (/^--persistent(?:\\s|$)/.test(trimmed)) {
        pi.events.emit("jouzu:persistent-goal-options", options);
        if (!options.persistence || options.error) {
          ctx.ui.notify(options.error ?? "Use /goal --persistent [--time 2h] [--tokens 50k] <objective>.", "error");
          return;
        }
      }
      const command = parseGoalCommand(options.args);
      if (options.persistence && command.kind !== "setObjective" && command.kind !== "error") {
        ctx.ui.notify("Provide an objective after --persistent.", "error");
        return;
      }`],
		['          await startQuickGoal(ctx, objective, command.tokenBudget);', '          await startQuickGoal(ctx, objective, command.tokenBudget, options.persistence);'],
		['              "  /goal --tokens 50k <obj>', '              "  /goal --persistent [--time 2h] [--tokens 50k] <objective>   Check for further improvements before completion.",\n              "  /goal --tokens 50k <obj>'],
		['    state.status = "running";\n    state.finishedAt = undefined;\n    saveState(ctx.cwd, id, state);\n    if (getLoop(ctx.cwd, id)?.status !== "active")', `    state.status = "running";
    state.finishedAt = undefined;
    const persistence = (state as LoopState & { persistence?: { since: number } }).persistence;
    if (persistence) persistence.since = Date.now();
    saveState(ctx.cwd, id, state);
    if (getLoop(ctx.cwd, id)?.status !== "active")`],
		['  function updateStatus(ctx: ExtensionContext | ExtensionCommandContext, changedState?: LoopState) {', `  function updateStatus(ctx: ExtensionContext | ExtensionCommandContext, changedState?: LoopState) {
    const current = runningStates().find(s => isQuickGoal(s) && runOwners.get(stateKey(s)) === ctx.sessionManager.getSessionId());
    const policy = (current as (LoopState & { persistence?: { since: number; durationMs?: number } }) | undefined)?.persistence;
    pi.events.emit("jouzu:persistent-goal", {
      sessionId: ctx.sessionManager.getSessionId(), active: Boolean(policy),
      deadline: policy?.durationMs ? policy.since + policy.durationMs : undefined,
      remaining: () => current?.tokenBudget === undefined ? undefined : Math.max(0, current.tokenBudget - accountedTokens(readAccounting(current))),
      pause: async () => {
        if (!current || !policy || activeStates.get(stateKey(current)) !== current || current.status !== "running") return;
        await pauseLoop(ctx, goalId(current), { reason: "time limit reached", hint: "Use /goal resume to grant another interval." });
      },
    });`],
		['      `  mode ${state.mode}, ${state.iteration} recorded step${state.iteration === 1 ? "" : "s"}`,', '      `  mode ${state.mode}${"persistence" in state ? " (persistent)" : ""}, ${state.iteration} recorded step${state.iteration === 1 ? "" : "s"}`,'],
	];
	for (const [from, to] of reverse ? changes.reverse() : changes) source = reverse ? replace(source, to, from) : replace(source, from, to);
	return source;
}
function replace(source, from, to) {
	if (source.split(from).length !== 2) throw new Error("Multiloop flow source anchor differs.");
	return source.replace(from, to);
}
export function reconnectMultiloopOnTree(source) {
	const anchor = '  pi.on("session_start", async (_event, ctx) => {';
	if (source.split(anchor).length !== 2) throw new Error("Multiloop tree lifecycle source anchor differs.");
	const marker = `  pi.on("session_start", async (_event, ctx) => {
    detachFlow?.();
    detachFlow = connectMultiloopFlow(pi.events, ctx.sessionManager.getSessionId());
    statusStates.clear();
    updateStatus(ctx);
    announceResumableLoops(pi, ctx);
  });`;
	if (source.split(marker).length !== 2) throw new Error("Multiloop tree lifecycle marker differs.");
	return source.replace(
		marker,
		`${marker}
  pi.on("session_tree", async (_event, ctx) => {
    detachFlow?.();
    detachFlow = connectMultiloopFlow(pi.events, ctx.sessionManager.getSessionId());
    updateStatus(ctx);
  });`,
	);
}

/**
 * Driving decisions ask the gated lookup, so flow control stops routing continuations while it is off;
 * lifecycle, status, and wait reporting keep using the host they already hold.
 */
export function gateMultiloopFlowDriving(source) {
	source = replace(
		source,
		'import { multiloopFlow, connectMultiloopFlow } from "./jouzu-flow.js";',
		'import { multiloopFlow, multiloopFlowDriving, connectMultiloopFlow } from "./jouzu-flow.js";',
	);
	source = replace(
		source,
		"function queueExplicitFlow(pi: ExtensionAPI, ctx: ExtensionContext, state: LoopState, reason: string, build: () => string): void {\n  const flow = multiloopFlow(ctx.sessionManager.getSessionId());",
		"function queueExplicitFlow(pi: ExtensionAPI, ctx: ExtensionContext, state: LoopState, reason: string, build: () => string): void {\n  const flow = multiloopFlowDriving(ctx.sessionManager.getSessionId());",
	);
	for (const [name, parameters] of [
		["queueCompactionResume", "  compactionEntryId?: string"],
		["queueLoopAutoContinue", "  reason: string"],
	]) {
		source = replace(
			source,
			`function ${name}(\n  pi: ExtensionAPI,\n  ctx: ExtensionContext,\n${parameters}\n): void {\n  const flow = multiloopFlow(ctx.sessionManager.getSessionId());`,
			`function ${name}(\n  pi: ExtensionAPI,\n  ctx: ExtensionContext,\n${parameters}\n): void {\n  const flow = multiloopFlowDriving(ctx.sessionManager.getSessionId());`,
		);
	}
	return replace(
		source,
		"    if (!multiloopFlow(ctx.sessionManager.getSessionId()) && cascadingTasksWillDrive(ctx)) return;",
		"    if (!multiloopFlowDriving(ctx.sessionManager.getSessionId()) && cascadingTasksWillDrive(ctx)) return;",
	);
}

/**
 * Flow control holds a lane's continuation while its work waits and releases it when the gate clears.
 * A lane whose continuation was never submitted has no release to wait for, so it would idle until
 * some other agent turn ends. Subscribe to gate changes and drive the lanes again when one clears.
 */
export function driveMultiloopOnGateChange(source) {
	source = replace(
		source,
		"  let detachFlow: (() => void) | undefined;\n",
		`  let detachFlow: (() => void) | undefined;
  let detachGate: (() => void) | undefined;
  function watchFlowGates(pi: ExtensionAPI, ctx: ExtensionContext): (() => void) | undefined {
    const flow = multiloopFlow(ctx.sessionManager.getSessionId());
    return flow?.onGateChange?.(() => {
      setTimeout(() => {
        if (runningStates().length === 0) return;
        queueLoopAutoContinue(pi, ctx, "flow-gate-clear");
      }, 0);
    });
  }
`,
	);
	source = replace(
		source,
		'  pi.on("session_shutdown", async () => { detachFlow?.(); detachFlow = undefined; });',
		'  pi.on("session_shutdown", async () => { detachGate?.(); detachGate = undefined; detachFlow?.(); detachFlow = undefined; });',
	);
	source = replace(
		source,
		`    detachFlow?.();
    detachFlow = connectMultiloopFlow(pi.events, ctx.sessionManager.getSessionId());
    statusStates.clear();`,
		`    detachGate?.();
    detachFlow?.();
    detachFlow = connectMultiloopFlow(pi.events, ctx.sessionManager.getSessionId());
    detachGate = watchFlowGates(pi, ctx);
    statusStates.clear();`,
	);
	return replace(
		source,
		`    detachFlow?.();
    detachFlow = connectMultiloopFlow(pi.events, ctx.sessionManager.getSessionId());
    updateStatus(ctx);
  });`,
		`    detachGate?.();
    detachFlow?.();
    detachFlow = connectMultiloopFlow(pi.events, ctx.sessionManager.getSessionId());
    detachGate = watchFlowGates(pi, ctx);
    updateStatus(ctx);
  });`,
	);
}

export function driveMultiloopAfterOtherTurns(source) {
	source = replace(
		source,
		"        loopTurnActive = false;\n        loopTurnReason = undefined;",
		'        loopTurnActive = false;\n        loopTurnReason = "user-suppressed";',
	);
	source = replace(
		source,
		"    if (!endedLoopTurn) return;",
		'    if (!endedLoopTurn && (endedLoopReason === "user-suppressed" || !multiloopFlowDriving(ctx.sessionManager.getSessionId()))) return;',
	);
	return replace(
		source,
		"    if (continuationsQueued > 0 && toolCallsSinceContinuation === 0) {",
		"    if (endedLoopTurn && continuationsQueued > 0 && toolCallsSinceContinuation === 0) {",
	);
}

export function notifyMultiloopLabels(source) {
	for (const name of ["startLoop", "resumeLoop"]) {
		const start = source.indexOf(`  async function ${name}(`);
		const end = source.indexOf("\n  }", start);
		if (start < 0 || end < 0) throw new Error(`Multiloop label boundary differs: ${name}`);
		const body = source.slice(start, end);
		source =
			source.slice(0, start) +
			replace(
				body,
				"    updateStatus(ctx, state);",
				'    updateStatus(ctx, state);\n    pi.events.emit("jouzu:workflow-start", { session: ctx.sessionManager.getSessionId(), objective: state.goal, identity: stateKey(state) });',
			) +
			source.slice(end);
	}
	return source;
}

export function transformMultiloopAutonomy(source) {
	source = replace(
		source,
		'    "Continuation policy:",',
		'    "Continuation policy:",\n    "Autonomous task policy: do not set TaskUpdate waitForUser or paused during this loop. Reconcile resolved task waits by clearing the flag and completing the task with a result summary.",',
	);
	source = replace(
		source,
		"    `Acceptance mode: ${state.acceptanceMode}`,",
		'    `Acceptance mode: ${state.acceptanceMode}`,\n    "Autonomous task policy: do not create user-wait or paused task gates; resolve routine ambiguity and continue.",',
	);
	source = replace(
		source,
		'      ctx.ui.setStatus("multiloop", `multiloop: ${summaries.join(", ")}`);',
		'      const flow = multiloopFlow(ctx.sessionManager.getSessionId());\n      const blocked = Array.from(statusStates.values()).filter((state) => state.status === "running" && flow?.waiting({ lane: state.lane, runTag: state.runTag })).length;\n      ctx.ui.setStatus("multiloop", `multiloop: ${summaries.join(", ")}${blocked ? ` · ${blocked} blocked (see /flow)` : ""}`);',
	);
	return source;
}

export function preservePendingMultiloopContinuations(source) {
	const anchor = `function queueLoopAutoContinue(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  reason: string
): void {
  const flow = multiloopFlowDriving(ctx.sessionManager.getSessionId());
  if (flow) {
    for (const state of runningStates()) {
      const lane = { lane: state.lane, runTag: state.runTag };`;
	return replace(source, anchor, `${anchor}\n      if (flow.retained?.(lane)) continue;`);
}

export function transformMultiloopFlow(source) {
	source = replace(
		source,
		"import { Text }",
		'import { multiloopFlow, connectMultiloopFlow } from "./jouzu-flow.js";\nimport { Text }',
	);
	source = replace(
		source,
		'  pi.on("session_start", async (_event, ctx) => {\n    announceResumableLoops(pi, ctx);\n  });',
		'  let detachFlow: (() => void) | undefined;\n  pi.on("session_shutdown", async () => { detachFlow?.(); detachFlow = undefined; });\n  pi.on("session_start", async (_event, ctx) => {\n    detachFlow?.();\n    detachFlow = connectMultiloopFlow(pi.events, ctx.sessionManager.getSessionId());\n    updateStatus(ctx);\n    announceResumableLoops(pi, ctx);\n  });\n  pi.on("session_tree", async (_event, ctx) => {\n    detachFlow?.();\n    detachFlow = connectMultiloopFlow(pi.events, ctx.sessionManager.getSessionId());\n    updateStatus(ctx);\n  });',
	);
	for (const [name, parameters, reason, build, accounting] of [
		[
			"queueCompactionResume",
			"  compactionEntryId?: string",
			'"compaction-resume"',
			"buildCompactionResumePrompt([current], compactionEntryId)",
			'markLoopTurn("compaction-resume");',
		],
		[
			"queueLoopAutoContinue",
			"  reason: string",
			"`auto-continue:${reason}`",
			"buildAutoContinuePrompt([current], taskSnapshotFor(ctx))",
			"markLoopTurn(`auto-continue:${reason}`); continuationsQueued += 1; toolCallsSinceContinuation = 0;",
		],
	]) {
		const signature = `function ${name}(\n  pi: ExtensionAPI,\n  ctx: ExtensionContext,\n${parameters}\n): void {\n`;
		source = replace(
			source,
			signature,
			`${signature}  const flow = multiloopFlow(ctx.sessionManager.getSessionId());\n  if (flow) {\n    for (const state of runningStates()) {\n      const lane = { lane: state.lane, runTag: state.runTag };\n      flow.submit({\n        lane, reason: ${reason},\n        build() {\n          const current = activeStates.get(stateKey(lane));\n          if (!current || current.status !== "running") throw new Error("Multiloop continuation is no longer active.");\n          return ${build};\n        },\n        admitted() {
          const current = activeStates.get(stateKey(lane));
          if (!current || current.status !== "running") throw new Error("Multiloop continuation is no longer active.");
          ${accounting}
        },\n      });\n    }\n    return;\n  }\n`,
		);
	}
	source = replace(
		source,
		'    "Continuation policy:",',
		'    "Continuation policy:",\n    "Autonomous task policy: do not set TaskUpdate waitForUser or paused during this loop. Reconcile resolved task waits by clearing the flag and completing the task with a result summary.",',
	);
	source = replace(
		source,
		"    `Acceptance mode: ${state.acceptanceMode}`,",
		'    `Acceptance mode: ${state.acceptanceMode}`,\n    "Autonomous task policy: do not create user-wait or paused task gates; resolve routine ambiguity and continue.",',
	);
	source = replace(
		source,
		"      for (const state of runningStates()) {",
		"      const flow = multiloopFlow(ctx.sessionManager.getSessionId());\n      for (const state of runningStates().filter((state) => !flow?.waiting({ lane: state.lane, runTag: state.runTag }))) {",
	);
	source = replace(
		source,
		"  function updateStatus(ctx: ExtensionContext | ExtensionCommandContext) {",
		"  function updateStatus(ctx: ExtensionContext | ExtensionCommandContext) {\n    multiloopFlow(ctx.sessionManager.getSessionId())?.changed(runningStates().map((state) => ({ lane: state.lane, runTag: state.runTag })));",
	);
	source = replace(
		source,
		"    if (cascadingTasksWillDrive(ctx)) return;",
		"    if (!multiloopFlow(ctx.sessionManager.getSessionId()) && cascadingTasksWillDrive(ctx)) return;",
	);
	return preservePendingMultiloopContinuations(
		driveMultiloopAfterOtherTurns(
			notifyMultiloopLabels(
				driveMultiloopOnGateChange(
					gateMultiloopFlowDriving(transformMultiloopStatus(transformGoalResume(transformMultiloopLifecycle(source)))),
				),
			),
		),
	);
}

export function transformMultiloopLifecycle(source) {
	for (const [name, result] of [
		["startLoop", "LoopState"],
		["resumeLoop", "LoopState | null"],
		["pauseLoop", "string"],
		["stopLoop", "string"],
		["pauseAllActive", "string[]"],
		["stopAllActive", "string[]"],
		["startQuickGoal", "LoopState"],
		["completeGoal", "string"],
		["archiveLoopTarget", "string"],
	]) {
		const signature = new RegExp(
			`  function ${name}\\(([\\s\\S]*?)\\): ${result.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{`,
		);
		if (!signature.test(source)) throw new Error(`Multiloop lifecycle signature differs: ${name}`);
		source = source.replace(signature, `  async function ${name}($1): Promise<${result}> {`);
		source = source.replace(new RegExp(`(?<!function )\\b${name}\\(`, "g"), `await ${name}(`);
	}
	source = replace(
		source,
		"    ensureLaneDir(ctx.cwd, id);\n",
		'    await multiloopFlow(ctx.sessionManager.getSessionId())?.transition?.(id, "active");\n    ensureLaneDir(ctx.cwd, id);\n',
	);
	source = replace(
		source,
		'    if (!state) return null;\n    state.status = "running";',
		'    if (!state) return null;\n    await multiloopFlow(ctx.sessionManager.getSessionId())?.transition?.(id, "active");\n    state.status = "running";',
	);
	for (const status of ["paused", "stopped"])
		source = replace(
			source,
			`    state.status = "${status}";\n    state.finishedAt = new Date().toISOString();\n    saveState(ctx.cwd, id, state);`,
			`    await multiloopFlow(ctx.sessionManager.getSessionId())?.transition?.(id, "${status}");\n    state.status = "${status}";\n    state.finishedAt = new Date().toISOString();\n    saveState(ctx.cwd, id, state);`,
		);
	source = replace(
		source,
		'    state.status = "completed";\n    state.finishedAt = new Date().toISOString();\n    saveState(ctx.cwd, id, state);',
		'    await multiloopFlow(ctx.sessionManager.getSessionId())?.transition?.(id, "completed");\n    state.status = "completed";\n    state.finishedAt = new Date().toISOString();\n    saveState(ctx.cwd, id, state);',
	);
	source = replace(
		source,
		'        lines.push("Loop has been stopped due to escalation exhaustion.");',
		'        await multiloopFlow(ctx.sessionManager.getSessionId())?.transition?.(id, "stopped");\n        lines.push("Loop has been stopped due to escalation exhaustion.");',
	);
	for (const anchor of [
		"    const summary = loopSummary(ctx.cwd, loop);\n    archiveLaneDirs(ctx.cwd, id);",
		"        try {\n          archiveLaneDirs(ctx.cwd, id);",
		"        activeStates.delete(stateKey(id));\n        deleteLaneDirs(ctx.cwd, id);",
	]) {
		const indent = anchor.match(/^ */)[0];
		source = replace(
			source,
			anchor,
			`${indent}await multiloopFlow(ctx.sessionManager.getSessionId())?.transition?.(id, "stopped");\n${anchor}`,
		);
	}
	source = replace(
		source,
		"          const id = goalId(goal);\n          activeStates.delete(stateKey(id));",
		'          const id = goalId(goal);\n          await multiloopFlow(ctx.sessionManager.getSessionId())?.transition?.(id, "paused");\n          activeStates.delete(stateKey(id));',
	);
	source = replace(
		source,
		"  /** The attached quick goal, if one is running or paused in this session. */",
		"  let pausedQuickGoal: LoopState | null = null;\n  /** The attached quick goal, if one is running or paused in this session. */",
	);
	source = replace(
		source,
		'    state.status = "paused";\n    state.finishedAt = new Date().toISOString();\n    saveState(ctx.cwd, id, state);',
		'    state.status = "paused";\n    state.finishedAt = new Date().toISOString();\n    if (isQuickGoal(state)) pausedQuickGoal = state;\n    saveState(ctx.cwd, id, state);',
	);
	source = replace(
		source,
		"    return null;\n  }\n\n  function goalId",
		'    return pausedQuickGoal?.status === "paused" ? pausedQuickGoal : null;\n  }\n\n  function goalId',
	);
	source = replace(
		source,
		"          await startQuickGoal(ctx, objective, command.tokenBudget);",
		"          await startQuickGoal(ctx, objective, command.tokenBudget);\n          pausedQuickGoal = null;",
	);
	source = replace(
		source,
		"          activeStates.delete(stateKey(id));\n          updateStatus(ctx);",
		"          activeStates.delete(stateKey(id));\n          pausedQuickGoal = null;\n          updateStatus(ctx);",
	);
	const helper = `function queueExplicitFlow(pi: ExtensionAPI, ctx: ExtensionContext, state: LoopState, reason: string, build: () => string): void {\n  const flow = multiloopFlow(ctx.sessionManager.getSessionId());\n  if (!flow) { pi.sendUserMessage(build(), { deliverAs: "followUp" }); return; }\n  const lane = { lane: state.lane, runTag: state.runTag };\n  const active = () => { if (activeStates.get(stateKey(lane))?.status !== "running") throw new Error("Multiloop lane is no longer active."); };\n  flow.submit({ lane, reason, build() { active(); return build(); }, admitted() { active(); markLoopTurn(reason); } });\n}\n\n`;
	source = replace(source, "function queueCompactionResume(\n", `${helper}function queueCompactionResume(\n`);
	source = replace(
		source,
		'    pi.sendUserMessage(\n      buildQuickGoalStartPrompt({ lane: state.lane, runTag: state.runTag, objective }),\n      { deliverAs: "followUp" }\n    );',
		'    queueExplicitFlow(pi, ctx, state, "goal-start", () => buildQuickGoalStartPrompt({ lane: state.lane, runTag: state.runTag, objective }));',
	);
	source = replace(
		source,
		'          pi.sendUserMessage(buildAutoContinuePrompt([resumed], taskSnapshotFor(ctx)), { deliverAs: "followUp" });',
		'          queueExplicitFlow(pi, ctx, resumed, "goal-resume", () => buildAutoContinuePrompt([resumed], taskSnapshotFor(ctx)));',
	);
	source = replace(
		source,
		'        pi.sendUserMessage(buildExplicitResumePrompt([state]), { deliverAs: "followUp" });',
		'        queueExplicitFlow(pi, ctx, state, "explicit-resume", () => buildExplicitResumePrompt([state]));',
	);
	source = source.replace(
		/^( +)(await multiloopFlow\(ctx.sessionManager.getSessionId\(\)\)\?\.transition\?\.\(id, "(?:active|stopped)"\);)$/gm,
		"$1$2\n$1if (pausedQuickGoal && stateKey(pausedQuickGoal) === stateKey(id)) pausedQuickGoal = null;",
	);
	source = replace(
		source,
		'        pi.sendUserMessage(buildAutoContinuePrompt([resumed], taskSnapshotFor(ctx)), { deliverAs: "followUp" });',
		'        queueExplicitFlow(pi, ctx, resumed, "goal-resume", () => buildAutoContinuePrompt([resumed], taskSnapshotFor(ctx)));',
	);
	return source;
}

function transformGoalResume(source) {
	source = replace(
		source,
		"const implicit = (attached && eligible.find((loop) => stateKey(loop) === stateKey(attached)))",
		'const implicit = (operation !== "resume" && attached && eligible.find((loop) => stateKey(loop) === stateKey(attached)))',
	);
	source = replace(
		source,
		'        if (resolution.status !== "resolved") {\n          ctx.ui.notify([',
		`        if (resolution.status !== "resolved") {
          if (operation === "resume") {
            ctx.ui.notify("Finding the goal to resume…", "info");
            pi.sendUserMessage([
              "Resume the user's saved goal. Resolve the target from the conversation and the saved goals below.",
              "Only resume a goal from this list. If the intended goal is still unclear, ask the user which goal to resume. Do not create a new goal.",
              ...eligible.map((loop) => formatGoalStatus(activeStates.get(stateKey(loop)) ?? loadState(ctx.cwd, loop)!)),
              buildTargetDisambiguationPrompt("resume", target, resolution, eligible),
            ].join("\\n"), { deliverAs: "followUp" });
            return;
          }
          ctx.ui.notify([`,
	);
	source = source.replaceAll(
		"() => buildAutoContinuePrompt([resumed], taskSnapshotFor(ctx))",
		'() => "Resume the selected goal.\\n\\n" + buildAutoContinuePrompt([resumed], taskSnapshotFor(ctx))',
	);
	source = replace(
		source,
		'      markLoopTurn("tool-resume");',
		`      if (isQuickGoal(state)) {
        queueExplicitFlow(pi, ctx, state, "goal-resume", () => "Resume the selected goal.\\n\\n" + buildAutoContinuePrompt([state], taskSnapshotFor(ctx)));
        return textResult("Resumed goal " + formatLaneId(resolution.id) + ".\\n\\n" + buildAutoContinuePrompt([state], taskSnapshotFor(ctx)));
      }
      markLoopTurn("tool-resume");`,
	);
	source = replace(
		source,
		'"Without a target, use the attached goal or the only matching goal.",',
		'"Resume selects the only goal or asks the agent to find it. Pause and stop use the attached goal or the only matching goal.",',
	);
	return source;
}

function transformMultiloopStatus(source) {
	source = replace(
		source,
		"  let pausedQuickGoal: LoopState | null = null;",
		"  const statusStates = new Map<string, LoopState>();\n  let pausedQuickGoal: LoopState | null = null;",
	);
	source = replace(
		source,
		"    updateStatus(ctx);\n    announceResumableLoops(pi, ctx);",
		"    statusStates.clear();\n    updateStatus(ctx);\n    announceResumableLoops(pi, ctx);",
	);
	for (const name of ["startLoop", "resumeLoop", "pauseLoop", "stopLoop", "completeGoal"]) {
		const start = source.indexOf(`  async function ${name}(`);
		const end = source.indexOf("\n  }", start);
		if (start < 0 || end < 0) throw new Error(`Multiloop status function differs: ${name}`);
		const body = source.slice(start, end);
		source =
			source.slice(0, start) +
			replace(body, "    updateStatus(ctx);", "    updateStatus(ctx, state);") +
			source.slice(end);
	}
	source = replace(
		source,
		"  function updateStatus(ctx: ExtensionContext | ExtensionCommandContext) {",
		"  function updateStatus(ctx: ExtensionContext | ExtensionCommandContext, changedState?: LoopState) {\n    if (changedState) statusStates.set(stateKey(changedState), changedState);\n    for (const state of activeStates.values()) statusStates.set(stateKey(state), state);",
	);
	source = replace(
		source,
		`    if (activeStates.size > 0) {
      const summaries = Array.from(activeStates.values()).map(
        (s) => s.status === "paused" ? \`\${s.lane} paused\` : \`\${s.lane}#\${s.iteration}\`
      );`,
		`    if (statusStates.size > 0) {
      const summaries = ["running", "paused", "stopped", "completed"].flatMap((status) => {
        const count = Array.from(statusStates.values()).filter((state) => state.status === status).length;
        return count ? [\`\${count} \${status}\`] : [];
      });`,
	);
	source = replace(
		source,
		'      ctx.ui.setStatus("multiloop", `multiloop: ${summaries.join(", ")}`);',
		'      const flow = multiloopFlow(ctx.sessionManager.getSessionId());\n      const blocked = Array.from(statusStates.values()).filter((state) => state.status === "running" && flow?.waiting({ lane: state.lane, runTag: state.runTag })).length;\n      ctx.ui.setStatus("multiloop", `multiloop: ${summaries.join(", ")}${blocked ? ` · ${blocked} blocked (see /flow)` : ""}`);',
	);
	for (const anchor of [
		"    archiveLaneDirs(ctx.cwd, id);",
		"          archiveLaneDirs(ctx.cwd, id);",
		"        deleteLaneDirs(ctx.cwd, id);",
		"          pausedQuickGoal = null;\n          updateStatus(ctx);",
	]) {
		const indent = anchor.match(/^ */)[0];
		source = replace(source, `\n${anchor}`, `\n${indent}statusStates.delete(stateKey(id));\n${anchor}`);
	}
	return source;
}
