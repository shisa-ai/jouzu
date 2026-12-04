import assert from "node:assert/strict";

/**
 * Wait for a state the host reaches asynchronously, and fail with `message` if it is not reached.
 *
 * The deadline is wall time rather than a number of polls: a loaded runner can take seconds to get
 * there, while a passing run returns as soon as the state holds.
 */
export async function until(predicate, message, timeoutMs = 30_000) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (await predicate()) return;
		if (Date.now() >= deadline) assert.fail(message);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}
