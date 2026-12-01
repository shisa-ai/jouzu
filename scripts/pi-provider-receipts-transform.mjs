import { transformOAuthBranding } from "./pi-oauth-branding-transform.mjs";

function replace(source, before, after) {
	const parts = source.split(before);
	if (parts.length !== 2) throw new Error(`Pi provider receipt contract mismatch: ${before.slice(0, 100)}`);
	return parts.join(after);
}
export function transform(path, source) {
	let text = source;
	const change = (before, after) => {
		text = replace(text, before, after);
	};
	if (path === "dist/compat.js") {
		change(
			"const builtinApiProviderInstances = new Map();",
			`const builtinApiProviderInstances = new Map();
const qualifiedApiProviders = new WeakMap();
/** True only for an unchanged API registration created from the pinned builtin converters. */
export function isBuiltinApiProvider(api) {
    const provider = getApiProvider(api);
    const qualified = provider && qualifiedApiProviders.get(provider);
    return !!qualified && provider.api === api && provider.stream === qualified.stream &&
        provider.streamSimple === qualified.streamSimple;
}`,
		);
		change(
			"            registerApiProvider({ api, stream: streams.stream, streamSimple: streams.streamSimple });",
			`            registerApiProvider({ api, stream: streams.stream, streamSimple: streams.streamSimple });
            const provider = getApiProvider(api);
            qualifiedApiProviders.set(provider, { stream: provider.stream, streamSimple: provider.streamSimple });`,
		);
	} else if (path === "dist/compat.d.ts") {
		change(
			"export declare function getApiProvider(api: Api): ApiProviderInternal | undefined;",
			"export declare function getApiProvider(api: Api): ApiProviderInternal | undefined;\n/** Whether the registry still contains the pinned builtin converter functions. */\nexport declare function isBuiltinApiProvider(api: Api): boolean;",
		);
	} else if (path === "dist/api/openai-completions.js") {
		change(
			'import { formatProviderError, normalizeProviderError } from "../utils/error-body.js";',
			'import { appendStructuredErrorDiagnostic, formatProviderError, normalizeProviderError } from "../utils/error-body.js";',
		);
		change(
			"            output.errorMessage = formatProviderError(normalizeProviderError(error));",
			`            const normalizedError = normalizeProviderError(error);
            appendStructuredErrorDiagnostic(output, normalizedError);
            output.errorMessage = formatProviderError(normalizedError);`,
		);
		change(
			"            if (rawMetadata && !output.errorMessage.includes(String(rawMetadata))) {",
			"            if (!normalizedError.structuredError && rawMetadata && !output.errorMessage.includes(String(rawMetadata))) {",
		);
		change(
			"                            const { block, state } = ensureToolCallBlock(toolCall);",
			`                            const { block, state } = ensureToolCallBlock(toolCall);
                            // Google OpenAI-compatible routes require this opaque signature on replay.
                            // It can arrive separately from the function arguments, keyed by stream index.
                            const thoughtSignature = toolCall.extra_content?.google?.thought_signature;
                            if (typeof thoughtSignature === "string" && thoughtSignature.length > 0)
                                block.thoughtSignature = thoughtSignature;`,
		);
		change(
			`                        function: {
                            name: tc.name,
                            arguments: JSON.stringify(tc.arguments),
                        },`,
			`                        function: {
                            name: tc.name,
                            arguments: JSON.stringify(tc.arguments),
                        },
                        ...(tc.thoughtSignature && !decodeLegacyToolCallReasoningDetail(tc.thoughtSignature)
                            ? { extra_content: { google: { thought_signature: tc.thoughtSignature } } }
                            : {}),`,
		);
		change(
			"        reasoning: rawUsage.completion_tokens_details?.reasoning_tokens || rawUsage.reasoning_tokens || 0,",
			"        reasoning: rawUsage.completion_tokens_details?.reasoning_tokens ?? rawUsage.reasoning_tokens ?? 0,",
		);
	} else if (path === "dist/api/openai-responses.js") {
		change(
			'import { formatProviderError, normalizeProviderError } from "../utils/error-body.js";',
			'import { appendStructuredErrorDiagnostic, formatProviderError, normalizeProviderError } from "../utils/error-body.js";',
		);
		change(
			"            const errorMessage = formatProviderError(normalizeProviderError(error),",
			`            const normalizedError = normalizeProviderError(error);
            appendStructuredErrorDiagnostic(output, normalizedError);
            const errorMessage = formatProviderError(normalizedError,`,
		);
		for (const code of [
			"subscription_sharing_usage_limit_exceeded",
			"subscription_sharing_workplace_individual_usage_limit_exceeded",
		]) {
			change(
				`if (errorMessage.includes("${code}"))`,
				`if (!normalizedError.structuredError && errorMessage.includes("${code}"))`,
			);
		}
	} else if (path === "dist/api/openai-codex-responses.js") {
		change(
			'import { formatProviderError, normalizeProviderError } from "../utils/error-body.js";',
			'import { appendHttpStatusDiagnostic, formatProviderError, normalizeProviderError } from "../utils/error-body.js";',
		);
		change(
			"                    throw new Error(info.friendlyMessage || info.message);",
			"                    throw Object.assign(new Error(info.friendlyMessage || info.message), { status: response.status });",
		);
		change(
			"            output.errorMessage = formatProviderError(normalizeProviderError(error));",
			`            appendHttpStatusDiagnostic(output, error);
            output.errorMessage = formatProviderError(normalizeProviderError(error));`,
		);
	} else if (path === "dist/utils/error-body.js") {
		change(
			'import { ownedSlice } from "./text.js";',
			'import { appendAssistantMessageDiagnostic } from "./diagnostics.js";\nimport { ownedSlice } from "./text.js";',
		);
		change(
			"    const body = extractBody(sdkError);",
			`    const structuredError = extractStructuredError(sdkError, status);
    const body = extractBody(sdkError);`,
		);
		change(
			"        messageCarriesBody,\n",
			"        messageCarriesBody,\n        ...(structuredError ? { structuredError } : {}),\n",
		);
		change(
			"export function formatProviderError(norm, prefix) {",
			`export function formatProviderError(norm, prefix) {
    if (norm.structuredError) {
        const { code, message } = norm.structuredError;
        const suffix = \` (\${code})\`;
        let clean = sanitizeStructuredMessage(message);
        while (clean.endsWith(suffix) || clean === suffix.trimStart()) clean = clean.slice(0, Math.max(0, clean.length - suffix.length)).trimEnd();
        const statusHeading = prefix === undefined ? \`\${norm.status}: \` : \` (\${norm.status}): \`;
        // Bound only the custom provider label, preserving the HTTP status.
        const label = prefix === undefined ? "" : clipStructuredText(sanitizeStructuredMessage(prefix), 1800 - statusHeading.length - suffix.length - 32);
        const heading = label + statusHeading;
        return (clean ? heading + clipStructuredText(clean, 1800 - heading.length - suffix.length) : heading.trimEnd()) + suffix;
    }`,
		);
		text += String.raw`
// Match the HTTP payload contract, not a provider name. Other shapes retain
// the original SDK fallback, including status-less streaming errors.
const STRUCTURED_ERRORS = new Map([
    ["invalid_api_key", { status: 401, retryable: false }],
    ["insufficient_balance", { status: 402, retryable: false }],
    ["model_not_in_plan", { status: 403, retryable: false }],
    ["free_allowance_exhausted", { status: 429, retryable: false }],
    ["rate_limit_exceeded", { status: 429, retryable: true }],
    ["request_ingress_limited", { status: 429, retryable: true }],
    ["backend_at_capacity", { status: 429, retryable: true }],
    ["auth_verification_busy", { status: 503, retryable: true }],
]);
const STRUCTURED_ERROR_DIAGNOSTIC = "structured_provider_error";
const HTTP_STATUS_DIAGNOSTIC = "provider_http_error";
// Record the admitted code beside errorMessage, so retry decisions do not read display text.
export function appendStructuredErrorDiagnostic(output, norm) {
    if (!norm.structuredError) return;
    appendAssistantMessageDiagnostic(output, {
        type: STRUCTURED_ERROR_DIAGNOSTIC,
        timestamp: Date.now(),
        details: { status: norm.status, errorCode: norm.structuredError.code },
    });
}
// For an adapter whose error text does not carry the HTTP status. Codex WebSocket error events report it
// in their payload.
export function appendHttpStatusDiagnostic(output, error) {
    const status = error?.status ?? error?.payload?.status ?? error?.payload?.status_code;
    if (!Number.isInteger(status)) return;
    appendAssistantMessageDiagnostic(output, {
        type: HTTP_STATUS_DIAGNOSTIC,
        timestamp: Date.now(),
        details: { status },
    });
}
const RECORDED_STATUS = new Set([
    STRUCTURED_ERROR_DIAGNOSTIC,
    HTTP_STATUS_DIAGNOSTIC,
    "bedrock_response_failure",
    "pi_messages_response_failure",
]);
// The HTTP status of a failed request: recorded, or read only where the adapters put it in the text.
// A number elsewhere in the text is not a status.
export function providerErrorStatus(message) {
    const recorded = message.diagnostics?.find((entry) => RECORDED_STATUS.has(entry.type))?.details?.status;
    if (Number.isInteger(recorded)) return recorded;
    const text = message.errorMessage ?? "";
    // "400: …", "400 …" and "OpenAI API error (400): …", then a Google response body.
    const match = /^(\d{3})(?=[\s:]|$)/.exec(text) ?? /^[^{\n]* API error \((\d{3})\): /.exec(text);
    if (match) return Number(match[1]);
    if (!text.startsWith("{")) return undefined;
    try {
        const code = JSON.parse(text)?.error?.code;
        return Number.isInteger(code) ? code : undefined;
    } catch { return undefined; }
}
// Session data: diagnostics details are untyped JSON. Undefined means no admitted code was recorded.
export function structuredErrorRetryable(message) {
    const diagnostic = message.diagnostics?.find((entry) => entry.type === STRUCTURED_ERROR_DIAGNOSTIC);
    return STRUCTURED_ERRORS.get(diagnostic?.details?.errorCode)?.retryable;
}
function parseStructuredBody(body) {
    if (typeof body === "string") {
        if (body.length > 16384 || new TextEncoder().encode(body).length > 16384) return undefined;
        try { body = JSON.parse(body); } catch { return undefined; }
    }
    return isPlainNonEmptyObject(body) ? body.error : undefined;
}
function extractStructuredError(error, status) {
    let candidate;
    if (typeof error.body === "string") candidate = parseStructuredBody(error.body);
    else if (isPlainNonEmptyObject(error.error)) candidate = error.error;
    else candidate = parseStructuredBody(error.$response?.body);
    if (!isPlainNonEmptyObject(candidate)) return undefined;
    const { code, type, message } = candidate;
    if (typeof code !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(code) ||
        STRUCTURED_ERRORS.get(code)?.status !== status ||
        type !== code || typeof message !== "string" || !sanitizeStructuredMessage(message)) return undefined;
    return { code, message };
}
function sanitizeStructuredMessage(message) {
    return message.toWellFormed().replace(/\s+/g, " ")
        .replace(/[\x00-\x1f\x7f-\x9f\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/ {2,}/g, " ").trim();
}
function clipStructuredText(text, budget) {
    if (text.length <= budget) return text;
    const marker = "... [truncated]";
    if (budget <= marker.length) return marker.slice(0, Math.max(0, budget));
    let end = budget - marker.length;
    if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    return ownedSlice(text, 0, end) + marker;
}
`;
	} else if (path === "dist/utils/error-body.d.ts") {
		change(
			"export interface NormalizedProviderError {",
			`export interface NormalizedProviderError {
    /** Admitted HTTP code and message, rendered safely by formatProviderError. */
    structuredError?: { code: string; message: string };`,
		);
		change(
			"export declare function formatProviderError(",
			`/** Record an admitted HTTP error code on the failed message. */
export declare function appendStructuredErrorDiagnostic(
    output: { diagnostics?: AssistantMessageDiagnostic[] },
    norm: NormalizedProviderError,
): void;
/** Record the HTTP status of a failure whose text does not carry it. */
export declare function appendHttpStatusDiagnostic(
    output: { diagnostics?: AssistantMessageDiagnostic[] },
    error: unknown,
): void;
/** The HTTP status of a failed request, or undefined when it was not recorded and the text does not start with it. */
export declare function providerErrorStatus(message: {
    errorMessage?: string;
    diagnostics?: AssistantMessageDiagnostic[];
}): number | undefined;
/** The recorded code's retry decision, or undefined when no admitted code was recorded. */
export declare function structuredErrorRetryable(message: { diagnostics?: AssistantMessageDiagnostic[] }): boolean | undefined;
export declare function formatProviderError(`,
		);
		text = `import type { AssistantMessageDiagnostic } from "./diagnostics.ts";\n${text}`;
	} else if (path === "dist/utils/retry.js") {
		change(
			"export const DEFAULT_MAX_AGENT_RETRY_DELAY_MS",
			`// Client errors an unchanged request meets again. The others, such as 408, 409, 424, 425 and 429, can
// pass, so the text decides them.
const PERMANENT_STATUSES = new Set([
    400, 401, 402, 403, 404, 405, 406, 410, 411, 413, 414, 415, 416, 417, 422, 431, 451,
]);
export const DEFAULT_MAX_AGENT_RETRY_DELAY_MS`,
		);
		change(
			"    const errorMessage = message.errorMessage;",
			`    // A recorded code decides, then a permanent status; text patterns apply only without either.
    const structured = structuredErrorRetryable(message);
    if (structured !== undefined)
        return structured;
    if (PERMANENT_STATUSES.has(providerErrorStatus(message)))
        return false;
    const errorMessage = message.errorMessage;`,
		);
		text = `import { providerErrorStatus, structuredErrorRetryable } from "./error-body.js";\n${text}`;
	} else if (path === "dist/utils/oauth-page.js") {
		text = transformOAuthBranding(text);
	} else throw new Error(`Unknown provider receipt path: ${path}`);
	return text.replace(/^\/\/# sourceMappingURL=.*\n?/m, "");
}
export const paths = [
	"dist/compat.js",
	"dist/compat.d.ts",
	"dist/api/openai-completions.js",
	"dist/api/openai-responses.js",
	"dist/api/openai-codex-responses.js",
	"dist/utils/oauth-page.js",
	"dist/utils/error-body.js",
	"dist/utils/error-body.d.ts",
	"dist/utils/retry.js",
];
