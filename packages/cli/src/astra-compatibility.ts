import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionContext, InlineExtension } from "@earendil-works/pi-coding-agent";

// Tracking and removal fixture: https://github.com/shisa-ai/jouzu/issues/27
// Keep custom endpoints and the Codex transport separate from the official API contract.
export function isOfficialAstra(model: Pick<Model<Api>, "id" | "api" | "provider" | "baseUrl">): boolean {
	if (model.id !== "gpt-6-astra" || model.api !== "openai-responses" || model.provider !== "openai") return false;
	return model.baseUrl === "https://api.openai.com/v1" || model.baseUrl === "https://api.openai.com/v1/";
}

const ASTRA_EFFORTS = {
	off: null,
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
} as const;

type SavedThinkingLevel = keyof typeof ASTRA_EFFORTS;
const levels = Object.keys(ASTRA_EFFORTS) as SavedThinkingLevel[];

function hasAstraEfforts(model: Model<Api>): boolean {
	return model.reasoning === true && levels.every((level) => model.thinkingLevelMap?.[level] === ASTRA_EFFORTS[level]);
}

function needsMetadata(model: Model<Api>): boolean {
	return (
		isOfficialAstra(model) &&
		(!hasAstraEfforts(model) || !supportsExplicitPromptCacheMode(model) || model.samplingParams !== undefined)
	);
}

export function withAstraMetadata<T extends Model<Api>>(model: T): T {
	if (!needsMetadata(model)) return model;
	return {
		...model,
		reasoning: true,
		thinkingLevelMap: { ...ASTRA_EFFORTS },
		compat: { ...model.compat, supportsExplicitPromptCacheMode: true },
		// Pi folds model sampling params into every request, including auxiliary
		// summaries that never reach before_provider_request. The adapter owns the
		// final payload, so the model must not reintroduce unsupported sampling.
		samplingParams: undefined,
	};
}

type PayloadModel = Pick<Model<Api>, "id" | "api" | "provider" | "baseUrl" | "compat">;

/** The explicit prompt-cache mode marker lives on the OpenAI Responses compat variant only. */
function supportsExplicitPromptCacheMode(model: Pick<Model<Api>, "compat">): boolean {
	return (
		(model.compat as { supportsExplicitPromptCacheMode?: boolean } | undefined)?.supportsExplicitPromptCacheMode ===
		true
	);
}

/** Normalize the final official Astra payload after Pi's converter and extension transforms. */
export function normalizeAstraPayload(
	model: PayloadModel,
	payload: unknown,
	options: { subscription?: boolean; preserveCacheOmission?: boolean } = {},
): unknown {
	if (!isOfficialAstra(model) || !payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
	const result = { ...(payload as Record<string, unknown>) };
	if (result.model !== model.id) return payload;
	for (const key of ["temperature", "top_p", "top_logprobs", "logprobs"]) delete result[key];
	if (Array.isArray(result.include))
		result.include = result.include.filter((item) => item !== "message.output_text.logprobs");
	const reasoning =
		result.reasoning && typeof result.reasoning === "object" && !Array.isArray(result.reasoning)
			? { ...(result.reasoning as Record<string, unknown>) }
			: {};
	if (reasoning.effort === undefined || ["none", "off", "minimal"].includes(String(reasoning.effort)))
		reasoning.effort = "low";
	result.reasoning = reasoning;
	const cache = result.prompt_cache_options;
	if (cache && typeof cache === "object" && !Array.isArray(cache)) {
		result.prompt_cache_options = { ...cache };
	} else if (
		!options.preserveCacheOmission &&
		(supportsExplicitPromptCacheMode(model) ||
			result.prompt_cache_key !== undefined ||
			result.prompt_cache_retention !== undefined)
	) {
		// Upstream short mode omits cache options; prepared API-key requests use Astra's 30m default.
		result.prompt_cache_options = { ttl: "30m" };
	}
	delete result.prompt_cache_retention;
	if (options.subscription) {
		// ChatGPT sign-in rejects these fields even though it shares the Responses API.
		delete result.prompt_cache_options;
		delete result.max_output_tokens;
	}
	return result;
}

/** The session's saved level, which Pi clamps to an unadapted model before extensions bind. */
function savedThinkingLevel(ctx: ExtensionContext): SavedThinkingLevel | undefined {
	let saved: string | undefined;
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type === "thinking_level_change") saved = entry.thinkingLevel;
	}
	return levels.find((level) => level === saved);
}

type RegisteredProviderConfig = NonNullable<
	ReturnType<ExtensionContext["modelRegistry"]["getRegisteredProviderConfig"]>
>;

/**
 * Apply the official Astra contract as a metadata-only provider overlay.
 *
 * The builtin OpenAI transport stays untouched: a native provider registration
 * would replace the request handler that flow control qualifies before
 * dispatch, and a config `streamSimple` would do the same. A models overlay
 * carries no handler, so the route guard still admits the builtin transport
 * while every selection, same-id reset, and registry refresh resolves the
 * adapted model before Pi clamps reasoning or prepares a request.
 *
 * `/reload` recomposes every provider from the current models.json and catalog
 * projections. The overlay is released during that teardown so composition
 * sees the upstream list, and the next session_start re-adapts the resolved
 * list: added, removed, and changed models appear instead of a stale snapshot.
 */
export function createAstraCompatibilityExtension(): InlineExtension {
	return {
		name: "jouzu-astra-compatibility",
		factory: (pi) => {
			// The exact config object this instance registered, so teardown releases
			// only its own overlay and never a later foreign registration.
			let overlay: RegisteredProviderConfig | undefined;
			const releaseProvider = (ctx: ExtensionContext) => {
				if (overlay && ctx.modelRegistry.getRegisteredProviderConfig("openai") === overlay) {
					pi.unregisterProvider("openai");
				}
				overlay = undefined;
			};
			const syncProvider = (ctx: ExtensionContext) => {
				const current = ctx.modelRegistry.getProvider("openai")?.getModels();
				if (!current?.some(needsMetadata)) return false;
				const selected = ctx.model;
				const restore = selected && isOfficialAstra(selected) && !hasAstraEfforts(selected);
				pi.registerProvider("openai", { models: current.map(withAstraMetadata) });
				overlay = ctx.modelRegistry.getRegisteredProviderConfig("openai");
				return restore;
			};
			pi.on("session_shutdown", (event, ctx) => {
				if (event.reason !== "reload") return;
				releaseProvider(ctx);
			});
			pi.on("session_start", async (_event, ctx) => {
				if (!syncProvider(ctx)) return;
				// The first session resolves its model before this overlay exists, so Pi
				// may have clamped a restored level against the unadapted model. Re-apply
				// the saved level now that the registry serves the adapted model.
				const thinking = savedThinkingLevel(ctx) ?? ctx.thinkingLevel;
				if (thinking) pi.setThinkingLevel(thinking);
			});
			pi.on("before_provider_request", (event) => {
				// Mutable session and credential state can change after transport preparation.
				// Without the prepared snapshot, leave the converter's payload unchanged.
				if (!event.request) return;
				return normalizeAstraPayload(event.request.model, event.payload, {
					subscription: event.request.isChatGPTSignIn,
					preserveCacheOmission: !event.request.hasApiKey,
				});
			});
		},
	};
}
