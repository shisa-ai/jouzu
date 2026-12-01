import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const cases = [
	[401, "invalid_api_key", false],
	[402, "insufficient_balance", false],
	[403, "model_not_in_plan", false],
	[429, "free_allowance_exhausted", false],
	[429, "rate_limit_exceeded", true],
	[429, "request_ingress_limited", true],
	[429, "backend_at_capacity", true],
	[503, "auth_verification_busy", true],
];
const inner = (code, message = "Try the account action at https://platform.shisa.ai.") => ({
	code,
	type: code,
	message,
});

for (const tree of ["../node_modules/", "../packages/cli/node_modules/"]) {
	const base = new URL(`${tree}@earendil-works/pi-ai/dist/utils/`, import.meta.url);
	const {
		normalizeProviderError,
		formatProviderError,
		appendStructuredErrorDiagnostic,
		appendHttpStatusDiagnostic,
		providerErrorStatus,
	} = await import(new URL("error-body.js", base));
	const { isRetryableAssistantError, retryAssistantCall } = await import(new URL("retry.js", base));
	const { retryProviderRequest } = await import(new URL("provider-retry.js", base));
	const { isContextOverflow } = await import(new URL("overflow.js", base));
	const require = createRequire(new URL("../package.json", base));
	const { APIError } = require("openai");
	const sdk = (status, error, headers = new Headers()) => APIError.generate(status, { error }, undefined, headers);
	const display = (error, prefix) => formatProviderError(normalizeProviderError(error), prefix);
	const retry = (errorMessage, stopReason = "error") => isRetryableAssistantError({ stopReason, errorMessage });
	const failed = (error, prefix) => {
		const norm = normalizeProviderError(error);
		const message = { stopReason: "error", errorMessage: formatProviderError(norm, prefix) };
		appendStructuredErrorDiagnostic(message, norm);
		return message;
	};

	test(`${tree} SDK entry points resolve the patched unbundled modules`, async () => {
		const agentBase = new URL(`${tree}@earendil-works/pi-coding-agent/`, import.meta.url);
		const pkg = JSON.parse(await readFile(new URL("package.json", agentBase), "utf8"));
		assert.equal(pkg.exports["."].import, "./dist/index.js");
		const index = await readFile(new URL("dist/index.js", agentBase), "utf8");
		assert.match(index, /export \{ main \} from "\.\/main.js"/);
		const main = await readFile(new URL("dist/main.js", agentBase), "utf8");
		assert.match(main, /await runRpcMode\(runtime\)/);
		assert.doesNotMatch(main, /bundle\/|rpc-entry/);
		const compat = await import(new URL("../compat.js", base));
		const root = await import(new URL("../index.js", base));
		assert.equal(compat.isRetryableAssistantError, isRetryableAssistantError);
		assert.equal(root.retryAssistantCall, retryAssistantCall);
	});

	test(`${tree} structured HTTP errors retain one code and classify agent retries`, async () => {
		for (const [status, code, transient] of cases) {
			const value = inner(code);
			for (const prefix of [undefined, "Gateway API error"]) {
				const message = failed(sdk(status, value), prefix);
				assert.equal(
					message.errorMessage,
					`${prefix === undefined ? status : `${prefix} (${status})`}: ${value.message} (${code})`,
				);
				assert.deepEqual(
					message.diagnostics.map(({ type, details }) => ({ type, details })),
					[{ type: "structured_provider_error", details: { status, errorCode: code } }],
				);
				assert.equal(isRetryableAssistantError(message), transient);
				assert.equal(isRetryableAssistantError({ ...message, stopReason: "aborted" }), false);
				assert.equal(isRetryableAssistantError({ ...message, stopReason: "stop" }), false);
			}
			let attempts = 0;
			await retryAssistantCall(
				async () => {
					attempts++;
					return failed(sdk(status, value));
				},
				{ enabled: true, maxRetries: 1, baseDelayMs: 0 },
			);
			assert.equal(attempts, transient ? 2 : 1);
		}
	});

	test(`${tree} a permanent status decides retries and a number or word in the text does not`, async (t) => {
		// Each text matches a transient pattern.
		const texts = [
			"Image width must be 500 pixels or less.",
			"InternalError.Algo.InvalidParameter: The image length and width do not meet the model restrictions.",
			"Invalid value for field timeout",
			"Provider returned error",
		];
		const token = `x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "a" } })).toString("base64")}.y`;
		const adapters = {
			"openai-completions": { path: "/v1" },
			"openai-responses": { path: "/v1" },
			"azure-openai-responses": { path: "/v1" },
			"anthropic-messages": { path: "" },
			"google-generative-ai": { path: "/v1beta" },
			"mistral-conversations": { path: "" },
			"openai-codex-responses": { path: "/backend-api", apiKey: token, transport: "sse" },
			"pi-messages": { path: "" },
		};
		let reply;
		const server = createServer((_req, res) => {
			res.writeHead(reply.status, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: { code: reply.status, message: reply.text } }));
		});
		await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
		t.after(() => {
			server.close();
			server.closeAllConnections();
		});
		const url = `http://127.0.0.1:${server.address().port}`;
		for (const [api, { path, ...options }] of Object.entries(adapters))
			await t.test(api, async () => {
				const { stream } = await import(new URL(`../api/${api}.js`, base));
				const fail = async (status, text) => {
					reply = { status, text };
					const model = {
						id: "fixture",
						name: "fixture",
						provider: "fixture",
						api,
						baseUrl: url + path,
						reasoning: false,
						input: ["text"],
						contextWindow: 4096,
						maxTokens: 32,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					};
					const result = await stream(
						model,
						{ messages: [{ role: "user", content: "hello", timestamp: 1 }] },
						{ apiKey: "fixture", azureBaseUrl: `${url}/v1`, maxTokens: 32, ...options },
					).result();
					assert.equal(result.stopReason, "error");
					assert.equal(providerErrorStatus(result), status, result.errorMessage);
					return isRetryableAssistantError(result);
				};
				for (const status of [400, 403, 404, 413, 422])
					for (const text of texts) assert.equal(await fail(status, text), false, `${status} ${text}`);
				// Codex replaces the text of a 429 with its usage-limit message, which is not transient.
				if (api !== "openai-codex-responses") assert.equal(await fail(429, "slow down"), true);
				assert.equal(await fail(429, "insufficient_quota"), false);
				assert.equal(await fail(503, "Service temporarily unavailable"), true);
				for (const status of [408, 409, 424, 425]) {
					assert.equal(await fail(status, "Try your request again"), true, `${status}`);
					// Pi's own text for a 408 names the timeout.
					if (api !== "pi-messages" || status !== 408) assert.equal(await fail(status, "no"), false, `${status}`);
				}
			});
	});

	test(`${tree} a status is read only where it was recorded or where an adapter puts it`, () => {
		const status = (errorMessage, diagnostics) => providerErrorStatus({ errorMessage, diagnostics });
		for (const [text, expected] of [
			["400: no", 400],
			["400 status code (no body)", 400],
			["404", 404],
			["my.gateway API error (400): no", 400],
			['{"error":{"message":"no","code":400}}', 400],
			["4000: no", undefined],
			["400px is the limit", undefined],
			["Image must be 500 pixels", undefined],
			['{"message":"API error (400): no"}', undefined],
			["Validation error: 400", undefined],
			['{"error":{"code":"400"}}', undefined],
			['{"error":', undefined],
			["{}", undefined],
			["null", undefined],
			["", undefined],
			[undefined, undefined],
		])
			assert.equal(status(text), expected, text);
		// A recorded status wins over the text, and another diagnostic's status does not count.
		const entry = (type, value) => [{ type, timestamp: 1, details: { status: value } }];
		for (const type of ["bedrock_response_failure", "pi_messages_response_failure", "provider_http_error"])
			assert.equal(status("503: no", entry(type, 400)), 400, type);
		assert.equal(status("503: no", entry("other", 400)), 503);
		assert.equal(status("503: no", entry("bedrock_response_failure", "400")), 503);
		const bedrock = { stopReason: "error", errorMessage: "Validation error: width must be 500 pixels or less" };
		assert.equal(isRetryableAssistantError(bedrock), true);
		assert.equal(isRetryableAssistantError({ ...bedrock, diagnostics: entry("bedrock_response_failure", 400) }), false);
		// Codex: an HTTP failure, then a WebSocket error event.
		for (const [error, expected] of [
			[Object.assign(new Error("no"), { status: 400 }), 400],
			[Object.assign(new Error("no"), { payload: { type: "error", status: 400 } }), 400],
			[Object.assign(new Error("no"), { payload: { type: "error", status_code: 404 } }), 404],
			[Object.assign(new Error("no"), { payload: { status: "failed" } }), undefined],
			[new Error("no"), undefined],
			[undefined, undefined],
		]) {
			const output = { errorMessage: "Codex error: no" };
			appendHttpStatusDiagnostic(output, error);
			assert.equal(providerErrorStatus(output), expected);
			if (expected === undefined) assert.equal(output.diagnostics, undefined);
		}
	});

	test(`${tree} source shapes require exact code, status and type`, () => {
		const value = inner("free_allowance_exhausted");
		const expected = `429: ${value.message} (${value.code})`;
		for (const fields of [
			{ statusCode: 429, body: JSON.stringify({ error: value }) },
			{ $metadata: { httpStatusCode: 429 }, $response: { body: { error: value } } },
			{ $response: { statusCode: 429, body: JSON.stringify({ error: value }) } },
		])
			assert.equal(display(Object.assign(new Error("SDK failure"), fields)), expected);
		for (const rejected of [
			{ ...value, code: 126 },
			{ ...value, code: "FREE_ALLOWANCE_EXHAUSTED" },
			{ ...value, code: "unknown" },
			{ ...value, code: undefined },
			{ ...value, type: "other_provider" },
			{ ...value, type: undefined },
			{ ...value, message: "\r\n\u202e\u200b" },
			{ ...value, message: 1 },
			[],
			"failure",
		]) {
			const norm = normalizeProviderError(sdk(429, rejected));
			const fallback = norm.messageCarriesBody ? norm.message : `429: ${norm.body}`;
			assert.equal(formatProviderError(norm), fallback);
			assert.equal(norm.structuredError, undefined);
			assert.equal(failed(sdk(429, rejected)).diagnostics, undefined);
			assert.equal(retry(formatProviderError(norm)), true);
		}
		for (const status of [undefined, 400, 503]) {
			const norm = normalizeProviderError(new APIError(status, value, undefined, new Headers()));
			assert.equal(
				formatProviderError(norm),
				norm.messageCarriesBody || status === undefined ? norm.message : `${status}: ${norm.body}`,
			);
			assert.equal(norm.structuredError, undefined);
			assert.equal(retry(formatProviderError(norm)), status === 503);
		}
		for (const body of [
			JSON.stringify(value),
			'{"error":',
			JSON.stringify({ error: value, padding: "x".repeat(16384) }),
		]) {
			const norm = normalizeProviderError(Object.assign(new Error("SDK failure"), { status: 429, body }));
			assert.equal(formatProviderError(norm), `429: ${norm.body}`);
		}
	});

	test(`${tree} extracted messages are safe, bounded and deduplicated`, () => {
		const code = "free_allowance_exhausted";
		const text = "\ud800\r\n\t\ufeff\u2028\u2029\x1b[31m\u009b\u202e\u061c\u200b\u200e\u200f\u2066safe\u2069 👩‍💻 a‌b";
		assert.equal(display(sdk(429, inner(code, text))), `429: � [31msafe 👩‍💻 a‌b (${code})`);
		assert.equal(display(sdk(429, inner(code, `hello (${code}) (${code})`))), `429: hello (${code})`);
		assert.equal(display(sdk(429, inner(code, `hello (${code}) again`))), `429: hello (${code}) again (${code})`);
		assert.equal(display(sdk(429, inner(code, ` (${code}) (${code})`))), `429: (${code})`);
		assert.equal(display(sdk(429, inner(code, "a \u200b b \x1b c"))), `429: a b c (${code})`);
		for (const length of [1700, 1750, 1799, 1800, 1801, 4000, 20000]) {
			const result = display(sdk(429, inner(code, "😀".repeat(length))), "Gateway API error");
			assert.ok(result.length <= 1800, result.length);
			assert.ok(result.isWellFormed());
			assert.ok(result.endsWith(` (${code})`));
			assert.match(result, /\[truncated\]/);
		}
	});

	test(`${tree} the recorded code decides retries and message text does not`, () => {
		// Server wording cannot override the code in either direction.
		const wording = "overloaded, see https://example.invalid/billing: quota exceeded, try your request again";
		for (const [status, code, transient] of cases)
			assert.equal(isRetryableAssistantError(failed(sdk(status, inner(code, wording)))), transient, code);
		// Text that ends in a code is ordinary text; "rate_limit" matches the rate-limit wording itself.
		for (const [, code, transient] of cases) {
			assert.equal(retry(`no load words (${code})`), code === "rate_limit_exceeded", code);
			assert.equal(retry(`429 overloaded (${code})`), true, code);
			const other = { type: "other", timestamp: 1, details: { errorCode: code } };
			for (const diagnostics of [[], [other], [{ type: "structured_provider_error", timestamp: 1 }]])
				assert.equal(isRetryableAssistantError({ stopReason: "error", errorMessage: "429", diagnostics }), true);
			const recorded = { ...other, type: "structured_provider_error" };
			assert.equal(
				isRetryableAssistantError({ stopReason: "error", errorMessage: "x", diagnostics: [other, recorded] }),
				transient,
			);
		}
		for (const errorCode of [undefined, 429, "constructor", "unknown"])
			assert.equal(
				isRetryableAssistantError({
					stopReason: "error",
					errorMessage: "429",
					diagnostics: [{ type: "structured_provider_error", timestamp: 1, details: { errorCode } }],
				}),
				true,
			);
		for (const code of [1308, "1308", "GoUsageLimitError", "FreeUsageLimitError", "insufficient_quota"]) {
			assert.equal(isRetryableAssistantError(failed(sdk(429, { code, type: code, message: `429 ${code}` }))), false);
		}
	});

	test(`${tree} existing retry and overflow families retain their behavior`, () => {
		const transient = [
			"overloaded",
			"server_busy",
			"servers are currently busy",
			"currently experiencing high demand",
			"model is at capacity",
			"rate limit",
			"too many requests",
			"429",
			"500",
			"502",
			"503",
			"504",
			"520",
			"524",
			"service is temporarily unavailable",
			"server error",
			"internal error",
			"provider returned an error",
			"exceeded request buffer limit while retrying upstream",
			"unable to forward upstream",
			"upstream request failed",
			"upstream_stream_read_error",
			"stream was interrupted",
			"http/2 stream failed",
			"network error",
			"connection error",
			"connection refused",
			"connection lost",
			"other side closed",
			"fetch failed",
			"request to https://fixture.invalid failed, reason:",
			"getaddrinfo",
			"ENOTFOUND",
			"EAI_AGAIN",
			"upstream connect",
			"reset before headers",
			"socket hang up",
			"socket connection was closed",
			"timed out",
			"timeout",
			"terminated",
			"websocket closed",
			"websocket error",
			"ended without",
			"stream ended before message_stop",
			"stream ended before a terminal response event",
			"http2 request did not get a response",
			"stream disconnected before completion",
			"cut short after the reply had begun",
			"pending stream has been canceled",
			"retry delay",
			"you can retry your request",
			"try your request again",
			"please retry your request",
			"ResourceExhausted",
			"subscription_sharing_usage_unavailable",
			"subscription_sharing_user_unavailable",
		];
		const terminal = [
			"GoUsageLimitError",
			"FreeUsageLimitError",
			"Monthly usage limit reached",
			"available balance",
			"insufficient_quota",
			"out of budget",
			"quota exceeded",
			"billing",
			"subscription_sharing_usage_limit_exceeded",
			"subscription_sharing_workplace_individual_usage_limit_exceeded",
			'{"code":1308}',
			'{"code":"1308"}',
		];
		for (const [messages, expected] of [
			[transient, true],
			[terminal, false],
		])
			for (const message of messages) {
				assert.equal(display(new Error(message)), message);
				assert.equal(retry(display(new Error(message))), expected, message);
				for (const status of [400, 409]) {
					const norm = normalizeProviderError(sdk(status, { message }));
					assert.equal(formatProviderError(norm), `${status}: ${JSON.stringify({ message })}`);
					// 409 can pass, so its text decides. Numeric code patterns are already covered through
					// SDK objects above.
					if (status === 400) assert.equal(retry(formatProviderError(norm)), false, message);
					else if (!message.startsWith("{")) assert.equal(retry(formatProviderError(norm)), expected, message);
				}
			}
		const overflow = [
			"prompt is too long",
			"prompt exceeds max length",
			"request_too_large",
			"input is too long for requested model",
			"exceeds the context window",
			"exceeds the model's maximum context length of 100 tokens",
			"context window exceeded",
			"input token count 200 exceeds the maximum",
			"maximum prompt length is 100",
			"reduce the length of the messages",
			"maximum context length is 100 tokens",
			"exceeds the maximum allowed input length of 100 tokens",
			"input (200 tokens) is longer than the model's context length (100 tokens)",
			"exceeds the limit of 100",
			"exceeds the available context size",
			"greater than the context length",
			"context window exceeds limit",
			"exceeded model token limit",
			"too large for model with 100 maximum context length",
			"prompt has 200 tokens, but the configured context size is 100 tokens",
			"model_context_window_exceeded",
			"prompt too long; exceeded max context length",
			"range of input length should be",
			"context_length_exceeded",
			"too many tokens",
			"token limit exceeded",
			"413 status code (no body)",
		];
		for (const message of overflow) {
			const errorMessage = display(new Error(message));
			assert.equal(errorMessage, message);
			assert.equal(isContextOverflow({ stopReason: "error", errorMessage }), true, message);
		}
		const copilot = display(sdk(413, { message: "failed to parse request", code: "" }), "github-copilot API error");
		assert.equal(copilot, 'github-copilot API error (413): {"message":"failed to parse request","code":""}');
		assert.equal(isContextOverflow({ stopReason: "error", errorMessage: copilot }), true);
		for (const message of [
			"Throttling error: too many tokens",
			"Service unavailable: too many tokens",
			"rate limit too many tokens",
			"too many requests too many tokens",
		]) {
			assert.equal(isContextOverflow({ stopReason: "error", errorMessage: display(new Error(message)) }), false);
		}
	});

	test(`${tree} raw input byte limits and formatted output boundaries are exact`, () => {
		const code = "free_allowance_exhausted";
		const value = inner(code);
		for (const size of [16383, 16384, 16385]) {
			const wrapper = JSON.stringify({ error: value, pad: "" });
			const body = JSON.stringify({ error: value, pad: "x".repeat(size - Buffer.byteLength(wrapper)) });
			assert.equal(Buffer.byteLength(body), size);
			for (const fields of [{ status: 429, body }, { $response: { statusCode: 429, body } }]) {
				const norm = normalizeProviderError(Object.assign(new Error("SDK error"), fields));
				assert.equal(!!norm.structuredError, size <= 16384);
			}
		}
		const body = JSON.stringify({ error: value, pad: "😀".repeat(5000) });
		assert.ok(body.length < 16384);
		assert.equal(
			normalizeProviderError(Object.assign(new Error("SDK error"), { status: 429, body })).structuredError,
			undefined,
		);
		for (const prefix of [undefined, "Gateway API error", "😀".repeat(2000)]) {
			const heading = prefix === undefined ? "429: " : `${prefix} (429): `;
			for (const size of [1799, 1800, 1801]) {
				const message = "x".repeat(Math.max(1, size - heading.length - ` (${code})`.length));
				const result = display(sdk(429, inner(code, message)), prefix);
				assert.ok(result.length <= 1800);
				assert.ok(result.isWellFormed());
				assert.ok(result.includes(prefix === undefined ? "429: " : " (429): "));
				if (heading.length < 1800) assert.equal(result.includes("[truncated]"), size > 1800);
			}
		}
		const norm = normalizeProviderError(sdk(429, value));
		assert.equal(formatProviderError({ ...norm, messageCarriesBody: true }), `429: ${value.message} (${code})`);
	});

	test(`${tree} clipping helper respects budgets smaller than its marker`, async () => {
		const source = await readFile(new URL("error-body.js", base), "utf8");
		const helper = source.match(/function clipStructuredText\(text, budget\) \{[\s\S]*?\n\}/)[0];
		const clip = runInNewContext(`${helper}; clipStructuredText`, {
			ownedSlice: (text, start, end) => text.slice(start, end),
		});
		for (const budget of [0, 1, 5, 14, 15, 16, 32]) {
			const result = clip("😀".repeat(100), budget);
			assert.ok(result.length <= budget);
			assert.ok(result.isWellFormed());
		}
	});

	test(`${tree} HTTP adapters and SSE errors exercise the installed SDK`, async (t) => {
		const value = inner("free_allowance_exhausted");
		const model = {
			id: "fixture",
			name: "fixture",
			provider: "fixture",
			reasoning: false,
			input: ["text"],
			contextWindow: 4096,
			maxTokens: 32,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		};
		for (const api of ["openai-completions", "openai-responses", "anthropic-messages"]) {
			await t.test(api, async (t) => {
				const server = createServer((_req, res) => {
					res.writeHead(429, { "content-type": "application/json" });
					res.end(JSON.stringify({ error: value }));
				});
				await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
				t.after(() => new Promise((resolve) => server.close(resolve)));
				const { stream } = await import(new URL(`../api/${api}.js`, base));
				const result = await stream(
					{ ...model, api, baseUrl: `http://127.0.0.1:${server.address().port}/v1` },
					{ messages: [{ role: "user", content: "hello", timestamp: 1 }] },
					{ apiKey: "fixture", maxTokens: 32 },
				).result();
				assert.equal(result.stopReason, "error");
				if (api === "anthropic-messages") {
					assert.match(result.errorMessage, /"type":/);
					assert.equal(result.diagnostics, undefined);
					assert.equal(isRetryableAssistantError(result), true);
				} else {
					assert.ok(result.errorMessage.endsWith(`${value.message} (${value.code})`), result.errorMessage);
					assert.doesNotMatch(result.errorMessage, /"type":/);
					assert.deepEqual(
						result.diagnostics.map(({ type, details }) => ({ type, details })),
						[{ type: "structured_provider_error", details: { status: 429, errorCode: value.code } }],
					);
					assert.equal(isRetryableAssistantError(result), false);
				}
			});
		}
		const { stream } = await import(new URL("../api/openai-completions.js", base));
		for (const event of ["event: error\n", ""])
			for (const body of [value, { error: value }]) {
				const result = await stream(
					{ ...model, api: "openai-completions", baseUrl: "https://fixture.invalid/v1" },
					{ messages: [{ role: "user", content: "hello", timestamp: 1 }] },
					{
						apiKey: "fixture",
						maxTokens: 32,
						fetch: async () =>
							new Response(`${event}data: ${JSON.stringify(body)}\n\ndata: [DONE]\n\n`, {
								headers: { "content-type": "text/event-stream" },
							}),
					},
				).result();
				if (event || body.error) {
					assert.equal(result.stopReason, "error");
					assert.equal(result.errorMessage, value.message);
				} else assert.equal(result.errorMessage, "Stream ended without finish_reason");
			}
		const result = await stream(
			{ ...model, api: "openai-completions", baseUrl: "https://fixture.invalid/v1" },
			{ messages: [{ role: "user", content: "hello", timestamp: 1 }] },
			{
				apiKey: "fixture",
				maxTokens: 32,
				fetch: async () =>
					new Response(JSON.stringify({ error: { ...value, metadata: { raw: `\u001b[31m${"x".repeat(3000)}` } } }), {
						status: 429,
						headers: { "content-type": "application/json" },
					}),
			},
		).result();
		assert.equal(result.errorMessage, `429: ${value.message} (${value.code})`);
	});

	test(`${tree} Responses preserves structured bounds and unadmitted account guidance`, async () => {
		const { stream } = await import(new URL("../api/openai-responses.js", base));
		for (const trigger of [
			"subscription_sharing_usage_limit_exceeded",
			"subscription_sharing_workplace_individual_usage_limit_exceeded",
		]) {
			for (const admitted of [true, false]) {
				const value = inner("free_allowance_exhausted", `${trigger} ${"x".repeat(2000)}`);
				if (!admitted) value.type = "other_provider";
				const result = await stream(
					{
						id: "fixture",
						name: "fixture",
						provider: "fixture",
						api: "openai-responses",
						baseUrl: "https://fixture.invalid/v1",
						reasoning: false,
						input: ["text"],
						contextWindow: 4096,
						maxTokens: 32,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					},
					{ messages: [{ role: "user", content: "hello", timestamp: 1 }] },
					{
						apiKey: "fixture",
						maxTokens: 32,
						fetch: async () =>
							new Response(JSON.stringify({ error: value }), {
								status: 429,
								headers: { "content-type": "application/json" },
							}),
					},
				).result();
				assert.equal(result.stopReason, "error");
				if (admitted) {
					assert.ok(result.errorMessage.length <= 1800);
					assert.ok(result.errorMessage.endsWith(" (free_allowance_exhausted)"));
					assert.doesNotMatch(result.errorMessage, /\n|ChatGPT/);
				} else assert.match(result.errorMessage, /\n.*ChatGPT/);
			}
		}
	});

	test(`${tree} the interactive bug hint remains conditional for account errors`, async () => {
		const { InteractiveMode } = await import(
			new URL(`${tree}@earendil-works/pi-coding-agent/dist/modes/interactive/interactive-mode.js`, import.meta.url)
		);
		for (const [status, code, transient] of cases) {
			let hints = 0;
			const host = {
				maybeShowInstallChangeWarning: () => false,
				suggestBugReport: () => {
					hints++;
				},
			};
			InteractiveMode.prototype.maybeSuggestBugReport.call(host, failed(sdk(status, inner(code))));
			assert.equal(hints, transient ? 0 : 1);
		}
	});

	test(`${tree} compaction uses the same classifier without changing its budget`, async () => {
		const { completeSummarization } = await import(
			new URL(`${tree}@earendil-works/pi-coding-agent/dist/core/compaction/compaction.js`, import.meta.url)
		);
		for (const [status, code, transient] of cases) {
			let calls = 0;
			const result = await completeSummarization(
				{},
				{},
				{ apiKey: "fixture", sessionId: "fixture-session" },
				async (_model, _context, options) => {
					assert.equal(options.sessionId, "fixture-session");
					assert.equal(options.cacheRetention, "none");
					calls++;
					return { result: async () => failed(sdk(status, inner(code))) };
				},
				{ enabled: true, maxRetries: 2, baseDelayMs: 0 },
			);
			assert.equal(calls, transient ? 3 : 1);
			assert.ok(result.errorMessage.endsWith(` (${code})`));
		}
	});

	test(`${tree} funding transport retries remain controlled by options and headers`, async () => {
		for (const maxRetries of [0, 1])
			for (const header of [undefined, "true", "false"]) {
				const headers = new Headers({ "retry-after-ms": "0" });
				if (header !== undefined) headers.set("x-should-retry", header);
				const error = sdk(429, inner("free_allowance_exhausted"), headers);
				let attempts = 0;
				await assert.rejects(
					retryProviderRequest(
						async () => {
							attempts++;
							throw error;
						},
						{ maxRetries },
					),
					(caught) => caught === error,
				);
				assert.equal(attempts, maxRetries === 1 && header !== "false" ? 2 : 1);
			}
	});
}
