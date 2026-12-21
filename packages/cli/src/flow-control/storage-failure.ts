/**
 * Recognize local filesystem failures on flow storage operations.
 *
 * Disk exhaustion is not a transient provider fault: pausing automated work avoids a retry loop
 * while the user frees space, and the pause reason tells `/flow` what happened. The error chain is
 * inspected because Node wraps filesystem failures in some callers.
 */

const STORAGE_FAILURE_CODES = new Set(["ENOSPC", "EDQUOT", "EROFS", "EIO", "EMFILE", "ENFILE", "EACCES", "EPERM"]);
const STORAGE_FAILURE_TEXT =
	/\b(?:ENOSPC|EDQUOT|EROFS|EIO|EMFILE|ENFILE|EACCES|EPERM)\b|no space left on device|disk quota exceeded|read-only file system/i;

function messageText(value: unknown): string | undefined {
	if (typeof value === "string") return value;
	if (value instanceof Error) return value.message;
	if (typeof value === "object" && value !== null && "message" in value && typeof value.message === "string")
		return value.message;
	return undefined;
}

function codeOf(value: unknown): string | undefined {
	if (typeof value !== "object" || value === null || !("code" in value)) return undefined;
	return typeof value.code === "string" ? value.code : undefined;
}

/** Bounded diagnostic detail for a local storage failure, or undefined for any other error. */
export function storageFailureDetail(error: unknown): string | undefined {
	const seen = new Set<unknown>();
	let current: unknown = error;
	for (let depth = 0; depth < 8 && current !== undefined && current !== null && !seen.has(current); depth++) {
		seen.add(current);
		const code = codeOf(current);
		const text = messageText(current);
		if (code && STORAGE_FAILURE_CODES.has(code)) return text || code;
		if (text && STORAGE_FAILURE_TEXT.test(text)) return text;
		current = typeof current === "object" && current !== null && "cause" in current ? current.cause : undefined;
	}
	return undefined;
}

export function isStorageFailure(error: unknown): boolean {
	return storageFailureDetail(error) !== undefined;
}
