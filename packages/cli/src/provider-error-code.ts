import type { AssistantMessageDiagnostic } from "@earendil-works/pi-ai";

/**
 * The code a provider adapter recorded for a recognized inference error, next to the display text.
 * Session data: diagnostics details are untyped JSON.
 */
export function providerErrorCode(message: { diagnostics?: AssistantMessageDiagnostic[] }): string | undefined {
	const code = message.diagnostics?.find(({ type }) => type === "structured_provider_error")?.details?.errorCode;
	return typeof code === "string" ? code : undefined;
}
