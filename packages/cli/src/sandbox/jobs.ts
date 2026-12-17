import { randomUUID } from "node:crypto";
import type { permissions } from "./permissions.js";
import type { Restricted } from "./restricted.js";

interface Job {
	controller: AbortController;
	result: Promise<{ id: string; state: string; output?: string; error?: string }>;
}
export interface JobRequest {
	action: string;
	command?: string;
	network?: "off";
	id?: string;
}

// Jobs only retain an operation on the current view, never a separate execution backend.
export function turnJobs(view: Restricted, access: ReturnType<typeof permissions>) {
	const jobs = new Map<string, Job>();
	async function request(input: JobRequest, signal?: AbortSignal) {
		const { action, command, id, network } = input;
		if (action === "start" && command?.trim() && id === undefined) {
			if (signal?.aborted) throw new Error("SANDBOX_CANCELLED");
			if (jobs.size >= 2) throw new Error("SANDBOX_JOB_LIMIT");
			const jobId = randomUUID();
			const controller = new AbortController();
			const lifetime = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
			const result = access
				.record("workspace_shell", { command, jobId, network }, () => view.shell(command, lifetime, network))
				.then(
					(output) => ({ id: jobId, state: "success", output }),
					(error) => {
						const reason =
							error instanceof Error && error.message.startsWith("SANDBOX_") ? error.message : "SANDBOX_JOB_FAILED";
						return { id: jobId, state: reason === "SANDBOX_CANCELLED" ? "cancelled" : "failed", error: reason };
					},
				);
			jobs.set(jobId, { controller, result });
			return { id: jobId, state: "started" };
		}
		if (!id || command !== undefined || network !== undefined || (action !== "wait" && action !== "stop"))
			throw new Error("SANDBOX_JOB_INVALID");
		const job = jobs.get(id);
		if (!job) throw new Error("SANDBOX_JOB_UNKNOWN");
		const cancel = () => job.controller.abort();
		if (action === "stop" || signal?.aborted) cancel();
		else signal?.addEventListener("abort", cancel, { once: true });
		try {
			return await job.result;
		} finally {
			signal?.removeEventListener("abort", cancel);
			jobs.delete(id);
		}
	}
	async function finish() {
		const pending = [...jobs.values()];
		jobs.clear();
		for (const job of pending) job.controller.abort();
		await Promise.all(pending.map((job) => job.result));
	}
	return { request, finish };
}
