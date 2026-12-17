/** How often the main agent stops to ask about files outside the project. */
export const approvalModes = ["ask", "auto-read", "auto", "deny"] as const;
export type ApprovalMode = (typeof approvalModes)[number];
/** Listing a directory is a read. Writing covers reading, so one answer is enough for an edit. */
export type Access = "read" | "write";

export function isApprovalMode(value: unknown): value is ApprovalMode {
	return approvalModes.some((mode) => mode === value);
}

export function startingApprovalMode(value = process.env.JOUZU_SANDBOX_APPROVAL): ApprovalMode {
	if (value === undefined) return "auto-read";
	if (!isApprovalMode(value)) throw new Error("SANDBOX_INVALID_APPROVAL: ask | auto-read | auto | deny");
	return value;
}

export function modeAllows(mode: ApprovalMode, access: Access) {
	return mode === "auto" || (mode === "auto-read" && access === "read");
}
