import { McpClient, type McpPipe, type McpPipeHandlers, PipeTransport } from "@earendil-works/pi-mcp";

export interface ServerPipe extends McpPipeHandlers {
	ready(pipe: McpPipe): void;
}
export interface McpAction {
	action: string;
	name?: string;
	arguments?: Record<string, unknown>;
}

// Each request owns its process. Never run a host-side configuration loader or register server tools.
export async function requestMcp(input: McpAction, signal: AbortSignal, start: (pipe: ServerPipe) => Promise<string>) {
	const { action, name, arguments: args } = input;
	if (action === "list" ? name !== undefined || args !== undefined : action !== "call" || !name?.trim())
		throw new Error("SANDBOX_MCP_INVALID");
	if (Buffer.byteLength(JSON.stringify(input)) > 65536) throw new Error("SANDBOX_MCP_INVALID");
	let processDone: Promise<void> | undefined;
	let failure: unknown;
	const transport = new PipeTransport({
		closeTimeoutMs: 250,
		maxMessageBytes: 1024 * 1024,
		open: (handlers) =>
			new Promise<McpPipe>((ready, reject) => {
				processDone = start({ ...handlers, ready }).then(
					() => {},
					(error) => {
						failure = error;
						reject(error);
					},
				);
			}),
	});
	const client = new McpClient({ name: "jouzu", version: "1", connectTimeoutMs: 10000, requestTimeoutMs: 90000 });
	let text: string | undefined;
	try {
		await client.connect(transport);
		const result =
			name === undefined ? await client.listTools({ signal }) : await client.callTool(name, args ?? {}, { signal });
		text = JSON.stringify(result);
	} catch {
		// Do not forward server errors or diagnostic output to the model.
	} finally {
		await client.close();
		await processDone;
	}
	if (signal.aborted) throw new Error("SANDBOX_CANCELLED");
	if (
		failure instanceof Error &&
		["SANDBOX_OUTPUT_LIMIT", "SANDBOX_TIMEOUT", "SANDBOX_BACKEND_UNAVAILABLE"].includes(failure.message)
	)
		throw failure;
	if (text === undefined || (failure && !(failure instanceof Error && failure.message === "SANDBOX_MCP_CLOSED")))
		throw new Error("SANDBOX_MCP_FAILED");
	if (Buffer.byteLength(text) > 1024 * 1024) throw new Error("SANDBOX_OUTPUT_LIMIT");
	return text;
}
