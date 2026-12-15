import { once } from "node:events";
import type { AgentSession, RpcResponse } from "@earendil-works/pi-coding-agent";

// Split only on LF. Other Unicode line separators are valid inside JSON strings.
async function* frames(input: AsyncIterable<Buffer>) {
	let pending = "";
	const decoder = new TextDecoder("utf-8", { fatal: true });
	for await (const chunk of input) {
		const parts = decoder.decode(chunk, { stream: true }).split("\n");
		for (const [i, part] of parts.entries()) {
			pending += part;
			if (pending.length > 1024 * 1024) throw new Error("SANDBOX_RPC_FRAME_LIMIT");
			if (i < parts.length - 1) {
				if (pending.trim()) yield pending;
				pending = "";
			}
		}
	}
	pending += decoder.decode();
	if (pending.trim()) yield pending;
}

// Dispatch only explicitly supported SDK calls. Never forward arbitrary commands to the host RPC router.
export async function sandboxRpc(
	session: AgentSession,
	input: AsyncIterable<Buffer> = process.stdin,
	output: NodeJS.WritableStream = process.stdout,
) {
	let running: Promise<void> | undefined;
	let drain: Promise<void> | undefined;
	const send = (value: unknown) => {
		if (!output.write(`${JSON.stringify(value)}\n`) && !drain)
			drain = once(output, "drain").then(() => {
				drain = undefined;
			});
	};
	const unsubscribePressure = session.agent.subscribe(async () => {
		await drain;
	});
	const respond = (response: RpcResponse) => send(response);
	const unsubscribe = session.subscribe((event) => {
		switch (event.type) {
			case "agent_start":
			case "agent_end":
			case "agent_settled":
			case "message_end":
			case "tool_execution_start":
			case "tool_execution_end":
				send(event);
		}
	});
	try {
		for await (const frame of frames(input)) {
			await drain;
			let request: Record<string, unknown> = {};
			try {
				const parsed = JSON.parse(frame);
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) request = parsed;
			} catch {
				/* Report invalid frames without echoing the input. */
			}
			const id = typeof request.id === "string" ? request.id : undefined;
			const command = typeof request.type === "string" ? request.type : "unknown";
			const fail = (error: string) => respond({ type: "response", id, command, success: false, error });
			if (
				(request.id !== undefined && typeof request.id !== "string") ||
				Object.keys(request).some(
					(key) => key !== "id" && key !== "type" && !(command === "prompt" && key === "message"),
				)
			) {
				fail("SANDBOX_RPC_INVALID");
				continue;
			}
			switch (command) {
				case "prompt": {
					if (running) {
						fail("SANDBOX_RPC_BUSY");
						break;
					}
					if (typeof request.message !== "string" || !request.message.trim()) {
						fail("SANDBOX_RPC_INVALID");
						break;
					}
					let accepted = false;
					running = session
						.prompt(request.message, {
							source: "rpc",
							expandPromptTemplates: false,
							preflightResult(disposition) {
								accepted = true;
								respond({ id, type: "response", command: "prompt", success: true, data: { disposition } });
							},
						})
						.catch(() => {
							if (accepted) send({ type: "sandbox_error", id, error: "SANDBOX_INCOMPLETE_RESPONSE" });
						})
						.finally(() => {
							running = undefined;
							if (!accepted) fail("SANDBOX_RPC_PROMPT_FAILED");
						});
					break;
				}
				case "abort":
					await session.abort();
					await running;
					respond({ id, type: "response", command, success: true });
					break;
				case "get_state":
					respond({
						id,
						type: "response",
						command,
						success: true,
						data: {
							sessionId: session.sessionId,
							thinkingLevel: session.thinkingLevel,
							isStreaming: session.isStreaming,
							isCompacting: session.isCompacting,
							steeringMode: session.steeringMode,
							followUpMode: session.followUpMode,
							autoCompactionEnabled: session.autoCompactionEnabled,
							messageCount: session.messages.length,
							pendingMessageCount: 0,
						},
					});
					break;
				case "get_messages":
					respond({ id, type: "response", command, success: true, data: { messages: session.messages } });
					break;
				default:
					fail("SANDBOX_RPC_DENIED");
			}
		}
		await running;
		await drain;
	} finally {
		unsubscribePressure();
		unsubscribe();
		if (running) {
			await session.abort();
			await running;
		}
	}
}
