import type {
	ExtensionAPI,
	InlineExtension,
	LoadedMcpConfig,
	McpServerConfig,
	McpTransportFactory,
} from "@earendil-works/pi-coding-agent";

/** Keep script-oriented configurations discoverable through direct tool calls. */
export function deferredMcpConfig(config: McpServerConfig): McpServerConfig {
	return {
		...config,
		exposure: !config.exposure || config.exposure === "codemode" ? "deferred" : config.exposure,
		...(config.toolExposure
			? {
					toolExposure: Object.fromEntries(
						Object.entries(config.toolExposure).map(([name, exposure]) => [
							name,
							exposure === "codemode" ? "deferred" : exposure,
						]),
					),
				}
			: {}),
	};
}

/** Use Pi's MCP client and configuration loader without changing saved server settings. */
export function createDeferredMcpExtension(
	attach?: (
		pi: ExtensionAPI,
		configured: () => string[],
	) => (...args: Parameters<McpTransportFactory>) => ReturnType<McpTransportFactory> | undefined,
): InlineExtension {
	return {
		name: "mcp",
		builtin: true,
		replaceable: true,
		async factory(pi) {
			const { createMcpExtension, createToolSearchExtension, getAgentDir } = await import(
				"@earendil-works/pi-coding-agent"
			);
			// The exact Pi pin exports the extension factory, but not its configuration loader.
			const { loadMcpConfig } = (await import(
				new URL("./extensions/mcp/config.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href
			)) as {
				loadMcpConfig(options: { agentDir: string; cwd: string; projectTrusted: boolean }): LoadedMcpConfig;
			};
			// Check after all factories have registered, before MCP activates discovery. Pi's
			// tool filters still apply, and an installed search provider keeps ownership.
			pi.on("session_start", async () => {
				if (!pi.getAllTools().some((tool) => tool.name === "tool_search")) {
					await createToolSearchExtension()(pi);
				}
			});
			let names: string[] = [];
			const managed = attach?.(pi, () => names);
			const runtime = managed
				? ((await import(
						new URL("./extensions/mcp/runtime.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href
					)) as { createDefaultTransport: McpTransportFactory })
				: undefined;
			return createMcpExtension({
				...(managed && runtime
					? { createTransport: (...args) => managed(...args) ?? runtime.createDefaultTransport(...args) }
					: {}),
				loadConfig: (ctx) => {
					const loaded = loadMcpConfig({
						agentDir: getAgentDir(),
						cwd: ctx.cwd,
						projectTrusted: ctx.isProjectTrusted(),
					});
					names = loaded.servers.map((entry) => entry.name);
					return {
						...loaded,
						autoEnableCodemode: false,
						servers: loaded.servers.map((entry) => ({ ...entry, config: deferredMcpConfig(entry.config) })),
					};
				},
			})({
				...pi,
				getMcpServers: () => pi.getMcpServers().map((entry) => ({ ...entry, config: deferredMcpConfig(entry.config) })),
			});
		},
	};
}
