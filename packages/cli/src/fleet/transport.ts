import { getSupportedThinkingLevels, type OpenAICompletionsCompat } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { catalogText, defaultCatalog } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import {
	catalogGatewayBase,
	catalogRuntimeIdentity,
	catalogRuntimeProvider,
	preferCatalogModels,
} from "../model-catalog-projection.js";
import { loadActiveModelCatalogs } from "../model-catalog-sync.js";
import type { JouzuPaths } from "../paths.js";
import { type AgentRun, isActiveRun, type SubagentManager, type WorkerFactory } from "../subagents/manager.js";
import {
	type AgentConfig,
	type AgentModel,
	type AgentRole,
	type AgentThinkingLevel,
	digest,
	isSameModelSelector,
	parseAgentConfig,
	resolveAgentModel,
	resolveAgentThinking,
} from "../subagents/roles.js";
import type { Answer, Driver, Request, Roles } from "./dispatch.js";
import { type Endpoint, infer } from "./inference.js";
import { compile, parseRecipe, type Recipe } from "./recipe.js";

interface Resolved {
	role: AgentRole;
	model: AgentModel;
	thinkingLevel: AgentThinkingLevel;
	endpoint: Endpoint;
}

const amount = z.number().nonnegative().nullable();
const receipt = z.object({
	text: z.string(),
	served: z.string().optional(),
	error: z.string().min(1).optional(),
	charge: z.object({
		stage: z.string(),
		input: amount,
		cached: amount,
		output: amount,
		cost: amount,
		queueMs: z.number().nonnegative(),
		durationMs: z.number().nonnegative(),
	}),
});

function readAnswer(run: AgentRun): Answer {
	const raw = run.fleetReceipt?.text ?? run.result;
	const failure = `Fleet child ${run.status} without a verified answer.`;
	if (!raw || !run.completion) throw Error(failure);
	let answer: Answer;
	try {
		answer = receipt.parse(JSON.parse(raw));
	} catch {
		throw Error(failure);
	}
	if (run.status !== "completed" || run.fleetReceipt || !answer.text) answer.error ??= failure;
	return answer;
}

function wait(manager: SubagentManager, id: string, signal?: AbortSignal): Promise<Answer> {
	return new Promise((resolve, reject) => {
		const cancel = () => void manager.stop(id, "Fleet child cancelled.").catch(fail);
		function cleanup() {
			unsubscribe();
			signal?.removeEventListener("abort", cancel);
		}
		function fail(error: unknown) {
			cleanup();
			reject(error);
		}
		function check() {
			try {
				const run = manager.get(id);
				if (run.purpose !== "fleet") throw Error("Not a Fleet child.");
				if (isActiveRun(run)) return;
				cleanup();
				resolve(readAnswer(run));
			} catch (error) {
				fail(error);
			}
		}
		const unsubscribe = manager.subscribe(check);
		signal?.addEventListener("abort", cancel, { once: true });
		if (signal?.aborted) cancel();
		check();
	});
}

function worker(req: Request, endpoint: Endpoint): WorkerFactory {
	const queued = Date.now();
	return (launch, emit, exit) => {
		const controller = new AbortController();
		const signal = AbortSignal.any([req.signal, controller.signal]);
		const pending = async () => {
			if (signal.aborted) return;
			const answer = await infer({ ...req, prompt: launch.task, signal }, endpoint, Date.now() - queued);
			if (signal.aborted) return;
			const { input, cached, output, cost } = answer.charge;
			emit({
				type: "usage",
				input: Math.max(0, (input ?? 0) - (cached ?? 0)),
				cacheRead: cached ?? 0,
				cacheWrite: 0,
				output: output ?? 0,
				cost: cost === null ? null : { total: cost, source: "provider" },
			});
			// A provider can echo request credentials even in a successful response.
			const secrets = [
				endpoint.apiKey,
				...Object.entries(endpoint.headers ?? {}).flatMap(([name, value]) =>
					/auth|key|token|secret|cookie/i.test(name) ? [value, value.replace(/^Bearer\s+/i, "")] : [],
				),
			];
			if (secrets.some((secret) => secret && (answer.text.includes(secret) || answer.served?.includes(secret)))) {
				answer.text = "";
				delete answer.served;
				answer.error = "Fleet response contained credentials.";
			}
			// Leave room for the role and JSON escaping within the manager's record limit.
			if (Buffer.byteLength(JSON.stringify(JSON.stringify(answer))) > 700000) {
				answer.text = "";
				delete answer.served;
				answer.error = "Fleet response exceeds the storage limit.";
			}
			emit({ type: "result", status: answer.error ? "failed" : "completed", text: JSON.stringify(answer) });
		};
		const done = pending().then(
			() => exit(!signal.aborted),
			() => exit(false),
		);
		return {
			send() {},
			async stop() {
				controller.abort();
				await done;
			},
		};
	};
}

function catalogRevision(paths: JouzuPaths, model: AgentModel, endpoint: Endpoint) {
	const identity = catalogRuntimeIdentity(model.provider);
	if (!identity) return;
	const matches = loadActiveModelCatalogs(paths).flatMap((c) => {
		if (
			catalogRuntimeProvider(c.document.catalogId, identity.provider, c.source.url) !== model.provider ||
			catalogGatewayBase(c) !== endpoint.baseUrl.replace(/\/$/, "")
		)
			return [];
		return c.document.modelOfferings
			.filter((m) => m.providerId === identity.provider && m.modelId === model.id)
			.map((m) => ({ offering: m, revision: c.document.revision }));
	});
	if (
		matches.length !== 1 ||
		matches[0].offering.availability?.status !== "available" ||
		!matches[0].offering.supportedThinkingLevels?.some((level) => level === endpoint.effort)
	)
		throw Error("Unavailable catalog model or effort.");
	return matches[0].revision;
}

export async function resolveFleetTransport(options: {
	catalog?: CatalogBundle;
	recipe: Recipe;
	config: AgentConfig;
	context: ExtensionContext;
	pi: ExtensionAPI;
	manager: SubagentManager;
	paths: JouzuPaths;
}): Promise<{ roles: Roles; driver: Driver }> {
	const { context, pi, manager, paths } = options;
	const msg = (key: string) => catalogText(options.catalog ?? defaultCatalog(), `jouzu.cli.workflow.fleet.${key}`);
	const recipe = parseRecipe(options.recipe);
	const config = parseAgentConfig(options.config);
	const registry = context.modelRegistry;
	const available = registry.getAvailable();
	const inventory = registry.getAll();
	const models = preferCatalogModels(available, inventory);
	const roles: Roles = {};
	const resolved = new Map<string, Resolved>();
	const errors: string[] = [];
	const current = context.model;
	const thinking = pi.getThinkingLevel();
	for (const [id, access] of compile(recipe).roles) {
		const role = config.roles.find((r) => r.id === id);
		if (!role || role.placement === "main") {
			errors.push(`${id}: ${msg("childRole")}`);
			continue;
		}
		if (
			access === "read"
				? !role.judging
				: role.judging || !role.tools.some((tool) => tool === "write" || tool === "edit")
		) {
			errors.push(`${id}: ${msg(access === "read" ? "judge" : "writer")}`);
			continue;
		}
		let problem = msg("model");
		try {
			const same = isSameModelSelector(role.model);
			if (same && !current) throw Error();
			const selector = same ? `${current?.provider}/${current?.id}` : role.model;
			const intended = resolveAgentModel(selector, inventory);
			const model = resolveAgentModel(selector, models);
			if (model.provider !== intended.provider || model.id !== intended.id) throw Error();
			if (same && (current?.provider !== model.provider || current.id !== model.id)) throw Error();
			const compat = model.compat as OpenAICompletionsCompat | undefined;
			if (
				model.api !== "openai-completions" ||
				registry.getRegisteredProviderConfig(model.provider)?.streamSimple ||
				compat?.maxTokensField === "max_completion_tokens"
			)
				throw Error();
			if (
				!Number.isSafeInteger(model.contextWindow) ||
				model.contextWindow <= 0 ||
				!Number.isSafeInteger(model.maxTokens) ||
				model.maxTokens < recipe.limits.output
			)
				throw Error();
			problem = msg("effort");
			const thinkingLevel = resolveAgentThinking(role.thinking, thinking);
			const mapped = model.thinkingLevelMap?.[thinkingLevel];
			if (
				!getSupportedThinkingLevels(model).includes(thinkingLevel) ||
				mapped === null ||
				(thinkingLevel !== "off" &&
					(compat?.supportsReasoningEffort === false ||
						(compat?.thinkingFormat && compat.thinkingFormat !== "openai") ||
						mapped !== thinkingLevel))
			)
				throw Error();
			problem = msg("auth");
			const auth = await registry.getApiKeyAndHeaders(model);
			if (!auth.ok || (auth.env && Object.keys(auth.env).length)) throw Error();
			const headers = new Headers();
			for (const source of [model.headers, auth.headers]) {
				for (const [key, value] of Object.entries(source ?? {})) {
					if (value === null) headers.delete(key);
					else headers.set(key, value);
				}
			}
			if (!auth.apiKey?.trim() && !headers.get("authorization")?.trim()) throw Error();
			if (auth.apiKey && headers.has("authorization") && headers.get("authorization") !== `Bearer ${auth.apiKey}`)
				throw Error();
			const baseUrl = auth.baseUrl ?? model.baseUrl;
			const url = new URL(baseUrl);
			if (
				url.username ||
				url.password ||
				url.search ||
				url.hash ||
				(url.protocol !== "https:" &&
					!(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
			)
				throw Error();
			const endpoint = {
				baseUrl,
				headers: Object.fromEntries(headers),
				apiKey: auth.apiKey,
				model: model.id,
				effort: thinkingLevel,
			};
			problem = msg("catalog");
			const revision = digest([role, baseUrl, catalogRevision(paths, model, endpoint)]);
			resolved.set(id, { role, model, thinkingLevel, endpoint });
			roles[id] = {
				access,
				revision,
				model: `${model.provider}/${model.id}`,
				effort: thinkingLevel,
				context: model.contextWindow,
				output: model.maxTokens,
				instructions: role.instructions,
				timeoutMs: role.timeoutSeconds * 1000,
			};
		} catch {
			errors.push(`${id}: ${problem}`);
		}
	}
	if (errors.length) throw Error(errors.join("\n"));
	const driver: Driver = {
		async start(req) {
			const target = resolved.get(req.role);
			if (!target || req.signal.aborted) throw Error("Fleet request cancelled or role unavailable.");
			const { role, model, thinkingLevel, endpoint } = target;
			// Enqueue synchronously: Flow can bind the same ID immediately after start().
			manager.launchFleet(
				req.id,
				{ role, model, thinkingLevel, cwd: req.cwd, task: req.prompt, auth: {} },
				worker(req, endpoint),
			);
			return wait(manager, req.id, req.signal);
		},
		async recover(id) {
			manager.attach();
			return wait(manager, id);
		},
	};
	return { roles, driver };
}
