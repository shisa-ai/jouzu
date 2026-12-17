import type { CreateAgentSessionOptions } from "@earendil-works/pi-coding-agent";

export type FlowIngress = NonNullable<CreateAgentSessionOptions["flowIngress"]>;

/** Wrappers own attachment and disposal. Keep optional host capabilities absent unless supplied. */
export function forwardIngress(delegate?: FlowIngress): FlowIngress {
	return {
		version: 1,
		...(delegate?.registerUserInputAdapter
			? { registerUserInputAdapter: delegate.registerUserInputAdapter.bind(delegate) }
			: {}),
		...(delegate?.authorizeExternal ? { authorizeExternal: delegate.authorizeExternal.bind(delegate) } : {}),
		async settlePrint(signal) {
			await delegate?.settlePrint?.(signal);
		},
		async beforeBranchChange(previous) {
			await delegate?.beforeBranchChange?.(previous);
		},
		async branchChanged(next) {
			await delegate?.branchChanged?.(next);
		},
		async runCommand(submission, run) {
			if (delegate?.runCommand) await delegate.runCommand(submission, run);
			else await run();
		},
		async submit(submission, dispatch) {
			if (delegate) await delegate.submit(submission, dispatch);
			else await dispatch();
		},
	};
}
