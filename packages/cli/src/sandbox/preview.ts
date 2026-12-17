const limit = 65536;
const tooLarge = () => new Error("SANDBOX_PREVIEW_TOO_LARGE");

// Reject oversized edit inputs before requesting the original. The final hunk
// may include additional text between edits, known only after an authorized match.
export function checkEditBudget(edits: readonly { oldText: string; newText: string }[]) {
	let bytes = 0;
	for (const { oldText, newText } of edits) {
		bytes += Buffer.byteLength(oldText) + Buffer.byteLength(newText);
		if (bytes > limit) throw tooLarge();
	}
}

// One contiguous hunk keeps work linear even for repetitive input. Only complete,
// identical lines outside the hunk may be omitted. Keep CR and missing LF visible.
export function changePreview(before: string | null, after: string) {
	const old = before ?? "";
	let start = 0,
		line = 1;
	for (let i = 0; i < old.length && old[i] === after[i]; i++) {
		if (old[i] === "\n") {
			start = i + 1;
			line++;
		}
	}
	let suffix = 0;
	for (let i = 1; i <= Math.min(old.length, after.length) - start; i++) {
		if (old[old.length - i] !== after[after.length - i]) break;
		if (old[old.length - i] === "\n") suffix = i - 1;
	}
	const removed = old.slice(start, old.length - suffix);
	const added = after.slice(start, after.length - suffix);
	if (Buffer.byteLength(removed) + Buffer.byteLength(added) > limit) throw tooLarge();
	const rows: string[] = [];
	function append(text: string, prefix: string) {
		for (const match of text.matchAll(/[^\n]*\n|[^\n]+$/g)) {
			const raw = match[0];
			const body = JSON.stringify(raw.endsWith("\n") ? raw.slice(0, -1) : raw).slice(1, -1);
			rows.push(prefix + body);
			if (!raw.endsWith("\n")) rows.push("\\ No newline at end of file");
			if (rows.length > 1000) throw tooLarge();
		}
	}
	append(removed, "- ");
	append(added, "+ ");
	return [`--- ${before === null ? "/dev/null" : "before"}`, "+++ after", `@@ ${line} @@`, ...rows];
}
