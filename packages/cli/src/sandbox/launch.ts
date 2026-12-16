import { CatalogMessageId, catalogText } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import { loadMetadata } from "../metadata.js";
import type { JouzuPaths } from "../paths.js";
import { configurePiProcess } from "../runtime.js";
import { type Inspection, openInspection } from "./inspect.js";
import type { NativeCommand } from "./native-command.js";
import { permissions } from "./permissions.js";
import { openProject, type Project } from "./project.js";
import type { Restricted } from "./restricted.js";

function inputRoots(view: Inspection | Restricted) {
	return "readRoots" in view ? { shared: view.shared?.root, readRoots: view.readRoots.map((input) => input.root) } : {};
}

export async function runSandbox(profile: string, args: string[], paths: JouzuPaths, catalog: CatalogBundle) {
	if (profile !== "inspect" && profile !== "restricted" && profile !== "workspace" && profile !== "project")
		throw new Error("SANDBOX_UNKNOWN_PROFILE: JOUZU_SANDBOX=inspect | restricted | workspace | project | off");
	const native = process.platform === "win32" || process.platform === "darwin";
	if (process.platform !== "linux" && (!native || profile === "workspace"))
		throw new Error(`SANDBOX_BACKEND_UNAVAILABLE: ${catalogText(catalog, CatalogMessageId.sandboxLinux)}`);
	const status = args.length === 1 && args[0] === "--sandbox-status";
	const save = args.length === 3 && args[0] === "--sandbox-grant-read" && ["project", "global"].includes(args[1]);
	const revoke = args.length === 2 && args[0] === "--sandbox-revoke";
	const temporary = args[0] === "--sandbox-read" && ["once", "session"].includes(args[1]);
	const invocation = temporary ? args.slice(3) : args;
	const selection = invocation[0] === "--model" ? invocation[1] : undefined;
	const request = selection ? invocation.slice(2) : invocation;
	const acp = !temporary && request.length === 1 && request[0] === "acp";
	const interactive = request.length === 1 && request[0] === "--interactive";
	if (interactive && (!process.stdin.isTTY || !process.stdout.isTTY || process.env.TERM === "dumb"))
		throw new Error("SANDBOX_TERMINAL_REQUIRED");
	if (native && profile !== "project" && (save || temporary || revoke || interactive || acp))
		throw new Error(
			'SANDBOX_PROJECT_ONLY: jz --sandbox-status | jz --model provider/id -p "prompt" | jz --model provider/id --mode rpc',
		);
	const rpc = request.length === 2 && request[0] === "--mode" && request[1] === "rpc";
	if (
		!status &&
		!save &&
		!revoke &&
		(!selection ||
			(!acp &&
				!interactive &&
				!rpc &&
				(request.length !== 2 || !["-p", "--print"].includes(request[0]) || !request[1].trim())))
	)
		throw new Error(
			'SANDBOX_USAGE: jz --sandbox-status | jz --model provider/id -p "prompt" | jz --model provider/id --mode rpc | jz --model provider/id --interactive | jz --model provider/id acp',
		);
	// Removing authority only needs the pinned project identity, not a functioning command backend.
	if (revoke) {
		const project = await openInspection(process.cwd(), paths);
		try {
			permissions(
				profile === "project" ? { ...project, projectMode: true, lifetime: new AbortController().signal } : project,
				paths,
				Date.now,
				"off",
			).revoke(args[1], profile);
			console.log(JSON.stringify({ revoked: args[1] }));
		} finally {
			await project.close();
		}
		return;
	}
	const view: Inspection | Restricted | NativeCommand | Project =
		profile === "project"
			? await openProject(process.cwd(), paths)
			: profile === "inspect"
				? await openInspection(process.cwd(), paths)
				: native
					? await (await import("./native-command.js")).openNativeCommand(process.cwd(), paths)
					: await (await import("./restricted.js")).openRestricted(process.cwd(), paths, profile);
	try {
		const access = permissions(view, paths);
		const expected = process.env.JOUZU_SANDBOX_EXPECTED_POLICY;
		if (expected !== undefined && expected !== access.policy) throw new Error("SANDBOX_POLICY_CHANGED");
		if (acp && selection) {
			const { runAcpServer } = await import("../acp.js");
			await runAcpServer({
				executable: process.execPath,
				args: [process.argv[1], "--model", selection],
				sessionDir: paths.sessionDir,
				sandboxRoot: view.root,
				env: { ...process.env, JOUZU_SANDBOX: profile, JOUZU_SANDBOX_EXPECTED_POLICY: access.policy },
				catalog,
				version: loadMetadata().jouzuVersion,
			});
			return;
		}
		if (save) {
			console.log(JSON.stringify(await access.grant(args[1], args[2])));
			return;
		}
		if (temporary) await access.grant(args[1], args[2]);
		if (status) {
			console.log(
				JSON.stringify({
					profile,
					policy: access.policy,
					reviewer: access.reviewer,
					tools: access.tools,
					reviewerTools: access.reviewerTools,
					grants: access.rules(),
					root: view.root,
					...inputRoots(view),
					backend: access.backend,
					shell: profile !== "inspect",
					limits: "limits" in view ? view.limits : undefined,
					...("omittedDirectories" in view ? { omittedDirectories: view.omittedDirectories } : {}),
					writes: profile === "project" || "write" in view ? "workspace_write" : "none",
					targetedEdits: profile === "project" || "edit" in view,
					...(profile === "project" ? { externalAccess: "ask-interactive-only", shellGrants: false } : {}),
					...("interpreter" in view ? { interpreter: view.interpreter, inputs: "explicit-files" } : {}),
					network: "network" in view && view.network !== "off" ? view.network : false,
					hosts: "hosts" in view ? view.hosts : undefined,
					git: "git" in view ? view.git : "off",
					...("commitIdentity" in view && view.commitIdentity ? { commitIdentity: view.commitIdentity } : {}),
					mcp: "mcpDigest" in view && view.mcpDigest ? { commandDigest: view.mcpDigest } : false,
					provider: "host",
					extensions: false,
				}),
			);
			return;
		}
		configurePiProcess(paths);
		const { sandboxSession } = await import("./pi.js");
		const session = await sandboxSession(view, paths, selection, access);
		try {
			if (interactive) {
				const { sandboxTerminal } = await import("./terminal.js");
				await sandboxTerminal(session, access, catalog, profile, "network" in view ? String(view.network) : "off");
				return;
			}
			if (rpc) {
				const { sandboxRpc } = await import("./rpc.js");
				await sandboxRpc(session);
				return;
			}
			await session.prompt(request[1], { expandPromptTemplates: false });
			const last = session.state.messages.at(-1);
			if (last?.role !== "assistant" || last.stopReason !== "stop") throw new Error("SANDBOX_INCOMPLETE_RESPONSE");
			for (const part of last.content) if (part.type === "text") console.log(part.text);
		} finally {
			await session.dispose();
		}
	} finally {
		await view.close();
	}
}
