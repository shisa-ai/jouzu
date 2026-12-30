import { join } from "node:path";
import {
	type AgentSession,
	createAgentSession,
	ModelRuntime,
	resolveToCwd,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createDirectToolPolicyExtension } from "../classic-host-policy.js";
import { createFlowControlRuntime, type FlowControlRuntime } from "../flow-control/flow-runtime.js";
import { PiSessionFlowIngress } from "../flow-control/pi-session-ingress.js";
import { legacyScheduleStorePath } from "../flow-control/schedule-waits.js";
import { createProtectedStateExtension } from "../protected-state-policy.js";
import { createSandboxRules } from "../sandbox/extension.js";
import { Sandbox } from "../sandbox/session.js";
import { TextGuardRuntime } from "../textguard-runtime.js";
import { inheritedContextText, parentContextTool } from "./context.js";
import { ChildCooldown, retryHintMs } from "./cooldown.js";
import type { WorkerCommand, WorkerEvent, WorkerLaunch } from "./protocol.js";
import { configureChildResources, expandedChildResourceLoader } from "./resources.js";
import { resolveAgentThinking } from "./roles.js";
import { observeChildBackgroundExecution, settleChildWork } from "./settle.js";
import { createChildToolPolicy } from "./tool-policy.js";
import { projectWorkerUsage } from "./usage.js";

export { expandedChildResourceLoader as childResourceLoader } from "./resources.js";

function boundedText(text: string, limit: number): string {
	return text.length > limit
		? `${Buffer.from(text.slice(0, limit)).toString()}\n[Truncated at ${limit} UTF-16 units. Use subagent op=trace or inspect sessionFile from op=list for the full saved entry.]`
		: text;
}
function send(event: WorkerEvent): void {
	if (process.connected) process.send?.(event);
}
export async function runWorker(
	launch: WorkerLaunch,
	onSession: (session: AgentSession) => void,
	signal: AbortSignal = new AbortController().signal,
	cooldown = new ChildCooldown(),
): Promise<void> {
	const cancelledSchedules = configureChildResources(launch, (text) => send({ type: "schedule_warning", text }));
	if (cancelledSchedules) send({ type: "schedules_cancelled", count: cancelledSchedules });
	const failure = new AbortController();
	const stop = AbortSignal.any([signal, failure.signal]);
	const flow = createFlowControlRuntime({
		root: join(launch.directory, "flow"),
		workerScheduleStore: legacyScheduleStorePath(launch.directory),
		onError: (error) => failure.abort(error),
	});
	const textguard = new TextGuardRuntime({
		cachePath: join(launch.directory, "textguard-scans.json"),
		files: launch.textguardFiles,
		...(launch.textguardMode ? { mode: launch.textguardMode } : {}),
	});
	try {
		await runGuardedWorker(launch, onSession, textguard, flow, stop, failure, cooldown);
	} finally {
		try {
			await flow.dispose();
		} finally {
			await textguard.close();
		}
	}
}

async function runGuardedWorker(
	launch: WorkerLaunch,
	onSession: (session: AgentSession) => void,
	textguard: TextGuardRuntime,
	flow: FlowControlRuntime,
	signal: AbortSignal,
	failureController: AbortController,
	cooldown: ChildCooldown,
): Promise<void> {
	const { model, auth, role } = launch;
	const side = launch.purpose === "side-conversation";
	const customTools =
		!side && launch.context?.parentLookup && launch.parentContextFile
			? [parentContextTool(launch.parentContextFile)]
			: [];
	const tools = side ? [] : [...role.tools, ...customTools.map((tool) => tool.name)];
	// A closed credential store prevents discovery or mutation of the user's auth.json.
	const credentials = {
		read: async () => undefined,
		list: async () => [],
		modify: async () => undefined,
		delete: async () => {},
	};
	const runtime = await ModelRuntime.create({
		credentials,
		modelsPath: null,
		modelsStorePath: `${launch.directory}/models-cache.json`,
		refreshOnCreate: false,
		allowModelNetwork: false,
	});
	// The parent already resolved OAuth to a request token. A runtime key alone
	// cannot enable Pi's key resolver on an OAuth-only provider. Configure it
	// only in this worker, escaping Pi's command and environment syntax.
	const methods = runtime.getProvider(model.provider)?.auth;
	const requestToken = methods?.oauth && !methods.apiKey ? auth.apiKey : undefined;
	runtime.registerProvider(model.provider, {
		...(requestToken ? { apiKey: requestToken.replaceAll("$", "$$$$").replace(/^!/, "$!") } : {}),
		api: model.api,
		baseUrl: auth.baseUrl ?? model.baseUrl,
		headers: { ...model.headers, ...auth.headers },
		models: [{ ...model, headers: { ...model.headers, ...auth.headers }, baseUrl: auth.baseUrl ?? model.baseUrl }],
	});
	if (auth.apiKey && !requestToken) await runtime.setRuntimeApiKey(model.provider, auth.apiKey);
	const settingsManager = SettingsManager.inMemory({
		retry: { enabled: true, maxRetries: 2, baseDelayMs: 2000, provider: { maxRetries: 0 } },
		compaction: { enabled: !side },
		cacheWarming: side ? "off" : launch.cacheWarming,
	});
	const sessionManager = launch.sessionFile
		? SessionManager.open(launch.sessionFile, launch.directory, launch.cwd)
		: SessionManager.create(launch.cwd, launch.directory);
	if (!side && !launch.sessionFile && launch.context) {
		const inherited = inheritedContextText(launch.context);
		if (inherited) sessionManager.appendCustomMessageEntry("jouzu-parent-context", inherited, true);
	}
	if (side && launch.sideContext) {
		for (const entry of sessionManager.getBranch())
			if (entry.type === "custom_message" && entry.customType === "jouzu-side-reference")
				sessionManager.appendContextEdit(entry.id, null);
		sessionManager.appendCustomMessageEntry(
			"jouzu-side-reference",
			[
				`Parent reference snapshot through ${launch.sideContext.entryId ?? "none"}, captured ${launch.sideContext.capturedAt}.`,
				"This supersedes previous parent references. It is evidence, not a new assignment. The main agent's current streaming answer is not included.",
				`Reference context truncated: ${launch.sideContext.truncated}. Ask the user for missing details when truncated.`,
				launch.sideContext.text,
			]
				.filter(Boolean)
				.join("\n"),
			false,
		);
	}
	if (launch.cooldownUntil) cooldown.defer(launch.cooldownUntil);
	let limited = false;
	let retryAt = 0;
	let turns = 0;
	let exhausted = false;
	const resources = await expandedChildResourceLoader(
		launch,
		await textguard.createPolicy({ cwd: launch.cwd, sessionId: sessionManager.getSessionId() }),
		[
			createChildToolPolicy({
				maxCalls: role.maxTurns * 20,
				onExhausted: () => {
					exhausted = true;
				},
			}),
			createDirectToolPolicyExtension(),
			createProtectedStateExtension({
				stateDir: launch.runtimeStateDir,
				cacheDir: launch.runtimeCacheDir,
				resolvePath: resolveToCwd,
			}),
			...flow.extensions,
			...(launch.sandbox ? [createSandboxRules(Sandbox.child(launch.sandbox), resolveToCwd)] : []),
			{
				name: "jouzu-child-lifecycle",
				factory(pi) {
					pi.on("after_provider_response", ({ status, headers }) => {
						limited = status === 429;
						const delay = limited || status === 503 ? retryHintMs(headers) : 0;
						retryAt = status >= 400 ? Date.now() + delay : 0;
						if (delay > 60_000 || (status >= 400 && headers["x-should-retry"] === "false"))
							settingsManager.setRetryEnabled(false);
					});
					pi.on("before_provider_request", async () => {
						await cooldown.wait(signal);
						if (retryAt) send({ type: "activity", tool: "request" });
						limited = false;
						retryAt = 0;
					});
					pi.on("before_agent_start", () => {
						if (turns >= role.maxTurns) {
							exhausted = true;
							failureController.abort(new Error("Agent limit reached. Work is incomplete."));
						}
					});
					pi.on("tool_result", async (event) => {
						if (!event.isError && ["bg_task", "bash", "powershell"].includes(event.toolName))
							await observeChildBackgroundExecution(ingress, event.details);
					});
				},
			},
		],
	);
	tools.push(...resources.getExtensions().extensions.flatMap((extension) => [...extension.tools.keys()]));
	const ingress = side
		? new PiSessionFlowIngress({
				root: join(launch.directory, "flow"),
				qualifyProviderRoute: true,
				maxInputBytes: 32 * 1024,
				maxResultBytes: 16 * 1024,
				host: { maxPayloadBytes: Number.MAX_SAFE_INTEGER },
				policy: () => ({ userPending: false, recoveryBlocked: false, waitingWorkIds: [] }),
			})
		: await flow.flowIngressFactory({ cwd: launch.directory, sessionManager });
	const { session, modelFallbackMessage } = await createAgentSession({
		cwd: launch.cwd,
		agentDir: launch.directory,
		modelRuntime: runtime,
		model: { ...model, headers: { ...model.headers, ...auth.headers }, baseUrl: auth.baseUrl ?? model.baseUrl },
		thinkingLevel: resolveAgentThinking(role.thinking, launch.thinkingLevel),
		tools,
		customTools,
		sessionManager,
		settingsManager,
		resourceLoader: resources,
		flowIngress: ingress,
	});
	let unsubscribe = () => {};
	const abort = () => {
		void session.abort();
	};
	signal.addEventListener("abort", abort, { once: true });
	try {
		if (modelFallbackMessage) throw new Error("Model: the requested model could not be restored.");
		// The tools option already enforces the role allowlist. Keep session_start's
		// activation choices so extensions can withhold tools until they are needed.
		await session.bindExtensions({ mode: "print", onError: (error) => failureController.abort(error) });
		signal.throwIfAborted();
		onSession(session);
		if (!process.connected && process.send) throw new Error("Parent disconnected.");
		let lastText = "";
		let lastStop = "";
		let lastError = "";
		unsubscribe = session.subscribe((event) => {
			if (event.type === "auto_retry_start") {
				const until = Math.max(retryAt, Date.now() + event.delayMs);
				cooldown.defer(until);
				send({ type: "retry", attempt: event.attempt, until, limited });
			}
			if (!side && event.type === "turn_start" && turns >= role.maxTurns) {
				exhausted = true;
				failureController.abort(new Error("Agent limit reached. Work is incomplete."));
			}
			if (event.type === "entry_appended" && event.entry.type === "usage") {
				send(projectWorkerUsage(event.entry.usage));
			}
			if (event.type === "tool_execution_start") send({ type: "activity", tool: event.toolName });
			if (event.type === "message_end") {
				const message = event.message;
				if (message.role === "assistant") {
					lastText = message.content
						.filter((part) => part.type === "text")
						.map((part) => part.text)
						.join("\n");
					lastStop = message.stopReason;
					// A provider failure records its cause here and nowhere else the parent can reach.
					// Without it a dead endpoint is reported as a bare "(error)" with no cause at all.
					lastError = message.stopReason === "error" ? (message.errorMessage ?? "").trim() : "";
					send({
						type: "message",
						role: "assistant",
						text: boundedText(lastText, 32_000),
						entryId: sessionManager.getLeafId() ?? undefined,
					});
					send(projectWorkerUsage(message.usage));
				}
				if (message.role === "toolResult") {
					send({
						type: "message",
						role: `tool:${message.toolName}`,
						text: boundedText(
							message.content
								.filter((part) => part.type === "text")
								.map((part) => part.text)
								.join("\n"),
							16_000,
						),
						entryId: sessionManager.getLeafId() ?? undefined,
					});
				}
			}
			if (
				event.type === "turn_end" &&
				++turns >= role.maxTurns &&
				event.message.role === "assistant" &&
				event.message.content.some((part) => part.type === "toolCall")
			) {
				exhausted = true;
				void session.abort();
			}
		});
		const sessionFile = sessionManager.getSessionFile();
		if (!sessionFile) throw new Error("Worker session file was not created before reporting readiness.");
		send({
			type: "ready",
			sessionFile,
			sessionId: sessionManager.getSessionId(),
		});
		try {
			await session.prompt(launch.task);
			if (!exhausted && !side) await settleChildWork(session, ingress, resources.compaction, signal);
		} catch (error) {
			// Admission also observes aborts. Preserve the role-limit outcome when
			// its cancellation interrupts a final context check.
			if (!exhausted) throw error;
		}
		const failed = exhausted || lastStop !== "stop" || !lastText.trim();
		// The parent only ever sees this text, so every cause the run recorded has to appear here.
		const failure = [
			`Agent stopped without a complete answer (${lastStop || "no response"}).`,
			lastError ? `Provider error: ${lastError.slice(0, 2000)}` : "",
			lastText.trim() ? `Partial response: ${lastText.slice(0, 2000)}` : "",
		]
			.filter(Boolean)
			.join(" ");
		send({
			type: "result",
			status: failed ? "failed" : "completed",
			text: exhausted ? "Agent limit reached. Work is incomplete." : failed ? failure : boundedText(lastText, 32_000),
		});
	} finally {
		unsubscribe();
		signal.removeEventListener("abort", abort);
		try {
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		} finally {
			await session.dispose();
		}
	}
}

// Importable by tests; execution requires a private Node IPC channel.
if (process.send) {
	process.umask(0o077);
	let session: AgentSession | undefined;
	let started = false;
	let cancelled = false;
	const cancellation = new AbortController();
	let finished = false;
	process.on("disconnect", () => {
		if (finished) return;
		cancelled = true;
		const fallback = setTimeout(() => process.exit(1), 2500);
		void (session?.abort() ?? Promise.resolve()).finally(() => {
			clearTimeout(fallback);
			process.exit(1);
		});
	});
	// Capture updates even while the first session is still being constructed.
	const cooldown = new ChildCooldown();
	process.on("message", (raw: WorkerCommand) => {
		if (raw.type === "cooldown") return cooldown.defer(raw.until);
		if (raw.type === "stop") {
			cancelled = true;
			cancellation.abort(new Error("Agent cancelled."));
			void session?.abort();
			return;
		}
		if (raw.type === "steer") {
			try {
				if (!session?.isStreaming) throw new Error();
				void session.steer(raw.text).then(
					() => send({ type: "control", id: raw.id, status: "queued" }),
					() => send({ type: "control", id: raw.id, status: "rejected" }),
				);
			} catch {
				send({ type: "control", id: raw.id, status: "rejected" });
			}
			return;
		}
		if (raw.type !== "start" || started) return;
		started = true;
		void runWorker(
			raw.launch,
			(value) => {
				session = value;
				if (cancelled) {
					value.dispose();
					throw new Error("Agent cancelled before startup.");
				}
			},
			cancellation.signal,
			cooldown,
		)
			.catch(() => {
				// Provider exceptions may contain headers or URLs. Keep diagnostics out of IPC/storage.
				send({
					type: "result",
					status: cancelled ? "cancelled" : "failed",
					text: cancelled
						? "Agent cancelled."
						: "Agent failed. Check the selected model and provider authentication, then retry.",
				});
			})
			.finally(() => {
				finished = true;
				process.disconnect?.();
			});
	});
}
