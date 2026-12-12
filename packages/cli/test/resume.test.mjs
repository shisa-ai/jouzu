import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { jouzuResumeCommand, rewriteResumeHint, withJouzuOutput } from "../dist/runtime-output.js";

const sessionId = "01a02007-8a6e-753c-b232-babb4ba4f3d5";

test("rewrites Pi resume hints to the isolated Jouzu command", () => {
	assert.equal(
		rewriteResumeHint(
			`To resume this session: pi --session-dir '/home/example/Jouzu 上手' --session ${sessionId}\n`,
			"/home/example/Jouzu 上手",
		),
		`To resume this session: jz --session ${sessionId}\n`,
	);
});

test("preserves styling and the standalone command line with LF or CRLF", () => {
	for (const lineEnding of ["\n", "\r\n"]) {
		const heading = `\u001b[2mTo resume this session:\u001b[22m${lineEnding}`;
		assert.equal(
			rewriteResumeHint(
				`${heading}pi --agent-dir /tmp/agent --session-dir '/tmp/owner'\\''s sessions' --session ${sessionId}${lineEnding}`,
				"/tmp/owner's sessions",
			),
			`${heading}jz --session ${sessionId}${lineEnding}`,
		);
	}
});

test("custom session roots and external session files keep Pi's quoted targets", () => {
	const custom = `--session-dir '/tmp/owner'\\''s sessions' --session ${sessionId}`;
	const external = `--session 'C:\\Saved Files\\session.jsonl'`;
	assert.equal(jouzuResumeCommand(`pi ${custom}`, "/tmp/owner's sessions"), `jz --session ${sessionId}`);
	for (const args of [custom, external]) {
		assert.equal(jouzuResumeCommand(`pi --agent-dir '/some home' ${args}`, "/default"), `jz ${args}`);
	}
});

test("a physical session path still matches a symlinked default root", (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "jouzu-alias-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const alias = join(cwd, "alias");
	const physical = join(cwd, "sessions");
	mkdirSync(physical);
	symlinkSync(physical, alias, "junction");
	assert.equal(
		jouzuResumeCommand(`pi --session-dir '${physical}' --session ${sessionId}`, alias),
		`jz --session ${sessionId}`,
	);
});

test("does not rewrite unrelated Pi commands or incomplete hints", () => {
	const text = `Try pi --session ${sessionId}\nTo resume this session: pi --resume\n`;
	assert.equal(rewriteResumeHint(text), text);
});

test("adapts process-level Pi output only for the runtime operation", async () => {
	const processWrite = process.stdout.write;
	let captured = "";
	const captureWrite = (chunk) => {
		captured += String(chunk);
		return true;
	};
	process.stdout.write = captureWrite;
	try {
		await withJouzuOutput(async () => {
			process.stdout.write("\u001b]0;π - workspace\u0007");
			process.stdout.write(`To resume this session:\npi --session ${sessionId}\n`);
		});
		assert.equal(captured, `\u001b]0;π - workspace\u0007To resume this session:\njz --session ${sessionId}\n`);
		assert.equal(process.stdout.write, captureWrite);
	} finally {
		process.stdout.write = processWrite;
	}
});

test("embedded Pi shutdown prints a copyable Jouzu resume command", (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "jouzu-resume-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	// Run Pi's real shutdown in a child because it calls process.exit().
	const script = `
		import { join } from "node:path";
		import { InteractiveMode, SessionManager } from ${JSON.stringify(import.meta.resolve("@earendil-works/pi-coding-agent"))};
		import { withJouzuOutput } from ${JSON.stringify(new URL("../dist/runtime-output.js", import.meta.url).href)};
		const cwd = process.cwd();
		const sessionManager = SessionManager.create(cwd, join(cwd, "sessions"), { id: ${JSON.stringify(sessionId)} });
		sessionManager.appendMessage({ role: "user", content: "saved turn", timestamp: Date.now() });
		process.stdout.isTTY = true;
		const mode = {
			sessionManager,
			themeController: { disableAutoSync() {} },
			ui: { terminal: { async drainInput() {} } },
			stop() {},
			runtimeHost: { async dispose() {} },
		};
		await withJouzuOutput(() => InteractiveMode.prototype.shutdown.call(mode), { interactive: true });
	`;
	const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			FORCE_COLOR: "0",
			PI_CODING_AGENT_DIR: join(cwd, "agent"),
			PI_CODING_AGENT_SESSION_DIR: join(cwd, "sessions"),
		},
		timeout: 15_000,
	});
	assert.ifError(result.error);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout, `To resume this session:\njz --session ${sessionId}\n`);
});

test("the install-change warning renders the Jouzu command before terminal wrapping", (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "jouzu-update-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const script = `
		import { writeFileSync } from 'node:fs';
		import { join } from 'node:path';
		import { stripVTControlCharacters } from 'node:util';
		writeFileSync('package.json', JSON.stringify({version:'1.5.2',piConfig:{name:'pi'}}));
		const { InteractiveMode, SessionManager, initTheme } = await import(${JSON.stringify(import.meta.resolve("@earendil-works/pi-coding-agent"))});
		const { withPiUiLocalization } = await import(${JSON.stringify(new URL("../dist/pi-ui-localization.js", import.meta.url).href)});
		const { loadCatalog } = await import(${JSON.stringify(new URL("../dist/locale-catalog.js", import.meta.url).href)});
		initTheme('dark');
		const root = join(process.cwd(), 'saved sessions');
		process.env.PI_CODING_AGENT_SESSION_DIR = root;
		const sessionManager = SessionManager.create(process.cwd(), root, {id:'${sessionId}'});
		sessionManager.appendMessage({role:'user', content:'saved turn', timestamp:Date.now()});
		process.stdout.isTTY = true;
		writeFileSync('package.json', JSON.stringify({version:'1.10.0'}));
		const children = [];
		const mode = {sessionManager, ui:{requestRender(){}}, chatContainer:{addChild(c){children.push(c)}},
			showWarning(text){InteractiveMode.prototype.showWarning.call(this,text)}};
		const original = InteractiveMode.prototype.showWarning;
		await withPiUiLocalization(()=>loadCatalog('en'), async()=>{
			InteractiveMode.prototype.maybeShowInstallChangeWarning.call(mode);
			console.log(stripVTControlCharacters(children.at(-1).render(100).join(' ')));
		});
		if (InteractiveMode.prototype.showWarning !== original) throw new Error('warning handler not restored');
	`;
	const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
		cwd,
		encoding: "utf8",
		timeout: 15000,
		env: { ...process.env, PI_PACKAGE_DIR: cwd, PI_CODING_AGENT_DIR: join(cwd, "agent") },
	});
	assert.ifError(result.error);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /updated to 1\.10\.0/);
	assert.ok(result.stdout.replace(/\s+/g, " ").includes(`jz --session ${sessionId}`), result.stdout);
	assert.doesNotMatch(result.stdout, /--session-dir|--agent-dir|pi --session/);
});

test("passes machine-readable stdout through byte-exact", async () => {
	const processWrite = process.stdout.write;
	let captured = "";
	const captureWrite = (chunk) => {
		captured += String(chunk);
		return true;
	};
	process.stdout.write = captureWrite;
	try {
		const hint = `To resume this session:\npi --session-dir /tmp/sessions --session ${sessionId}\n`;
		const titleWrite = "\u001b]0;π - workspace\u0007";
		await withJouzuOutput(
			async () => {
				assert.equal(process.stdout.write, captureWrite);
				process.stdout.write(hint);
				process.stdout.write(titleWrite);
			},
			{ interactive: true, rewrite: false },
		);
		assert.equal(captured, hint + titleWrite);
		assert.equal(process.stdout.write, captureWrite);
	} finally {
		process.stdout.write = processWrite;
	}
});

test("output adapter forwards buffers, callbacks, and errors without replacing a successor", async () => {
	const original = process.stdout.write;
	const calls = [];
	const capture = function (...args) {
		calls.push({ receiver: this, args });
		return false;
	};
	process.stdout.write = capture;
	try {
		const bytes = Buffer.from("unchanged");
		const callback = () => {};
		await assert.rejects(
			withJouzuOutput(
				async () => {
					assert.equal(process.stdout.write(bytes, callback), false);
					assert.equal(process.stdout.write("ordinary text", "utf8", callback), false);
					throw new Error("operation failed");
				},
				{ interactive: true },
			),
			/operation failed/,
		);
		assert.equal(process.stdout.write, capture);
		assert.equal(calls[0].receiver, process.stdout);
		assert.equal(calls[0].args[0], bytes);
		assert.equal(calls[0].args[1], callback);
		assert.deepEqual(calls[1].args, ["ordinary text", "utf8", callback]);
		const successor = () => true;
		await withJouzuOutput(async () => {
			process.stdout.write = successor;
		});
		assert.equal(process.stdout.write, successor);
	} finally {
		process.stdout.write = original;
	}
});
