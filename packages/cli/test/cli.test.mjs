import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CATALOG_VERSION } from "../dist/locale-catalog.js";
import { formatDisplayVersion, parseBuildInfo } from "../dist/metadata.js";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const cli = join(packageRoot, "dist", "cli.js");
const packageJson = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
const piVersion = packageJson.dependencies["@earendil-works/pi-coding-agent"];
const piLock = JSON.parse(readFileSync(join(packageRoot, "dist", "pi.lock.json"), "utf8"));
const coreProfile = JSON.parse(readFileSync(join(packageRoot, "profiles", "core", "manifest.json"), "utf8"));
const buildInfoPath = join(packageRoot, "dist", "build-info.json");
const buildInfo = existsSync(buildInfoPath)
	? parseBuildInfo(JSON.parse(readFileSync(buildInfoPath, "utf8")))
	: undefined;
const displayVersion = formatDisplayVersion(packageJson.version, buildInfo);
const defaultHome = mkdtempSync(join(tmpdir(), "jouzu-cli-suite-"));
after(() => rmSync(defaultHome, { recursive: true, force: true }));

function scrubbedEnv() {
	const scrubbed = {};
	for (const [key, value] of Object.entries(process.env)) {
		// Scrub ambient Jouzu and inherited Pi-agent variables so the CLI suite is
		// hermetic; a case that needs them re-adds them explicitly via options.env.
		if (key === "AI_AGENT" || /^JOUZU_/.test(key) || /^PI_CODING_AGENT(?:_|$)/.test(key)) continue;
		scrubbed[key] = value;
	}
	return scrubbed;
}

function run(args, options = {}) {
	return spawnSync(process.execPath, [cli, ...args], {
		encoding: "utf8",
		timeout: 30_000,
		env: { ...scrubbedEnv(), JOUZU_HOME: defaultHome, PI_OFFLINE: "1", ...options.env },
		input: options.input,
	});
}

function rpcResponse(stdout, id) {
	for (const line of stdout.split("\n")) {
		if (!line.trim()) continue;
		const value = JSON.parse(line);
		if (value.id === id && value.type === "response") return value;
	}
	throw new Error(`RPC response ${id} was not found`);
}

/**
 * Run an RPC session and end its input once every command has answered, as a client that waits for
 * its replies does. Input that ends at once leaves a slow command, such as a reload, to the
 * end-of-input drain bound, which a loaded runner can exceed.
 */
async function runRpc(args, commands) {
	const child = spawn(process.execPath, [cli, ...args], {
		env: { ...scrubbedEnv(), JOUZU_HOME: defaultHome, PI_OFFLINE: "1" },
		stdio: ["pipe", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdin.on("error", () => {});
	child.stderr.setEncoding("utf8").on("data", (chunk) => {
		stderr += chunk;
	});
	const exited = new Promise((resolveExit) => child.once("close", (status, signal) => resolveExit({ status, signal })));
	const responded = (id) =>
		stdout
			.split("\n")
			.some((line) => line.includes('"type":"response"') && line.includes(`"id":${JSON.stringify(id)}`));
	const answered = new Promise((resolveAnswered) => {
		child.stdout.setEncoding("utf8").on("data", (chunk) => {
			stdout += chunk;
			if (commands.every(({ id }) => responded(id))) resolveAnswered();
		});
	});
	const kill = setTimeout(() => child.kill("SIGKILL"), 60_000);
	try {
		child.stdin.write(commands.map((command) => `${JSON.stringify(command)}\n`).join(""));
		await Promise.race([answered, exited]);
		child.stdin.end();
		return { ...(await exited), stdout, stderr };
	} finally {
		clearTimeout(kill);
	}
}

function writeInstalledPiPackage(agentDir, name, version, extensionSource) {
	const root = join(agentDir, "npm", "node_modules", ...name.split("/"));
	mkdirSync(root, { recursive: true });
	writeFileSync(
		join(root, "package.json"),
		`${JSON.stringify({ name, version, type: "module", pi: { extensions: ["index.ts"] } }, null, 2)}\n`,
	);
	writeFileSync(join(root, "index.ts"), extensionSource);
}

test("prints the Jouzu, Pi, and profile schema version tuple", () => {
	const result = run(["--version"]);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), `jouzu ${displayVersion}\npi ${piVersion}\nprofile schema 1`);
});

test("forwards explicit Pi version requests through the pinned runtime", () => {
	for (const args of [
		["pi", "--version"],
		["--", "--version"],
	]) {
		const result = run(args);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), piVersion);
	}
});

test("a non-interactive first run uses Core without recording Japanese consent", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-core-first-run-"));
	try {
		const jouzuHome = join(temp, "home");
		const result = run(["--jouzu-home", jouzuHome, "pi", "--version"]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), piVersion);
		const state = JSON.parse(readFileSync(join(jouzuHome, "state", "profile-state.json"), "utf8"));
		assert.equal(state.activeProfile, "core");
		assert.equal(state.profileVersion, coreProfile.version);
		assert.equal(existsSync(join(jouzuHome, "state", "profile-choice.json")), false);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("Core registers its optional skills and review prompt", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-core-skills-"));
	try {
		const result = run(
			["--jouzu-home", join(temp, "home"), "pi", "--mode", "rpc", "--no-session", "--no-context-files"],
			{ input: `${JSON.stringify({ id: "commands", type: "get_commands" })}\n` },
		);
		assert.equal(result.status, 0, result.stderr);
		const response = rpcResponse(result.stdout, "commands");
		const commandNames = response.data.commands.map((command) => command.name);
		assert.deepEqual(
			commandNames.filter((name) => name === "jouzu-review" || name.startsWith("skill:jouzu-")),
			[
				"jouzu-review",
				"skill:jouzu-analysis",
				"skill:jouzu-anti-slop",
				"skill:jouzu-clear-writing",
				"skill:jouzu-cua",
				"skill:jouzu-delegation",
				"skill:jouzu-reference",
				"skill:jouzu-session-review",
				"skill:jouzu-source-check",
			],
		);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("Core loads the selected release-owned tool, command, and skill surfaces", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-release-surfaces-"));
	try {
		const probe = join(temp, "surface probe.js");
		writeFileSync(
			probe,
			`export default function (pi) {
				pi.registerCommand("jouzu-surface-probe", {
					handler: async () => {
						const tools = pi.getAllTools().map((tool) => tool.name).sort();
						const commands = pi.getCommands().map((command) => command.name).sort();
						process.stderr.write("JOUZU_SURFACE_PROBE=" + JSON.stringify({ tools, commands }) + "\\n");
					},
				});
			}
`,
		);
		const result = run(
			[
				"--jouzu-home",
				join(temp, "home"),
				"pi",
				"--extension",
				probe,
				"--mode",
				"rpc",
				"--no-session",
				"--no-context-files",
			],
			{
				input: `${JSON.stringify({ id: "probe", type: "prompt", message: "/jouzu-surface-probe" })}\n${JSON.stringify({ id: "commands", type: "get_commands" })}\n`,
			},
		);
		assert.equal(result.status, 0, result.stderr);
		const marker = result.stderr.split("\n").find((line) => line.startsWith("JOUZU_SURFACE_PROBE="));
		assert.ok(marker, result.stderr);
		const surfaces = JSON.parse(marker.slice("JOUZU_SURFACE_PROBE=".length));
		for (const tool of [
			"TaskCreate",
			"TaskList",
			"batch_web_fetch",
			"bg_task",
			"get_goal",
			"multiloop_start",
			"schedule_prompt",
			"tff-fetch_url",
			"tff-search_web",
			"update_goal",
			"vcc_recall",
			"web_fetch",
		]) {
			assert.ok(surfaces.tools.includes(tool), `missing tool ${tool}`);
		}
		for (const command of [
			"goal",
			"multiloop",
			"pi-vcc",
			"schedule-prompt",
			"skill:jouzu-analysis",
			"skill:jouzu-anti-slop",
			"skill:jouzu-clear-writing",
			"skill:jouzu-cua",
			"skill:jouzu-delegation",
			"skill:jouzu-session-review",
			"skill:jouzu-source-check",
			"skill:multiloop",
			"status",
			"tasks",
		]) {
			assert.ok(surfaces.commands.includes(command), `missing command ${command}`);
		}
		assert.equal(surfaces.commands.includes("skill:jouzu-core"), false);
		assert.equal(rpcResponse(result.stdout, "probe").success, true);
		assert.equal(rpcResponse(result.stdout, "commands").success, true);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("a prompt sent with flow control keeps its acceptance when input ends at once", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-flow-rpc-shutdown-"));
	try {
		const probe = join(temp, "shutdown probe.js");
		writeFileSync(
			probe,
			`export default function (pi) {
				pi.registerCommand("jouzu-shutdown-probe", {
					handler: async () => {
						process.stderr.write("JOUZU_SHUTDOWN_PROBE=ran\\n");
					},
				});
			}
`,
		);
		// End-of-input starts shutdown. Admission adds latency the prompt has to survive, so with
		// flow control installed the command must still run and report the same result as without it.
		for (const flag of [undefined, "1", "0"]) {
			const result = run(
				[
					"--jouzu-home",
					join(temp, `home-${flag ?? "off"}`),
					"pi",
					"--extension",
					probe,
					"--mode",
					"rpc",
					"--no-session",
					"--no-context-files",
				],
				{
					input: `${JSON.stringify({ id: "probe", type: "prompt", message: "/jouzu-shutdown-probe" })}\n`,
					...(flag ? { env: { JOUZU_FLOW_CONTROL: flag } } : {}),
				},
			);
			// Unset now means enabled, so this covers the default path as well as both explicit values.
			const label = `JOUZU_FLOW_CONTROL=${flag ?? "unset"}`;
			assert.equal(result.status, 0, `${label}: ${result.stderr}`);
			assert.ok(result.stderr.includes("JOUZU_SHUTDOWN_PROBE=ran"), `${label}: the command never ran`);
			assert.deepEqual(rpcResponse(result.stdout, "probe"), {
				id: "probe",
				type: "response",
				command: "prompt",
				success: true,
				data: { disposition: "handled" },
			});
		}
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("configured copies of release entrypoints are suppressed without changing settings", async () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-release-conflict-policy-"));
	try {
		const jouzuHome = join(temp, "home");
		const agentDir = join(jouzuHome, "agent");
		mkdirSync(agentDir, { recursive: true });
		writeInstalledPiPackage(
			agentDir,
			"@sting8k/pi-vcc",
			"0.6.1",
			`export default function (pi) {
				pi.registerTool({
					name: "vcc_recall",
					label: "duplicate",
					description: "duplicate",
					parameters: { type: "object", properties: {} },
					async execute() { return { content: [{ type: "text", text: "duplicate" }], details: {} }; },
				});
			}
`,
		);
		writeInstalledPiPackage(
			agentDir,
			"jouzu-user-fixture",
			"1.0.0",
			`export default function (pi) {
				pi.registerCommand("user-fixture", { handler: async (_args, ctx) => { await ctx.reload(); } });
			}
`,
		);
		const settingsPath = join(agentDir, "settings.json");
		const settings = `${JSON.stringify(
			{ packages: ["npm:@sting8k/pi-vcc@0.6.1", "npm:jouzu-user-fixture@1.0.0"] },
			null,
			2,
		)}\n`;
		writeFileSync(settingsPath, settings);
		const result = await runRpc(
			["--jouzu-home", jouzuHome, "pi", "--mode", "rpc", "--no-session", "--no-context-files"],
			[
				{ id: "reload", type: "prompt", message: "/user-fixture" },
				{ id: "commands", type: "get_commands" },
			],
		);
		assert.equal(result.status, 0, result.stderr || result.stdout);
		assert.doesNotMatch(result.stderr, /conflicts with/u);
		assert.ok(rpcResponse(result.stdout, "commands").data.commands.some((command) => command.name === "user-fixture"));
		assert.equal(readFileSync(settingsPath, "utf8"), settings);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("a user package claiming release-owned tools produces one actionable conflict", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-release-name-conflict-"));
	try {
		const jouzuHome = join(temp, "home");
		const agentDir = join(jouzuHome, "agent");
		mkdirSync(agentDir, { recursive: true });
		writeInstalledPiPackage(
			agentDir,
			"jouzu-conflict-fixture",
			"1.0.0",
			`const tool = (name) => ({
				name,
				label: name,
				description: "conflict fixture",
				parameters: { type: "object", properties: {} },
				async execute() { return { content: [{ type: "text", text: name }], details: {} }; },
			});
			export default function (pi) {
				pi.registerTool(tool("vcc_recall"));
				pi.registerTool(tool("web_fetch"));
			}
`,
		);
		writeFileSync(
			join(agentDir, "settings.json"),
			`${JSON.stringify({ packages: ["npm:jouzu-conflict-fixture@1.0.0"] }, null, 2)}\n`,
		);
		const result = run(["--jouzu-home", jouzuHome, "pi", "--mode", "rpc", "--no-session", "--no-context-files"], {
			input: `${JSON.stringify({ id: "commands", type: "get_commands" })}\n`,
		});
		assert.equal(result.status, 1, result.stderr);
		const conflicts = result.stderr.split("\n").filter((line) => line.includes("conflicts with Jouzu release-owned"));
		assert.equal(conflicts.length, 1, result.stderr);
		assert.match(conflicts[0], /disable this extension or its package with `jz config`/u);
		assert.match(conflicts[0], /"vcc_recall"/u);
		assert.match(conflicts[0], /"web_fetch"/u);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("non-interactive commands never import existing Pi configuration", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-pi-import-noninteractive-"));
	try {
		const jouzuHome = join(temp, "jouzu");
		const piHome = join(temp, "pi");
		mkdirSync(piHome, { recursive: true });
		writeFileSync(join(piHome, "models.json"), "{}\n");
		writeFileSync(join(piHome, "auth.json"), "{}\n");
		const result = run(["--jouzu-home", jouzuHome, "--version"], { env: { PI_CODING_AGENT_DIR: piHome } });
		assert.equal(result.status, 0, result.stderr);
		assert.equal(existsSync(join(jouzuHome, "agent", "models.json")), false);
		assert.equal(existsSync(join(jouzuHome, "agent", "auth.json")), false);
		assert.equal(existsSync(join(jouzuHome, "state", "pi-import.json")), false);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("self-update status and policy are explicit and source-safe", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-self-update-cli-"));
	try {
		const jouzuHome = join(temp, "home");
		const status = run(["--jouzu-home", jouzuHome, "self-update", "status", "--json"]);
		assert.equal(status.status, 0, status.stderr);
		const parsed = JSON.parse(status.stdout);
		assert.equal(parsed.policy, "auto-restart");
		assert.equal(parsed.installChannel, "source");
		assert.equal(parsed.startupEligible, false);
		assert.equal(existsSync(jouzuHome), false, "self-update status mutated the Jouzu home");

		const policy = run(["--jouzu-home", jouzuHome, "self-update", "policy", "notify"]);
		assert.equal(policy.status, 0, policy.stderr);
		assert.match(policy.stdout, /policy: notify/);
		assert.equal(JSON.parse(readFileSync(join(jouzuHome, "state", "self-update.json"), "utf8")).policy, "notify");

		const apply = run(["--jouzu-home", jouzuHome, "self-update", "apply"]);
		assert.equal(apply.status, 4);
		assert.match(apply.stderr, /real global npm install/);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("self-update avoids loading Pi runtime modules before package replacement", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-self-update-imports-"));
	try {
		const marker = join(temp, "pi-loaded.txt");
		const preload = join(temp, "track-pi.mjs");
		const loader = join(temp, "track-pi-loader.mjs");
		writeFileSync(
			preload,
			`import { register } from "node:module"; register(new URL("./track-pi-loader.mjs", import.meta.url));`,
		);
		writeFileSync(
			loader,
			`import { writeFileSync } from "node:fs";
export async function load(url, context, nextLoad) {
  if (url.includes("/@earendil-works/pi-coding-agent/")) writeFileSync(process.env.JOUZU_IMPORT_MARKER, url);
  return nextLoad(url, context);
}
`,
		);
		const env = {
			DISPLAY: ":99",
			JOUZU_IMPORT_MARKER: marker,
			NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
		};
		const status = run(["--jouzu-home", join(temp, "home"), "self-update", "status", "--json"], { env });
		assert.equal(status.status, 0, status.stderr);
		assert.equal(existsSync(marker), false, "self-update loaded Pi's runtime");

		const version = run(["--version"], { env });
		assert.equal(version.status, 0, version.stderr);
		assert.equal(existsSync(marker), true, "the import detector did not observe normal Pi loading");
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("keybinding commands plan without mutation, merge explicitly, and reset owned defaults", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-keybindings-cli-"));
	try {
		const jouzuHome = join(temp, "Jouzu 上手");
		const planned = run(["--jouzu-home", jouzuHome, "keybindings", "plan", "--json"]);
		assert.equal(planned.status, 0, planned.stderr);
		const plan = JSON.parse(planned.stdout);
		assert.equal(plan.status, "uninitialized");
		assert.deepEqual(
			plan.actions.map((action) => [action.action, action.binding]),
			[
				["app.message.followUp", "ctrl+enter"],
				["app.message.dequeue", "ctrl+up"],
			],
		);
		assert.equal(existsSync(jouzuHome), false, "keybindings plan mutated the Jouzu home");

		const applied = run(["--jouzu-home", jouzuHome, "keybindings", "apply"]);
		assert.equal(applied.status, 0, applied.stderr);
		assert.match(applied.stdout, /Applied keybinding transaction/);
		assert.deepEqual(JSON.parse(readFileSync(join(jouzuHome, "agent", "keybindings.json"), "utf8")), {
			"app.message.followUp": "ctrl+enter",
			"app.message.dequeue": "ctrl+up",
		});
		const status = JSON.parse(run(["--jouzu-home", jouzuHome, "keybindings", "status", "--json"]).stdout);
		assert.equal(status.status, "converged");
		assert.deepEqual(status.actions, []);

		const reset = run(["--jouzu-home", jouzuHome, "keybindings", "reset"]);
		assert.equal(reset.status, 0, reset.stderr);
		assert.match(reset.stdout, /Reset keybinding transaction/);
		assert.equal(existsSync(join(jouzuHome, "agent", "keybindings.json")), false);
		assert.equal(
			JSON.parse(readFileSync(join(jouzuHome, "state", "keybindings-state.json"), "utf8")).policy,
			"disabled",
		);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("keybinding conflicts use a dedicated status and preserve user bytes", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-keybindings-conflict-cli-"));
	try {
		const jouzuHome = join(temp, "home");
		const path = join(jouzuHome, "agent", "keybindings.json");
		mkdirSync(join(jouzuHome, "agent"), { recursive: true });
		writeFileSync(path, '{"app.message.followUp":"alt+enter"}\n');
		const before = readFileSync(path);
		const result = run(["--jouzu-home", jouzuHome, "keybindings", "apply"]);
		assert.equal(result.status, 5);
		assert.match(result.stderr, /user-binding-differs/);
		assert.deepEqual(readFileSync(path), before);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("jouzu and jz package bins are exact aliases", () => {
	assert.equal(packageJson.bin.jouzu, packageJson.bin.jz);
	assert.equal(packageJson.dependencies["@earendil-works/pi-coding-agent"], piVersion);
});

test("jz --session resolves an ID inside Jouzu's isolated session root", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-resume-"));
	try {
		const jouzuHome = join(temp, "Jouzu 上手");
		const sessionDir = join(jouzuHome, "state", "sessions");
		const sessionId = "11111111-2222-3333-4444-555555555555";
		const sessionFile = join(sessionDir, `2026-08-20T00-00-00-000Z_${sessionId}.jsonl`);
		mkdirSync(sessionDir, { recursive: true });
		writeFileSync(
			sessionFile,
			`${JSON.stringify({
				type: "session",
				version: 3,
				id: sessionId,
				timestamp: "2026-08-20T00:00:00.000Z",
				cwd: process.cwd(),
			})}\n${JSON.stringify({
				type: "message",
				id: "00000001",
				timestamp: "2026-08-20T00:00:01.000Z",
				message: {
					role: "user",
					content: [{ type: "text", text: "resume me" }],
					timestamp: Date.parse("2026-08-20T00:00:01.000Z"),
				},
			})}\n`,
		);
		const result = run(["--jouzu-home", jouzuHome, "--session", sessionId, "--mode", "rpc", "--no-context-files"], {
			input: `${JSON.stringify({ id: "state", type: "get_state" })}\n`,
		});
		assert.equal(result.status, 0, result.stderr);
		const response = rpcResponse(result.stdout, "state");
		assert.equal(response.data.sessionId, sessionId);
		assert.equal(response.data.sessionFile, sessionFile);
		assert.doesNotMatch(result.stderr, /Session found in different project/);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("rejects Pi self-update without entering Pi", () => {
	const result = run(["update", "--self"]);
	assert.equal(result.status, 2);
	assert.match(result.stderr, /pins its Pi runtime/);
	assert.match(result.stderr, /Upgrade Jouzu instead/);
});

test("preserves a pinned Pi CLI failure status", () => {
	const result = run(["pi", "--session"]);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Unknown option: --session/);
});

test("shows Jouzu help and leaves Pi help behind the explicit escape", () => {
	const jouzuHelp = run(["--help"]);
	assert.equal(jouzuHelp.status, 0, jouzuHelp.stderr);
	assert.match(jouzuHelp.stdout, /Jouzu agentic AI environment/);
	assert.match(jouzuHelp.stdout, /Open the Jouzu Palette/);
	assert.match(jouzuHelp.stdout, /Ctrl\+L/);
	assert.match(jouzuHelp.stdout, /Tab or Shift\+Tab switches Palette sections in browse mode\./u);
	assert.match(jouzuHelp.stdout, /--jouzu-ui-locale/);

	const piHelp = run(["pi", "--help"]);
	assert.equal(piHelp.status, 0, piHelp.stderr);
	assert.match(piHelp.stdout, /--mode <mode>/);
});

test("renders the pre-launch help and argument errors in the selected locale", () => {
	const help = run(["--help"], { env: { JOUZU_UI_LOCALE: "ja" } });
	assert.equal(help.status, 0, help.stderr);
	assert.match(help.stdout, /Jouzu エージェント型 AI 環境/u);
	// Protected values do not move into the catalog.
	assert.match(help.stdout, /jouzu catalog accept <revision> --digest <sha256> \[--source <source-id>\]/u);
	assert.match(help.stdout, /jouzu catalog reject <revision> --digest <sha256> \[--source <source-id>\]/u);
	assert.match(help.stdout, /--jouzu-ui-locale <auto\|en\|ja\|zh-Hans\|zh-Hant>/u);

	const error = run(["doctor", "--bogus"], { env: { JOUZU_UI_LOCALE: "ja" } });
	assert.equal(error.status, 2);
	assert.match(error.stderr, /エラー: doctor は --bogus を受け付けません/u);
	assert.match(error.stderr, /`jouzu --help`/u);
});

/**
 * A damaged `ja` catalog must not stop the pre-launch display: the CLI renders
 * the English fallback for `--help`, an argument error, and `doctor`.
 *
 * The built tree is copied into a temporary directory inside the package so the
 * CLI's `import.meta.url`-relative `./locales` resolves to the damaged copy
 * while bare imports still find the package `node_modules`. The copy keeps the
 * shared `dist/locales` untouched, so this test stays safe while other test
 * files run in parallel.
 */
for (const [label, mutate] of [
	["truncated", (source) => source.slice(0, 120)],
	["digest-mismatched", (source) => `${source}\n# damaged catalog probe\n`],
]) {
	test(`a ${label} ja catalog keeps the pre-launch display and doctor in English`, () => {
		const temp = mkdtempSync(join(packageRoot, ".damaged-catalog-"));
		try {
			const damagedCli = join(temp, "cli.js");
			const damagedRun = (args) => {
				const home = mkdtempSync(join(tmpdir(), "jouzu-damaged-home-"));
				try {
					return spawnSync(process.execPath, [damagedCli, "--jouzu-home", home, ...args], {
						encoding: "utf8",
						timeout: 30_000,
						env: { ...scrubbedEnv(), JOUZU_HOME: home, PI_OFFLINE: "1", JOUZU_UI_LOCALE: "ja" },
						input: "",
					});
				} finally {
					rmSync(home, { recursive: true, force: true });
				}
			};
			const englishHelp = run(["--help"], { env: { JOUZU_UI_LOCALE: "en" } });
			const englishDoctorStatus = piLock.compatibilityStatus === "qualified" ? 0 : 1;
			const cjk = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/u;
			const jaSource = readFileSync(join(packageRoot, "dist", "locales", "ja", "cli.ftl"), "utf8");
			cpSync(join(packageRoot, "dist"), temp, { recursive: true });
			writeFileSync(join(temp, "locales", "ja", "cli.ftl"), mutate(jaSource));

			const help = damagedRun(["--help"]);
			assert.equal(help.status, 0, `${label}: ${help.stderr}`);
			assert.equal(help.stdout, englishHelp.stdout, `${label}: help must render the English bytes`);
			assert.equal(help.stderr, "", `${label}: ${help.stderr}`);

			const error = damagedRun(["--bogus"]);
			assert.equal(error.status, 1, `${label}: ${error.stderr}`);
			assert.match(error.stderr, /Unknown option: --bogus/u, label);

			const doctor = damagedRun(["doctor"]);
			assert.equal(doctor.status, englishDoctorStatus, `${label}: ${doctor.stderr}`);
			assert.match(doctor.stdout, /Jouzu doctor/u, label);
			assert.doesNotMatch(doctor.stdout, cjk, `${label}: doctor must render English`);
			assert.match(doctor.stdout, /Jouzu could not read its interface catalog/u, label);
		} finally {
			rmSync(temp, { recursive: true, force: true });
		}
	});
}

test("startup reads the UI locale option, environment, and saved setting without writing", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-ui-locale-cli-"));
	try {
		const jouzuHome = join(temp, "home");
		mkdirSync(jouzuHome, { recursive: true });
		const settingsPath = join(jouzuHome, "localization.json");

		const invalid = run(["--jouzu-ui-locale", "fr", "doctor"]);
		assert.equal(invalid.status, 2, invalid.stderr);
		assert.match(invalid.stderr, /--jouzu-ui-locale must be one of/);

		const explicit = run(["--jouzu-home", jouzuHome, "--jouzu-ui-locale", "ja", "doctor"]);
		assert.equal(explicit.status, piLock.compatibilityStatus === "qualified" ? 0 : 1, explicit.stderr);
		assert.equal(existsSync(settingsPath), false, "reading must not create localization.json");

		const fromEnv = run(["--jouzu-home", jouzuHome, "doctor"], { env: { JOUZU_UI_LOCALE: "ja_JP.UTF-8" } });
		assert.equal(fromEnv.status, piLock.compatibilityStatus === "qualified" ? 0 : 1, fromEnv.stderr);
		assert.equal(existsSync(settingsPath), false, "reading the environment must not create localization.json");

		const saved = `${JSON.stringify({ schemaVersion: 1, localization: { uiLocale: "zh-Hant" } })}\n`;
		writeFileSync(settingsPath, saved);
		const fromSaved = run(["--jouzu-home", jouzuHome, "doctor"]);
		assert.equal(fromSaved.status, piLock.compatibilityStatus === "qualified" ? 0 : 1, fromSaved.stderr);
		assert.equal(readFileSync(settingsPath, "utf8"), saved, "reading must not rewrite localization.json");
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("a future-version saved localization warns, falls back, and is left intact", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-ui-locale-future-"));
	try {
		const jouzuHome = join(temp, "home");
		mkdirSync(jouzuHome, { recursive: true });
		const settingsPath = join(jouzuHome, "localization.json");
		const contents = `${JSON.stringify({ schemaVersion: 99, localization: { uiLocale: "ja" } })}\n`;
		writeFileSync(settingsPath, contents);
		const result = run(["--jouzu-home", jouzuHome, "doctor"]);
		assert.equal(result.status, piLock.compatibilityStatus === "qualified" ? 0 : 1, result.stderr);
		assert.match(result.stderr, /schemaVersion 99/);
		assert.match(result.stderr, /leaving the file unchanged/);
		assert.equal(readFileSync(settingsPath, "utf8"), contents);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("an invalid saved localization warns and is left intact", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-ui-locale-invalid-"));
	try {
		const jouzuHome = join(temp, "home");
		mkdirSync(jouzuHome, { recursive: true });
		const settingsPath = join(jouzuHome, "localization.json");
		const contents = `${JSON.stringify({ schemaVersion: 1, localization: { uiLocale: "fr" } })}\n`;
		writeFileSync(settingsPath, contents);
		const result = run(["--jouzu-home", jouzuHome, "doctor"]);
		assert.equal(result.status, piLock.compatibilityStatus === "qualified" ? 0 : 1, result.stderr);
		assert.match(result.stderr, /localization settings could not be used/);
		assert.equal(readFileSync(settingsPath, "utf8"), contents);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("a non-interactive start with a UI locale prints no question and writes no setting", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-ui-locale-quiet-"));
	try {
		const jouzuHome = join(temp, "home");
		const result = run(["--jouzu-home", jouzuHome, "pi", "--version"], { env: { JOUZU_UI_LOCALE: "ja" } });
		assert.equal(result.status, 0, result.stderr);
		assert.doesNotMatch(result.stdout, /\?/u);
		assert.doesNotMatch(result.stderr, /\?/u);
		assert.equal(existsSync(join(jouzuHome, "localization.json")), false, "the UI locale was written");
		assert.equal(
			existsSync(join(jouzuHome, "state", "profile-choice.json")),
			false,
			"a non-interactive start recorded a first-run answer",
		);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("machine-readable startup stays protocol-only and asks no question", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-machine-readable-"));
	try {
		const jsonHome = join(temp, "json-home");
		const json = run(["--jouzu-home", jsonHome, "pi", "--mode", "json", "--no-session", "--no-context-files"], {
			env: { JOUZU_UI_LOCALE: "ja" },
		});
		assert.equal(json.status, 0, json.stderr);
		const events = json.stdout
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
		assert.deepEqual(
			events.map((event) => (event.type === "entry_appended" ? [event.type, event.entry?.customType] : event.type)),
			["session", ["entry_appended", "jouzu-language-contract-v1"]],
		);
		assert.doesNotMatch(json.stdout, /\?/u);
		assert.doesNotMatch(json.stderr, /\?/u);

		const rpcHome = join(temp, "rpc-home");
		const rpc = run(["--jouzu-home", rpcHome, "pi", "--mode", "rpc", "--no-session", "--no-context-files"], {
			input: `${JSON.stringify({ id: "commands", type: "get_commands" })}\n`,
			env: { JOUZU_UI_LOCALE: "ja" },
		});
		assert.equal(rpc.status, 0, rpc.stderr);
		assert.equal(rpcResponse(rpc.stdout, "commands").success, true);
		assert.doesNotMatch(rpc.stdout, /\?/u);
		assert.doesNotMatch(rpc.stderr, /\?/u);

		for (const home of [jsonHome, rpcHome]) {
			assert.equal(existsSync(join(home, "localization.json")), false, "a machine-readable start wrote the UI locale");
			assert.equal(
				existsSync(join(home, "state", "profile-choice.json")),
				false,
				"a machine-readable start recorded a first-run answer",
			);
		}
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("changing the UI locale leaves the response language, profile, model, provider, and region unchanged", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-ui-locale-independent-"));
	try {
		const jouzuHome = join(temp, "home");
		// Apply the Japanese-support profile first: its response-language intent must
		// survive any UI locale choice.
		const applied = run(["--jouzu-home", jouzuHome, "profile", "apply", "--profile", "ja"]);
		assert.equal(applied.status, 0, applied.stderr);

		const qualified = piLock.compatibilityStatus === "qualified";
		const reportFor = (locale) => {
			const result = run(["--jouzu-home", jouzuHome, "--jouzu-ui-locale", locale, "doctor", "--json"]);
			assert.equal(result.status, qualified ? 0 : 1, result.stderr || result.stdout);
			assert.equal(result.stderr, "");
			return JSON.parse(result.stdout);
		};
		const japanese = reportFor("ja");
		const english = reportFor("en");
		const field = (report, id) => report.fields.find((entry) => entry.id === id)?.value;
		const localized = (report) =>
			Object.fromEntries(
				report.fields.filter((entry) => entry.section === "localization").map((entry) => [entry.id, entry.value]),
			);
		// The catalog digest is per-locale by design, so compare the locale decision
		// and the catalog metadata separately from the digest itself.
		const localizedWithoutDigest = (report) =>
			Object.fromEntries(
				Object.entries(localized(report)).filter(
					([id]) => id !== "localization.catalogDigest" && !id.startsWith("language."),
				),
			);

		assert.deepEqual(localizedWithoutDigest(japanese), {
			"localization.requested": "ja",
			"localization.effective": "ja",
			"localization.source": "cli",
			"localization.fallback": "none",
			"localization.catalogVersion": CATALOG_VERSION,
			"localization.catalogFallback": "none",
			"localization.catalogState": "stale",
			"localization.supportStates": "en=complete; ja=stale; zh-Hans=unsupported; zh-Hant=unsupported",
		});
		assert.deepEqual(localizedWithoutDigest(english), {
			"localization.requested": "en",
			"localization.effective": "en",
			"localization.source": "cli",
			"localization.fallback": "none",
			"localization.catalogVersion": CATALOG_VERSION,
			"localization.catalogFallback": "none",
			"localization.catalogState": "complete",
			"localization.supportStates": "en=complete; ja=stale; zh-Hans=unsupported; zh-Hant=unsupported",
		});
		assert.match(localized(japanese)["localization.catalogDigest"], /^[0-9a-f]{64}$/u);
		assert.match(localized(english)["localization.catalogDigest"], /^[0-9a-f]{64}$/u);

		// The response language and artifact policy stay on their own sources, so a
		// UI-locale choice cannot supply them.
		for (const id of [
			"language.responseLanguage.requested",
			"language.responseLanguage.effective",
			"language.responseLanguage.source",
			"language.artifactPolicy.requested",
			"language.artifactPolicy.effective",
			"language.artifactPolicy.source",
			"language.projectPolicy",
		]) {
			assert.equal(field(japanese, id), field(english, id), `${id} is independent of the UI locale`);
		}
		assert.equal(field(japanese, "language.responseLanguage.source"), "builtin");
		assert.equal(field(english, "language.responseLanguage.source"), "builtin");
		assert.notEqual(
			localized(japanese)["localization.catalogDigest"],
			localized(english)["localization.catalogDigest"],
		);

		// Every field outside the UI locale decision is byte-identical, so the UI
		// locale cannot move the response language, profile, model, provider, or the
		// OS region.
		const withoutLocalization = (report) => report.fields.filter((entry) => entry.section !== "localization");
		assert.deepEqual(withoutLocalization(japanese), withoutLocalization(english));

		// Name the independence dimensions explicitly, so a future coupling fails here.
		assert.match(field(japanese, "profile.selected") ?? "", /^ja \(/u);
		assert.equal(field(english, "profile.selected"), field(japanese, "profile.selected"));
		assert.equal(field(english, "profile.appliedManifest"), field(japanese, "profile.appliedManifest"));
		assert.equal(field(english, "platform.locale"), field(japanese, "platform.locale"));
		assert.equal(field(english, "packages.count"), field(japanese, "packages.count"));
		assert.equal(field(english, "provider.authFile"), field(japanese, "provider.authFile"));
		assert.equal(field(english, "provider.modelsFile"), field(japanese, "provider.modelsFile"));
		assert.equal(field(english, "provider.environment"), field(japanese, "provider.environment"));
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("profile plan is non-mutating and profile apply converges", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-profile-cli-"));
	try {
		const jouzuHome = join(temp, "Jouzu 上手");
		const firstPlan = run(["--jouzu-home", jouzuHome, "profile", "plan", "--profile", "ja", "--json"]);
		assert.equal(firstPlan.status, 0, firstPlan.stderr);
		const parsed = JSON.parse(firstPlan.stdout);
		assert.equal(parsed.profile, "ja");
		assert.ok(parsed.actions.some((action) => action.type === "create"));
		assert.equal(existsSync(jouzuHome), false, "profile plan created the Jouzu home");

		const applied = run(["--jouzu-home", jouzuHome, "profile", "apply", "--profile", "ja"]);
		assert.equal(applied.status, 0, applied.stderr);
		assert.match(applied.stdout, /Applied transaction:/);
		assert.equal(JSON.parse(readFileSync(join(jouzuHome, "state", "profile-choice.json"), "utf8")).profile, "ja");
		const secondPlan = run(["--jouzu-home", jouzuHome, "profile", "plan", "--profile", "ja", "--json"]);
		assert.equal(secondPlan.status, 0, secondPlan.stderr);
		assert.deepEqual(JSON.parse(secondPlan.stdout).actions, []);
		const doctor = run(["--jouzu-home", jouzuHome, "doctor"]);
		assert.equal(doctor.status, piLock.compatibilityStatus === "qualified" ? 0 : 1, doctor.stderr || doctor.stdout);
		const manifests = [...doctor.stdout.matchAll(/(?:Bundled|Applied) profile manifest +([0-9a-f]{64})/gu)];
		assert.equal(manifests.length, 2);
		assert.equal(manifests[0][1], manifests[1][1]);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("profile conflicts stop with the reserved status before Pi launch", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-profile-conflict-"));
	try {
		const jouzuHome = join(temp, "home");
		mkdirSync(join(jouzuHome, "agent"), { recursive: true });
		writeFileSync(join(jouzuHome, "agent", "APPEND_SYSTEM.md"), "user-owned\n");
		const planned = run(["--jouzu-home", jouzuHome, "profile", "plan", "--profile", "ja", "--json"]);
		assert.equal(planned.status, 3);
		assert.equal(
			JSON.parse(planned.stdout).actions.find((action) => action.target === "APPEND_SYSTEM.md").reason,
			"unmanaged-different",
		);
		const result = run(["--jouzu-home", jouzuHome, "--jouzu-profile", "ja", "pi", "--version"]);
		assert.equal(result.status, 3);
		assert.match(result.stderr, /✗ conflict +APPEND_SYSTEM\.md/u);
		assert.doesNotMatch(result.stdout, /0\.84\.2/);
		assert.equal(readFileSync(join(jouzuHome, "agent", "APPEND_SYSTEM.md"), "utf8"), "user-owned\n");
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("Pi package operations write only to the isolated Jouzu agent root", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-package-isolation-"));
	try {
		const jouzuHome = join(temp, "Jouzu 上手");
		const stockPi = join(temp, "stock-pi");
		const localPackage = join(temp, "local extension");
		mkdirSync(stockPi);
		mkdirSync(localPackage);
		const stockSettings = join(stockPi, "settings.json");
		writeFileSync(stockSettings, '{"theme":"dark"}\n');
		writeFileSync(
			join(localPackage, "package.json"),
			`${JSON.stringify({ name: "jouzu-isolation-fixture", version: "1.0.0", pi: { extensions: ["extension.js"] } })}\n`,
		);
		writeFileSync(join(localPackage, "extension.js"), "export default function () {}\n");

		const result = run(["--jouzu-home", jouzuHome, "install", localPackage], {
			env: { PI_CODING_AGENT_DIR: stockPi },
		});
		assert.equal(result.status, 0, result.stderr || result.stdout);
		const jouzuSettings = JSON.parse(readFileSync(join(jouzuHome, "agent", "settings.json"), "utf8"));
		assert.equal(jouzuSettings.packages.length, 1);
		assert.equal(resolve(jouzuHome, "agent", jouzuSettings.packages[0]), localPackage);
		assert.equal(readFileSync(stockSettings, "utf8"), '{"theme":"dark"}\n');
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("preserves interactive runtime termination handling", {
	skip: process.platform === "win32" ? "POSIX signal assertion" : false,
	timeout: 30_000,
}, async () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-signal-"));
	try {
		const child = spawn(process.execPath, [cli, "pi", "--mode", "rpc", "--no-session", "--no-context-files"], {
			env: (() => {
				const env = {};
				for (const [key, value] of Object.entries(process.env)) {
					if (key === "AI_AGENT" || /^JOUZU_/.test(key) || /^PI_CODING_AGENT(?:_|$)/.test(key)) continue;
					env[key] = value;
				}
				return { ...env, JOUZU_HOME: temp, PI_OFFLINE: "1" };
			})(),
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.stdin.write(`${JSON.stringify({ id: "state", type: "get_state" })}\n`);
		await new Promise((resolveReady, rejectReady) => {
			const timeout = setTimeout(() => rejectReady(new Error(`RPC startup timed out: ${stderr}`)), 15_000);
			const poll = setInterval(() => {
				if (stdout.includes('"id":"state"')) {
					clearInterval(poll);
					clearTimeout(timeout);
					resolveReady();
				}
			}, 20);
			child.once("exit", (code, signal) => {
				clearInterval(poll);
				clearTimeout(timeout);
				rejectReady(new Error(`RPC exited before signal test: code=${code} signal=${signal} ${stderr}`));
			});
		});
		const exitPromise = new Promise((resolveExit) => {
			child.once("exit", (code, signal) => resolveExit({ code, signal }));
		});
		child.kill("SIGTERM");
		const result = await exitPromise;
		assert.ok(
			result.signal === "SIGTERM" || result.code === 143,
			`expected SIGTERM semantics, got ${JSON.stringify(result)}`,
		);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("an inherited Jouzu environment does not leak a selected profile into another home", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-profile-leak-"));
	try {
		const homeA = join(temp, "home-a");
		const homeB = join(temp, "home-b");
		// Apply the ja profile to home A so its state and agent assets diverge.
		const applied = run(["--jouzu-home", homeA, "profile", "apply", "--profile", "ja"]);
		assert.equal(applied.status, 0, applied.stderr);
		assert.equal(JSON.parse(readFileSync(join(homeA, "state", "profile-state.json"), "utf8")).activeProfile, "ja");

		// Launch home B under the inherited Jouzu agent roots from a session in A,
		// with no JOUZU_PROFILE in the environment (Jouzu no longer writes it).
		const launched = run(["--jouzu-home", homeB, "pi", "--version"], {
			env: {
				PI_CODING_AGENT_DIR: join(homeA, "agent"),
				PI_CODING_AGENT_SESSION_DIR: join(homeA, "state", "sessions"),
			},
		});
		assert.equal(launched.status, 0, launched.stderr);
		// Home B falls back to its own state/default (Core), not A's ja selection.
		assert.equal(JSON.parse(readFileSync(join(homeB, "state", "profile-state.json"), "utf8")).activeProfile, "core");
		assert.equal(existsSync(join(homeB, "agent", "APPEND_SYSTEM.md")), false, "ja asset leaked into home B");
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("a caller-provided JOUZU_PROFILE keeps input precedence over isolated state", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-profile-input-"));
	try {
		const jouzuHome = join(temp, "home");
		const result = run(["--jouzu-home", jouzuHome, "pi", "--version"], { env: { JOUZU_PROFILE: "ja" } });
		assert.equal(result.status, 0, result.stderr);
		// Explicit caller input is honored for the resolved profile even though no
		// ja assets exist; the default Core assets are still materialized safely.
		assert.equal(JSON.parse(readFileSync(join(jouzuHome, "state", "profile-state.json"), "utf8")).activeProfile, "ja");
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("an ordinary launch recovers a stale empty profile lock", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-recover-lock-"));
	try {
		const jouzuHome = join(temp, "home");
		const lock = join(jouzuHome, "state", "profile.lock");
		mkdirSync(join(jouzuHome, "state"), { recursive: true });
		writeFileSync(lock, "");
		const past = new Date(Date.now() - 31 * 60 * 1000);
		utimesSync(lock, past, past);

		const result = run(["--jouzu-home", jouzuHome, "pi", "--version"]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), piVersion);
		assert.equal(existsSync(lock), false, "recovered lock must be released");
		assert.equal(
			JSON.parse(readFileSync(join(jouzuHome, "state", "profile-state.json"), "utf8")).activeProfile,
			"core",
		);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("profile operations reject symlinked Jouzu-owned state and agent roots", {
	skip: process.platform === "win32" ? "symlink fixture requires privileges" : false,
}, () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-owned-root-link-"));
	try {
		for (const [rootName, profile] of [
			["state", "core"],
			["agent", "ja"],
		]) {
			const jouzuHome = join(temp, `home-${rootName}`);
			const outside = join(temp, `outside-${rootName}`);
			mkdirSync(jouzuHome, { recursive: true });
			mkdirSync(outside);
			symlinkSync(outside, join(jouzuHome, rootName));
			const result = run(["--jouzu-home", jouzuHome, "profile", "apply", "--profile", profile]);
			assert.equal(result.status, 1, `${rootName} symlink was accepted: ${result.stdout}`);
			assert.match(result.stderr, /must be a real directory/);
			assert.deepEqual(readdirSync(outside), [], `${rootName} symlink destination was modified`);
		}
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("corrupt profile state fails with exit 1 and a recovery action, not the conflict status", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-corrupt-state-"));
	try {
		const jouzuHome = join(temp, "home");
		mkdirSync(join(jouzuHome, "state"), { recursive: true });
		writeFileSync(join(jouzuHome, "state", "profile-state.json"), "{ not valid json");
		const result = run(["--jouzu-home", jouzuHome, "pi", "--version"]);
		assert.equal(result.status, 1, result.stderr);
		assert.match(result.stderr, /Jouzu profile state is unreadable/);
		assert.match(result.stderr, /Recovery:/);
		assert.doesNotMatch(result.stderr, /conflict/u);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("doctor text and experimental JSON preserve diagnostics, exit status, and roots", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-doctor-"));
	try {
		const jouzuHome = join(temp, "long-doctor-path-".repeat(3), "上手 home");
		const stockPi = join(temp, "stock-pi");
		mkdirSync(stockPi);
		const sentinel = join(stockPi, "sentinel.txt");
		writeFileSync(sentinel, "unchanged\n");
		const inheritedRoots = {
			PI_CODING_AGENT_DIR: stockPi,
			PI_CODING_AGENT_SESSION_DIR: join(stockPi, "sessions"),
		};
		const result = run(["--jouzu-home", jouzuHome, "doctor"], { env: inheritedRoots });
		const qualified = piLock.compatibilityStatus === "qualified";
		assert.equal(result.status, qualified ? 0 : 1, result.stderr || result.stdout);
		const unwrapped = result.stdout.replace(/\n +/gu, " ");
		const agentRoot = join(jouzuHome, "agent").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		assert.match(unwrapped, new RegExp(`Agent/config root +${agentRoot}`, "u"));
		assert.match(result.stdout, /Pi agent root replaced +yes/u);
		assert.match(result.stdout, qualified ? /✓ 0 problems/u : /✗ \d+ problem/u);

		const jsonResult = run(["--jouzu-home", jouzuHome, "doctor", "--json"], { env: inheritedRoots });
		assert.equal(jsonResult.status, qualified ? 0 : 1, jsonResult.stderr || jsonResult.stdout);
		assert.equal(jsonResult.stderr, "");
		const report = JSON.parse(jsonResult.stdout);
		assert.equal(report.schemaVersion, 1);
		assert.equal(report.experimental, true);
		assert.equal(report.healthy, qualified);
		assert.equal(report.fields.find((field) => field.id === "paths.agentDir")?.value, join(jouzuHome, "agent"));
		assert.equal(report.fields.find((field) => field.id === "isolation.piAgentDir")?.value, "yes");
		assert.deepEqual(
			report.fields.filter((field) => field.section === "localization").map((field) => field.id),
			[
				"localization.requested",
				"localization.effective",
				"localization.source",
				"localization.fallback",
				"localization.catalogVersion",
				"localization.catalogDigest",
				"localization.catalogFallback",
				"localization.catalogState",
				"localization.supportStates",
				"language.responseLanguage.requested",
				"language.responseLanguage.effective",
				"language.responseLanguage.source",
				"language.artifactPolicy.requested",
				"language.artifactPolicy.effective",
				"language.artifactPolicy.source",
				"language.projectPolicy",
			],
		);
		assert.equal(report.fields.find((field) => field.id === "locale")?.section, "platform");

		const unhealthyResult = run(["--jouzu-home", jouzuHome, "doctor", "--json"], {
			env: { ...inheritedRoots, PATH: "" },
		});
		assert.equal(unhealthyResult.status, 1, unhealthyResult.stderr || unhealthyResult.stdout);
		assert.equal(unhealthyResult.stderr, "");
		const unhealthyReport = JSON.parse(unhealthyResult.stdout);
		assert.equal(unhealthyReport.healthy, false);
		assert.ok(unhealthyReport.issues.some((issue) => issue.severity === "problem"));

		assert.equal(existsSync(jouzuHome), false, "doctor created the Jouzu home");
		assert.equal(readFileSync(sentinel, "utf8"), "unchanged\n");
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

function modeOf(path) {
	return statSync(path).mode & 0o777;
}

test("Jouzu-owned directories get deterministic private modes regardless of umask or order", {
	skip: process.platform === "win32" ? "POSIX permission assertion" : false,
}, () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-perms-"));
	try {
		for (const umask of ["022", "077"]) {
			for (const [label, args] of [
				["profile", ["profile", "apply", "--profile", "core"]],
				["keybinding", ["keybindings", "apply"]],
				["updater", ["self-update", "policy", "notify"]],
				["noninteractive", ["pi", "--version"]],
			]) {
				const jouzuHome = join(temp, `home-${umask}-${label}`);
				mkdirSync(jouzuHome, { recursive: true });
				// Simulate a caller-owned home root that Jouzu must not chmod. The mode is
				// set explicitly: mkdirSync would apply the test process's umask, and the
				// assertion below would then test that umask instead of the code.
				chmodSync(jouzuHome, 0o750);
				const wrapped = spawnSync(
					"sh",
					["-c", `umask ${umask}; exec "$@"`, "sh", process.execPath, cli, "--jouzu-home", jouzuHome, ...args],
					{
						encoding: "utf8",
						timeout: 30_000,
						env: { ...scrubbedEnv(), JOUZU_HOME: defaultHome, PI_OFFLINE: "1" },
					},
				);
				assert.equal(wrapped.status, 0, `${label} apply failed: ${wrapped.stderr}`);
				assert.equal(modeOf(jouzuHome), 0o750, `${label} must not chmod the caller-owned home root`);
				assert.equal(modeOf(join(jouzuHome, "state")), 0o700, `${label} state dir mode`);
				if (label !== "updater") {
					assert.equal(modeOf(join(jouzuHome, "agent")), 0o700, `${label} agent dir mode`);
				}
				// The persistent state file is always private.
				const stateFile =
					label === "updater"
						? "self-update.json"
						: label === "keybinding"
							? "keybindings-state.json"
							: "profile-state.json";
				assert.equal(modeOf(join(jouzuHome, "state", stateFile)), 0o600, `${label} state file mode`);
			}
		}
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("JSON command output does not depend on the human rendering path", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-json-render-"));
	try {
		const jouzuHome = join(temp, "home");
		const dist = join(packageRoot, "dist");
		// Poison only the standalone human formatters. The JSON branch must not call
		// them, so a poisoned formatter must leave every machine result unchanged.
		const poisoned = {
			"catalog-command.js": ["formatCatalogStatus"],
			"keybindings.js": ["formatKeybindingPlan"],
			"profile-manager.js": ["formatProfilePlan"],
			"updater.js": ["formatUpdateStatus"],
		};
		const redirects = [];
		for (const [file, names] of Object.entries(poisoned)) {
			const wrapper = join(temp, `poison-${file}`);
			const stubs = names
				.map((name) => `export function ${name}() { throw new Error("human renderer called: ${name}"); }`)
				.join("\n");
			writeFileSync(wrapper, `export * from ${JSON.stringify(pathToFileURL(join(dist, file)).href)};\n${stubs}\n`);
			redirects.push([join(dist, file), pathToFileURL(wrapper).href]);
		}
		const loader = join(temp, "poison-loader.mjs");
		writeFileSync(
			loader,
			`import { registerHooks } from "node:module";\n` +
				`const redirects = new Map(${JSON.stringify(redirects)});\n` +
				`registerHooks({ resolve(specifier, context, nextResolve) {\n` +
				`  const resolved = nextResolve(specifier, context);\n` +
				`  const wrapper = redirects.get(resolved.url);\n` +
				`  if (wrapper && specifier !== resolved.url) return { url: wrapper, shortCircuit: true };\n` +
				`  return resolved;\n` +
				`} });\n`,
		);
		const env = { NODE_OPTIONS: `--import=${pathToFileURL(loader).href}` };
		const cases = [
			["doctor", ["doctor", "--json"]],
			["catalog status", ["catalog", "status", "--json"]],
			["catalog validate", ["catalog", "validate", join(temp, "missing-catalog.json"), "--json"]],
			["keybindings plan", ["keybindings", "plan", "--json"]],
			["profile plan", ["profile", "plan", "--profile", "core", "--json"]],
			["self-update status", ["self-update", "status", "--json"]],
		];
		for (const [label, args] of cases) {
			const plain = run(["--jouzu-home", jouzuHome, ...args]);
			assert.equal(plain.stderr, "", `${label}: the machine path wrote to stderr`);
			assert.ok(!plain.stdout.includes("\u001b["), `${label}: the machine path emitted an ANSI escape`);
			assert.equal(
				plain.stdout,
				`${JSON.stringify(JSON.parse(plain.stdout), null, 2)}\n`,
				`${label}: stdout is not the serialized value`,
			);
			const hostile = run(["--jouzu-home", jouzuHome, ...args], { env });
			assert.equal(hostile.stdout, plain.stdout, `${label}: JSON output changed when the human renderer was poisoned`);
		}
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});

test("doctor reports a failed Pi import without loading interactive factories", () => {
	const temp = mkdtempSync(join(tmpdir(), "jouzu-doctor-import-"));
	try {
		const preload = join(temp, "unavailable-pi.mjs");
		writeFileSync(
			preload,
			`import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === "@earendil-works/pi-coding-agent") throw new Error("Pi import unavailable");
  return nextResolve(specifier, context);
}});
`,
		);
		const result = run(["doctor", "--json"], { env: { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` } });
		assert.equal(result.error, undefined);
		assert.equal(result.status, 1, result.stderr);
		assert.equal(result.stderr, "");
		const report = JSON.parse(result.stdout);
		assert.equal(report.healthy, false);
		assert.ok(
			report.issues.some(
				(issue) => issue.id === "pi.runtimeUnavailable" && /Pi import unavailable/.test(issue.message),
			),
		);
		const help = run(["--help"], { env: { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` } });
		assert.equal(help.status, 0, help.stderr);
		assert.match(help.stdout, /Usage:/);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
});
