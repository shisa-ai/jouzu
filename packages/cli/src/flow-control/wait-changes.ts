/** A queued change belongs to the subscription that was active at commit time. */
export class WaitChanges {
	private readonly listeners = new Set<{ changed(): void; onError(error: unknown): void }>();

	subscribe(changed: () => void, onError: (error: unknown) => void): () => void {
		const listener = { changed, onError };
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	notify(): void {
		for (const listener of this.listeners)
			queueMicrotask(() => {
				if (!this.listeners.has(listener)) return;
				try {
					listener.changed();
				} catch (error) {
					listener.onError(error);
				}
			});
	}

	clear(): void {
		this.listeners.clear();
	}
}
