import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { retainAutomaticWork } from "./automatic-work.js";
import { type MultiloopLane, multiloopWorkBinding } from "./multiloop-producer.js";
import type { PiFlowAttachment } from "./pi-attachment.js";
import type { PiSessionFlowIngress } from "./pi-session-ingress.js";
import { FlowLedgerError, type FlowScope } from "./receipt-ledger.js";
import { type FlowTask, taskWorkBinding } from "./task-producer.js";
import type { FlowWorkBinding } from "./wait-authority.js";

export type FleetOwner = FlowScope & { id: string; revision: number; binding?: FlowWorkBinding };
type FleetTarget = { task: string } | MultiloopLane;
interface FleetBinding {
	capture(target?: FleetTarget): Promise<FleetOwner>;
	check(owner: FleetOwner): "active" | "paused" | "cancelled";
	bind(owner: FleetOwner, id: string): Promise<void>;
}
const channel = "jouzu:fleet-wait-binding";
interface Request {
	sessionId: string;
	accept(binding: FleetBinding): void;
}

/** Resolve on every operation: the session may have switched branches or reopened. */
export function fleetBinding(events: ExtensionAPI["events"], sessionId: string): FleetBinding {
	function live() {
		const replies: FleetBinding[] = [];
		events.emit(channel, { sessionId, accept: (binding) => replies.push(binding) } satisfies Request);
		if (replies.length !== 1) throw new FlowLedgerError("stale", "Fleet requires one attached Flow control session.");
		return replies[0];
	}
	return {
		async capture(target) {
			return live().capture(target);
		},
		check(owner) {
			try {
				return live().check(owner);
			} catch {
				return "cancelled";
			}
		},
		async bind(owner, id) {
			return live().bind(structuredClone(owner), id);
		},
	};
}

export function attachFleetBinding(
	events: ExtensionAPI["events"],
	attachment: PiFlowAttachment,
	options: {
		ingress(): PiSessionFlowIngress;
		enabled(): boolean;
		tasks?(): FlowTask[];
	},
	register: FleetBinding["bind"],
) {
	const {
		waits,
		ledger: { scope },
	} = attachment;
	let attached = true;
	function branch() {
		if (!attached || !options.enabled()) throw new FlowLedgerError("stale", "Fleet requires Flow control to be on.");
		const branch = options.ingress().branch();
		if (branch.attachment !== attachment) throw new FlowLedgerError("stale", "Fleet branch changed.");
		return branch;
	}
	function resolve(target: FleetTarget) {
		if (!("task" in target)) return multiloopWorkBinding(target);
		const matches = options.tasks?.().filter((task) => task.taskId === target.task);
		if (matches?.length !== 1 || matches[0].state !== "active")
			throw new FlowLedgerError("identity", "Fleet requires one active task.");
		return taskWorkBinding(matches[0].key);
	}
	function check(owner: FleetOwner): ReturnType<FleetBinding["check"]> {
		branch();
		if (owner.sessionId !== scope.sessionId || owner.branchId !== scope.branchId) return "cancelled";
		if (owner.binding) {
			const work = waits.boundWork(owner.binding);
			if (!work || work.id !== owner.id) return "cancelled";
			if (work.lifecycle?.state === "paused") return "paused";
			if (work.owner === "tasks") {
				const task = options.tasks?.().find((task) => task.key === owner.binding?.key[0]);
				if (!task || task.state === "completed") return "cancelled";
				if (task.state !== "active") return "paused";
				if (work.producerRevision !== task.revision) return "cancelled";
			}
		}
		// Tool attribution may fall back to automatic work. Fleet must match both fields exactly.
		const current = waits.captureExecutionWork(owner.id);
		if (current.id !== owner.id || current.revision !== owner.revision) return "cancelled";
		return options.ingress().automatedPause?.() === undefined ? "active" : "paused";
	}
	function requireActive(owner: FleetOwner) {
		const status = check(owner);
		if (status !== "active") throw new FlowLedgerError("stale", `Fleet owner is ${status}.`);
	}
	const binding: FleetBinding = {
		async capture(target) {
			const { workContext } = branch();
			let owner: FleetOwner;
			if (target !== undefined) {
				const work = waits.boundWork(resolve(target));
				if (!work) throw new FlowLedgerError("identity", "Fleet target has no live work binding.");
				owner = { ...scope, id: work.id, revision: work.revision, binding: work.binding };
			} else {
				const current = workContext.current() ?? (await retainAutomaticWork(attachment));
				const work = (await waits.authoritySnapshot()).work.find((work) => work.id === current.id);
				if (!work) throw new FlowLedgerError("identity", "Fleet work is not registered.");
				owner = { ...scope, id: current.id, revision: current.revision, binding: work.binding };
			}
			requireActive(owner);
			return owner;
		},
		check,
		async bind(owner, id) {
			requireActive(owner);
			await register(owner, id);
			requireActive(owner);
		},
	};
	const unsubscribe = events.on(channel, (data) => {
		const request = data as Request;
		if (request.sessionId === scope.sessionId) request.accept(binding);
	});
	return () => {
		attached = false;
		unsubscribe();
	};
}
