import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { type FlowIngress, forwardIngress } from "./flow-control/forward-ingress.js";

/** Read shell activity from the attached host without changing queue or dispatch ownership. */
export function createScrollbackSessionObserver() {
	let current: AgentSession | undefined;
	return {
		isShellBusy: () => current?.isBashRunning ?? false,
		wrap(delegate?: FlowIngress): FlowIngress {
			let attached: AgentSession | undefined;
			return {
				...forwardIngress(delegate),
				async attach(session) {
					await delegate?.attach?.(session);
					attached = session;
					current = session;
				},
				async dispose() {
					if (current === attached) current = undefined;
					attached = undefined;
					await delegate?.dispose?.();
				},
			};
		},
	};
}
