/** How often the main agent stops to ask about files outside the project. */
export const approvalModes = ["ask", "auto-read", "auto", "deny"] as const;
export type ApprovalMode = (typeof approvalModes)[number];
/** Listing a directory is a read. Writing covers reading, so one answer is enough for an edit. */
export type Access = "read" | "write";

export function isApprovalMode(value: unknown): value is ApprovalMode {
	return approvalModes.some((mode) => mode === value);
}

/** The environment decides one launch. Otherwise a project starts in the mode it was left in. */
export function startingApprovalMode(saved?: ApprovalMode, value = process.env.JOUZU_SANDBOX_APPROVAL): ApprovalMode {
	if (value === undefined) return saved ?? "auto-read";
	if (!isApprovalMode(value)) throw new Error("SANDBOX_INVALID_APPROVAL: ask | auto-read | auto | deny");
	return value;
}

const byAccess: readonly ApprovalMode[] = ["deny", "ask", "auto-read", "auto"];

/** Whichever mode allows less without asking. */
export function stricter<Mode extends ApprovalMode>(left: Mode, right: Mode): Mode {
	return byAccess.indexOf(left) < byAccess.indexOf(right) ? left : right;
}

export function modeAllows(mode: ApprovalMode, access: Access) {
	return mode === "auto" || (mode === "auto-read" && access === "read");
}
