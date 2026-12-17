import { CatalogMessageId, catalogText } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import type { JouzuPaths } from "../paths.js";
import { isMode } from "./saved.js";
import { Sandbox } from "./session.js";
import { shellLimits, shellProblem } from "./shell.js";

/** The sandbox this launch asked for, or undefined when it is off. Throws when it cannot be applied. */
export function openSandbox(paths: JouzuPaths, catalog: CatalogBundle, env = process.env): Sandbox | undefined {
	const setting = env.JOUZU_SANDBOX;
	if (setting === undefined || setting === "" || setting === "off") return undefined;
	const text = (id: CatalogMessageId, args?: Record<string, string>) => catalogText(catalog, id, args);
	if (setting !== "project") throw new Error(text(CatalogMessageId.sandboxUnknown, { value: setting }));
	const mode = env.JOUZU_SANDBOX_APPROVAL;
	if (mode !== undefined && !isMode(mode)) throw new Error(text(CatalogMessageId.sandboxUnknownMode, { value: mode }));
	const sandbox = Sandbox.open(process.cwd(), paths, mode);
	const limits = shellLimits(sandbox.snapshot().policy, paths.stateDir);
	const problem = limits && shellProblem(limits);
	if (problem === "missing") throw new Error(text(CatalogMessageId.sandboxMissing, { program: limits?.file ?? "" }));
	if (problem) throw new Error(text(CatalogMessageId.sandboxFailed, { reason: problem.failed }));
	return sandbox;
}
