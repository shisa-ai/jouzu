import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import {
	createExtensionRuntime,
	loadExtensions,
} from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js";
import { inspectReleaseExtensions } from "../dist/release-extensions.js";

const json = (value) => JSON.parse(JSON.stringify(value ?? null));
const sorted = (entries) => [...entries].sort(([left], [right]) => left.localeCompare(right));

/** What an extension registers with Pi, without the file path it was loaded from. */
function registeredSurface(extension) {
	return {
		tools: sorted(extension.tools).map(([name, { definition }]) => ({
			name,
			keys: Object.keys(definition).sort(),
			label: definition.label,
			description: definition.description,
			promptSnippet: definition.promptSnippet,
			promptGuidelines: json(definition.promptGuidelines),
			parameters: json(definition.parameters),
		})),
		commands: sorted(extension.commands).map(([name, command]) => ({
			name,
			keys: Object.keys(command).sort(),
			description: command.description,
		})),
		flags: sorted(extension.flags).map(([name, flag]) => ({ name, ...json({ ...flag, sourceInfo: undefined }) })),
		shortcuts: sorted(extension.shortcuts).map(([key, shortcut]) => ({ key, description: shortcut.description })),
		handlers: Object.fromEntries(sorted(extension.handlers).map(([event, handlers]) => [event, handlers.length])),
		messageRenderers: [...extension.messageRenderers.keys()].sort(),
		entryRenderers: [...extension.entryRenderers.keys()].sort(),
	};
}

test("bundled TypeScript release extensions match source plus the explicit workflow setup contract", async () => {
	const root = mkdtempSync(join(tmpdir(), "jouzu-release-bundles-"));
	const previous = {
		cwd: process.cwd(),
		agentDir: process.env.PI_CODING_AGENT_DIR,
		stateDir: process.env.JOUZU_RUNTIME_STATE_DIR,
		tasks: process.env.PI_TASKS,
		vcc: process.env.PI_VCC_CONFIG_PATH,
	};
	try {
		process.chdir(root);
		process.env.PI_CODING_AGENT_DIR = join(root, "agent");
		process.env.JOUZU_RUNTIME_STATE_DIR = join(root, "state");
		process.env.PI_TASKS = "off";
		process.env.PI_VCC_CONFIG_PATH = join(root, "pi-vcc-config.json");
		mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
		writeFileSync(process.env.PI_VCC_CONFIG_PATH, JSON.stringify({ debug: false }));

		const status = inspectReleaseExtensions();
		assert.deepEqual(status.errors, []);
		const bundles = status.resolvedExtensions.filter((entry) => entry.path.endsWith(".jouzu.mts"));
		assert.equal(bundles.length, 6);
		for (const entry of bundles) {
			const source = entry.path.replace(/\.jouzu\.mts$/u, ".ts");
			const [fromSource, fromBundle] = await Promise.all(
				[source, entry.path].map((path) => loadExtensions([path], root, createEventBus(), createExtensionRuntime())),
			);
			assert.deepEqual(fromSource.errors, [], source);
			assert.deepEqual(fromBundle.errors, [], entry.path);
			assert.equal(fromBundle.extensions.length, 1, entry.path);
			const expected = registeredSurface(fromSource.extensions[0]);
			if (entry.packageName === "pi-multiloop") {
				// The release adapter binds one setup ID to a user-approved proposal. Pin the
				// exact additions independently of the transformation used in the build.
				for (const event of ["input", "message_end", "session_start", "session_shutdown", "session_tree"])
					expected.handlers[event]++;
				const start = expected.tools.find((tool) => tool.name === "multiloop_start");
				assert.equal(Object.hasOwn(start.parameters.properties, "workflowSetup"), false);
				start.parameters.properties.workflowSetup = {
					type: "string",
					description: "Only for a workflow proposal: copy its setup ID after user approval.",
				};
			}
			assert.deepEqual(
				registeredSurface(fromBundle.extensions[0]),
				expected,
				`${entry.packageName}: the bundle registers a different surface than ${source}`,
			);
		}
	} finally {
		process.chdir(previous.cwd);
		for (const [key, value] of [
			["PI_CODING_AGENT_DIR", previous.agentDir],
			["JOUZU_RUNTIME_STATE_DIR", previous.stateDir],
			["PI_TASKS", previous.tasks],
			["PI_VCC_CONFIG_PATH", previous.vcc],
		]) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(root, { recursive: true, force: true });
	}
});
