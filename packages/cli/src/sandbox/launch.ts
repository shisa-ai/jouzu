import type { JouzuPaths } from "../paths.js";
import { configurePiProcess } from "../runtime.js";
import { openInspection } from "./inspect.js";

export async function runSandbox(profile: string, args: string[], paths: JouzuPaths) {
	if (profile !== "inspect" && profile !== "restricted")
		throw new Error("SANDBOX_UNKNOWN_PROFILE: JOUZU_SANDBOX=inspect | restricted | off");
	const status = args.length === 1 && args[0] === "--sandbox-status";
	const selection = args[0] === "--model" ? args[1] : undefined;
	const request = selection ? args.slice(2) : args;
	if (!status && (!selection || request.length !== 2 || !["-p", "--print"].includes(request[0]) || !request[1].trim()))
		throw new Error('SANDBOX_USAGE: jz --sandbox-status | jz --model provider/id -p "prompt"');
	const open = profile === "inspect" ? openInspection : (await import("./restricted.js")).openRestricted;
	const view = await open(process.cwd(), paths);
	try {
		if (status) {
			console.log(
				JSON.stringify({
					profile,
					root: view.root,
					backend: profile === "inspect" ? "linux-dirfd" : "linux-bubblewrap",
					shell: profile === "restricted",
					writes: profile === "restricted" ? "workspace_write" : "none",
					network: false,
					provider: "host",
					extensions: false,
				}),
			);
			return;
		}
		configurePiProcess(paths);
		const { sandboxSession } = await import("./pi.js");
		const session = await sandboxSession(view, paths, selection);
		try {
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
