import { type FlowIngress, forwardIngress } from "./flow-control/forward-ingress.js";
import { PiHostHooks } from "./flow-control/pi-host-hooks.js";

/** Order native and extension model choices after an in-flight first-use selection. */
export function wrapModelSelectionIngress(
	delegate: FlowIngress | undefined,
	selection: {
		enteringAutomaticSelection(): boolean;
		beforeSelection(): Promise<void>;
		/** Wait for an automatic selection without making a choice. */
		drain(): Promise<void>;
		automaticSelectionSignal?(): AbortSignal | undefined;
	},
): FlowIngress {
	const hooks = new PiHostHooks();
	return {
		...forwardIngress(delegate),
		async attach(session) {
			// Reject an aborted automatic choice before Pi mutates the selected model.
			if (selection.automaticSelectionSignal) {
				const runtime = session.modelRuntime;
				const checkAuth = runtime.checkAuth.bind(runtime);
				hooks.set(runtime, "checkAuth", async (provider, options) => {
					const signal = selection.automaticSelectionSignal?.();
					signal?.throwIfAborted();
					const result = await checkAuth(
						provider,
						signal
							? { ...options, signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal }
							: options,
					);
					signal?.throwIfAborted();
					return result;
				});
			}
			// Session-lifetime hooks must sit below the delegate's branch-owned hooks.
			const setModel = session.setModel.bind(session);
			hooks.set(session, "setModel", async (...args) => {
				// Exempt the automatic call's async context, never unrelated concurrent choices.
				if (!selection.enteringAutomaticSelection()) await selection.beforeSelection();
				return setModel(...args);
			});
			const cycleModel = session.cycleModel.bind(session);
			hooks.set(session, "cycleModel", async (...args) => {
				if (!selection.enteringAutomaticSelection()) await selection.beforeSelection();
				return cycleModel(...args);
			});
			try {
				await delegate?.attach?.(session);
			} catch (error) {
				hooks.close();
				throw error;
			}
		},
		async dispose() {
			try {
				// Ending a session is not a choice; the next session in this process starts undecided.
				await selection.drain();
			} finally {
				try {
					await delegate?.dispose?.();
				} finally {
					hooks.close();
				}
			}
		},
		async beforeBranchChange(previous) {
			await selection.beforeSelection();
			await delegate?.beforeBranchChange?.(previous);
		},
	};
}
