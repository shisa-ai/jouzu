import { registerHooks } from "node:module";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { StdioTransport } from "@earendil-works/pi-mcp";
import { createCuaAttachment as attach } from "../../dist/cua-driver-adapter.js";

// Only replace the native installation and transport in the RPC child. Leave Pi, trust,
// approval, registration, tool discovery and status delivery on their production paths.
export function createCuaAttachment(options) {
	return attach({
		...options,
		platform: "darwin",
		inspect: () => ({ status: "ready", directory: options.stateDir }),
		install: async () => options.stateDir,
		launch: () =>
			new StdioTransport({
				command: process.execPath,
				args: [fileURLToPath(import.meta.url), "serve"],
				inheritEnv: false,
			}),
	});
}

if (process.argv[2] === "serve") {
	for await (const line of createInterface({ input: process.stdin })) {
		const { id, method, params } = JSON.parse(line);
		if (id === undefined) continue;
		let result = {};
		if (method === "initialize") {
			result = {
				protocolVersion: "2025-06-18",
				capabilities: { tools: {} },
				serverInfo: { name: "fixture", version: "1" },
			};
		} else if (method === "tools/list") {
			result = {
				tools: ["check_permissions", "click"].map((name) => ({
					name,
					description: "fixture desktop",
					inputSchema: { type: "object", properties: {} },
				})),
			};
		} else if (method === "tools/call") {
			const structuredContent =
				params.name === "check_permissions" ? { accessibility: true, screen_recording: false } : { effect: "partial" };
			result = { content: [{ type: "text", text: "fixture result" }], structuredContent };
		}
		process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
	}
} else {
	registerHooks({
		resolve(specifier, context, next) {
			if (specifier === "./cua-driver-adapter.js" && context.parentURL?.endsWith("/dist/main-cli.js")) {
				return { shortCircuit: true, url: import.meta.url };
			}
			return next(specifier, context);
		},
	});
}
