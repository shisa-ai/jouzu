import { setTimeout as sleep } from "node:timers/promises";

export function retryHintMs(headers: Record<string, string>, now = Date.now()): number {
	const ms = headers["retry-after-ms"]?.trim();
	if (ms && /^\d+(?:\.\d+)?$/.test(ms)) return Math.ceil(Number(ms));
	const value = headers["retry-after"]?.trim();
	if (!value) return 0;
	if (/^\d+(?:\.\d+)?$/.test(value)) return Math.ceil(Number(value) * 1000);
	return Math.max(0, Date.parse(value) - now || 0);
}

/** A later 429 can extend the gate while an earlier retry is sleeping. */
export class ChildCooldown {
	private until = 0;
	defer(until: number): void {
		this.until = Math.max(this.until, until);
	}
	async wait(signal: AbortSignal): Promise<void> {
		while (Date.now() < this.until) await sleep(this.until - Date.now(), undefined, { signal });
	}
}
