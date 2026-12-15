import { join } from "node:path";
import {
	createAgentSession,
	createExtensionRuntime,
	defineTool,
	ModelRuntime,
	type ResourceLoader,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { JouzuPaths } from "../paths.js";
import type { Inspection } from "./inspect.js";
import { turnJobs } from "./jobs.js";
import { permissions } from "./permissions.js";
import type { Restricted } from "./restricted.js";

// No discovery: a project extension can run host code before a tool-call hook exists.
function isolatedResources(): ResourceLoader {
	const runtime = createExtensionRuntime();
	return {
		getExtensions: () => ({ extensions: [], errors: [], runtime }),
		getSkills: () => ({ skills: [], diagnostics: [] }),
		getPrompts: () => ({ prompts: [], diagnostics: [] }),
		getThemes: () => ({ themes: [], diagnostics: [] }),
		getAgentsFiles: () => ({ agentsFiles: [] }),
		getSystemPrompt: () => undefined,
		getSystemPromptSource: () => undefined,
		getAppendSystemPrompt: () => [],
		getAppendSystemPromptSources: () => [],
		async extendResources() {
			throw new Error("SANDBOX_RESOURCES_DISABLED");
		},
		async reload() {},
	};
}
export async function sandboxSession(
	view: Inspection | Restricted,
	paths: JouzuPaths,
	selection?: string,
	access: ReturnType<typeof permissions> = permissions(view, paths),
) {
	const tools: import("@earendil-works/pi-coding-agent").ToolDefinition[] = [
		{
			name: "inspect_read",
			description: "Read a workspace or explicitly granted text file up to 4 MiB.",
			run: access.read,
		},
		{
			name: "inspect_list",
			description: "List up to 500 workspace entries. Use . for the root.",
			run: async (path: string) => JSON.stringify(await view.list(path)),
		},
	].map(({ name, description, run }) =>
		defineTool({
			name,
			label: name,
			description,
			promptSnippet: description,
			parameters: Type.Object({ path: Type.String() }),
			async execute(_id, { path }) {
				return {
					content: [
						{ type: "text" as const, text: await access.record(name, { path }, (attribute) => run(path, attribute)) },
					],
					details: undefined,
				};
			},
		}),
	);
	const jobs = "shell" in view ? turnJobs(view, access) : undefined;
	if (jobs) {
		const name = "workspace_job";
		tools.push(
			defineTool({
				name,
				label: name,
				description:
					"Start a background workspace_shell command in a separate filtered copy, then wait for its output or stop it by id. Up to two outstanding jobs. Collect results before ending the turn; remaining jobs are cancelled.",
				parameters: Type.Object({
					action: Type.Union([Type.Literal("start"), Type.Literal("wait"), Type.Literal("stop")]),
					command: Type.Optional(Type.String()),
					id: Type.Optional(Type.String()),
				}),
				async execute(_id, input, signal) {
					const result = await access.record(name, input, () => jobs.request(input, signal));
					return { content: [{ type: "text", text: JSON.stringify(result) }], details: undefined };
				},
			}),
		);
	}
	if ("shell" in view) {
		const stage = view.gitStage;
		const staging = "workspace_stage";
		if (stage)
			tools.push(
				defineTool({
					name: staging,
					label: staging,
					description:
						"Stage the entire tracked file using the full before and after blob IDs from workspace_diff. This changes the host index. Do not stage unrelated edits.",
					parameters: Type.Object({ path: Type.String(), before: Type.String(), after: Type.String() }),
					async execute(_id, input, signal) {
						return {
							content: [
								{
									type: "text",
									text: await access.record(staging, input, () => stage(input.path, input.before, input.after, signal)),
								},
							],
							details: undefined,
						};
					},
				}),
			);
		const diff = view.gitDiff;
		const review = "workspace_diff";
		if (diff)
			tools.push(
				defineTool({
					name: review,
					label: review,
					description: "Compare one existing tracked project file with its Git index entry. Use a literal file path.",
					parameters: Type.Object({ path: Type.String() }),
					async execute(_id, { path }, signal) {
						return {
							content: [{ type: "text", text: await access.record(review, { path }, () => diff(path, signal)) }],
							details: undefined,
						};
					},
				}),
			);
		const write = "workspace_write";
		const shell = "workspace_shell";
		tools.push(
			defineTool({
				name: write,
				label: write,
				description:
					"Create or replace a project text file, creating missing parent directories. Changes persist on the host.",
				parameters: Type.Object({ path: Type.String(), content: Type.String() }),
				async execute(_id, { path, content }) {
					await access.record(write, { path, content }, async () => {
						await view.write(path, content);
						return true;
					});
					return { content: [{ type: "text", text: JSON.stringify({ written: path }) }], details: undefined };
				},
			}),
			defineTool({
				name: shell,
				label: shell,
				description: `Run Bash in a fresh filtered copy of the project. Network: ${view.network}. Additional directory exclusions: ${JSON.stringify(view.omittedDirectories)}. Changes are discarded. Use workspace_write for persistent edits.`,
				parameters: Type.Object({ command: Type.String() }),
				async execute(_id, { command }, signal) {
					return {
						content: [
							{ type: "text", text: await access.record(shell, { command }, () => view.shell(command, signal)) },
						],
						details: undefined,
					};
				},
			}),
		);
	}
	const modelRuntime = await ModelRuntime.create({
		authPath: join(paths.agentDir, "auth.json"),
		modelsPath: join(paths.agentDir, "models.json"),
	});
	const split = selection?.indexOf("/") ?? -1;
	const model =
		selection && split > 0 ? modelRuntime.getModel(selection.slice(0, split), selection.slice(split + 1)) : undefined;
	if (selection && !model) throw new Error("SANDBOX_UNKNOWN_MODEL");
	const names = tools.map((tool) => tool.name);
	const { session } = await createAgentSession({
		cwd: view.root,
		agentDir: paths.agentDir,
		modelRuntime,
		model,
		resourceLoader: isolatedResources(),
		settingsManager: SettingsManager.inMemory(),
		sessionManager: SessionManager.inMemory(view.root),
		tools: names,
		customTools: tools,
	});
	const matches = (actual: string[]) => actual.length === names.length && names.every((name) => actual.includes(name));
	if (!matches(session.getActiveToolNames()) || !matches(session.getCallableToolNames())) {
		await session.dispose();
		throw new Error("SANDBOX_TOOL_MISMATCH");
	}
	if (jobs)
		session.agent.subscribe(async (event) => {
			if (event.type === "agent_end") await jobs.finish();
		});
	return session;
}
