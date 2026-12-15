import { isUtf8 } from "node:buffer";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readlink, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { JouzuPaths } from "../paths.js";
import { validBranch } from "./git-stage.js";
import { generatedDirectories, type Inspection, openInspection, openWorkspace } from "./inspect.js";
import { type McpAction, requestMcp, type ServerPipe } from "./mcp.js";
import { networkHosts, openProxy } from "./network.js";

// A literal Git pathspec can still match a directory. Require one exact regular index entry.
const reviewScript = [
	"set -eo pipefail",
	'echo "ref: refs/heads/review" > /repo/HEAD',
	"git=(/usr/bin/git --git-dir=/repo --work-tree=/work --no-pager --literal-pathspecs --no-optional-locks)",
	`"\${git[@]}" ls-files --stage -z -- "$1" | (`,
	"  IFS= read -r -d '' entry",
	`  [[ "$entry" =~ ^100(644|755)\\ [0-9a-f]+\\ 0$'\\t' ]]`,
	`  [[ "\${entry#*$'\\t'}" == "$1" ]]`,
	"  ! IFS= read -r -d '' extra",
	")",
	`if [[ $# == 4 ]]; then`,
	`  mkdir /tmp/objects`,
	`  export GIT_INDEX_FILE=/tmp/index GIT_OBJECT_DIRECTORY=/tmp/objects GIT_ALTERNATE_OBJECT_DIRECTORIES=/repo/objects`,
	`  cp /repo/index /tmp/index`,
	`  tree=$("\${git[@]}" write-tree)`,
	`  "\${git[@]}" diff-tree -r --no-renames --no-commit-id --raw -z "$4" "$tree" | (`,
	`    IFS= read -r -d '' change`,
	`    IFS= read -r -d '' path`,
	`    [[ "$path" == "$1" && ( "$change" == ":100644 100644 $2 $3 M" || "$change" == ":100755 100755 $2 $3 M" ) ]]`,
	`    if IFS= read -r -d '' extra; then exit 1; fi`,
	`  )`,
	`  echo "$tree"`,
	`  rest=$1 dir=`,
	`  while true; do`,
	`    id=$("\${git[@]}" rev-parse --verify "$tree:$dir")`,
	`    printf '%s ' "$id"`,
	`    "\${git[@]}" cat-file tree "$id" | base64 -w0`,
	`    echo`,
	`    [[ "$rest" == */* ]] || break`,
	`    dir=\${dir:+$dir/}\${rest%%/*}`,
	`    rest=\${rest#*/}`,
	`  done`,
	`  exit 0`,
	`fi`,
	`if [[ $# == 3 ]]; then`,
	`  entry=$("\${git[@]}" ls-files --stage -- "$1")`,
	`  [[ "$entry" == "100644 $2 0"$'\\t'* || "$entry" == "100755 $2 0"$'\\t'* ]]`,
	`  cp /repo/index /tmp/index`,
	`  export GIT_INDEX_FILE=/tmp/index`,
	`  "\${git[@]}" update-index --cacheinfo "\${entry:0:6}" "$3" "$1"`,
	`  exec base64 -w0 /tmp/index`,
	`fi`,
	`exec "\${git[@]}" diff --full-index --no-ext-diff --no-textconv --ignore-submodules=all -- "$1"`,
].join("\n");

// Shell commands see only a filtered export. Review runs a fixed offline command with read-only descriptors.
type Operation =
	| { source: string; shared?: string; command: string; proxy?: string; pipe?: ServerPipe; capture?: boolean }
	| { name: string; file: number; index: number; objects: number; stage?: [string, string] | [string, string, string] };
const MiB = 1024 * 1024;
function processLimits() {
	const timeout = process.env.JOUZU_SANDBOX_TIMEOUT ?? "120";
	if (!/^[1-9]\d{0,3}$/.test(timeout) || Number(timeout) > 3600) throw new Error("SANDBOX_INVALID_TIMEOUT");
	return Object.freeze({
		timeoutSeconds: Number(timeout),
		outputBytes: MiB,
		tmpBytes: 256 * MiB,
		workBytes: 512 * MiB,
		tasksPerUser: 256,
		addressSpaceBytes: 4096 * MiB,
		fileBytes: 128 * MiB,
		openFiles: 1024,
		coreBytes: 0,
		copyBytes: 128 * MiB,
		copyEntries: 20000,
	});
}
async function execute(
	operation: Operation,
	limits: ReturnType<typeof processLimits>,
	signal?: AbortSignal,
): Promise<string> {
	const proxy = "proxy" in operation ? operation.proxy : undefined;
	const pipe = "pipe" in operation ? operation.pipe : undefined;
	if (signal?.aborted) throw new Error("SANDBOX_CANCELLED");
	const args = [
		"--unshare-all",
		"--unshare-user",
		"--disable-userns",
		"--new-session",
		"--die-with-parent",
		"--cap-drop",
		"ALL",
		"--ro-bind",
		"/usr/bin",
		"/usr/bin",
		"--ro-bind",
		"/usr/lib",
		"/usr/lib",
		"--ro-bind-try",
		"/usr/lib64",
		"/usr/lib64",
		"--ro-bind",
		"/usr/share",
		"/usr/share",
		"--ro-bind-try",
		"/usr/include",
		"/usr/include",
		"--symlink",
		"usr/bin",
		"/bin",
		"--symlink",
		"usr/lib",
		"/lib",
		"--symlink",
		"usr/lib64",
		"/lib64",
		"--proc",
		"/proc",
		"--dev",
		"/dev",
		"--size",
		String(limits.tmpBytes),
		"--tmpfs",
		"/tmp",
		"--dir",
		"/tmp/home",
		...("source" in operation ? ["--ro-bind", operation.source, "/src"] : []),
		...("shared" in operation && operation.shared ? ["--ro-bind", operation.shared, "/shared"] : []),
		"--size",
		String(limits.workBytes),
		"--tmpfs",
		"/work",
		...("file" in operation
			? [
					"--ro-bind",
					"/proc/self/fd/3",
					`/work/${operation.name}`,
					"--ro-bind",
					"/proc/self/fd/4",
					"/repo/index",
					"--ro-bind",
					"/proc/self/fd/5",
					"/repo/objects",
					"--dir",
					"/repo/refs",
				]
			: []),
		"--chdir",
		"/work",
		"--clearenv",
		"--setenv",
		"HOME",
		"/tmp/home",
		"--setenv",
		"PATH",
		"/usr/bin",
		"--setenv",
		"LANG",
		"C.UTF-8",
		...(proxy
			? [
					"--ro-bind",
					proxy,
					"/connect.sock",
					"--ro-bind",
					"/etc/ssl/certs/ca-certificates.crt",
					"/etc/ssl/certs/ca-certificates.crt",
					"--setenv",
					"HTTPS_PROXY",
					"http://127.0.0.1:8181",
					"--setenv",
					"https_proxy",
					"http://127.0.0.1:8181",
					"--setenv",
					"SSL_CERT_FILE",
					"/etc/ssl/certs/ca-certificates.crt",
				]
			: []),
		"--",
		"/usr/bin/prlimit",
		`--nproc=${limits.tasksPerUser}`,
		`--as=${limits.addressSpaceBytes}`,
		`--fsize=${limits.fileBytes}`,
		`--core=${limits.coreBytes}`,
		`--nofile=${limits.openFiles}`,
		"--",
		"/bin/bash",
		"--noprofile",
		"--norc",
		"-c",
		"file" in operation
			? reviewScript
			: [
					...(proxy
						? [
								"socat TCP4-LISTEN:8181,bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:/connect.sock &",
								"bridge=$!",
								"for i in {1..100}; do if (echo >/dev/tcp/127.0.0.1/8181) 2>/dev/null; then break; fi; sleep 0.01; done",
								'kill -0 "$bridge" && (echo >/dev/tcp/127.0.0.1/8181) || exit 125',
							]
						: []),
					'cp -R /src/. . && exec /bin/bash --noprofile --norc -c "$1"',
				].join("\n"),
		"jouzu",
		"file" in operation ? operation.name : operation.command,
		...("file" in operation && operation.stage ? operation.stage : []),
	];
	return new Promise((resolve, reject) => {
		const child = spawn("/usr/bin/bwrap", args, {
			// A startup helper can still be waiting on the launcher before --die-with-parent takes effect.
			detached: true,
			cwd: "/",
			env: {},
			stdio: [
				pipe ? "pipe" : "ignore",
				"pipe",
				"pipe",
				...("file" in operation ? [operation.file, operation.index, operation.objects] : []),
			],
		});
		let failure: string | undefined;
		const chunks: Buffer[] = [];
		const capture = "capture" in operation && operation.capture;
		const errors: Buffer[] = [];
		let length = 0;
		const stop = (reason: string) => {
			if (failure) return;
			failure = reason;
			if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {
				child.kill("SIGKILL");
			}
		};
		const abort = () => stop("SANDBOX_CANCELLED");
		const timer = setTimeout(() => stop("SANDBOX_TIMEOUT"), limits.timeoutSeconds * 1000);
		signal?.addEventListener("abort", abort, { once: true });
		const collect = (data: Buffer, stderr = false) => {
			if (stderr && "file" in operation) return;
			length += data.length;
			if (length > limits.outputBytes) stop("SANDBOX_OUTPUT_LIMIT");
			else if (pipe) {
				if (stderr) pipe.onStderr(data);
				else pipe.onStdout(data);
			} else if (capture && stderr) errors.push(data);
			else chunks.push(data);
		};
		child.stdout?.on("data", (data) => collect(data));
		child.stderr?.on("data", (data) => collect(data, true));
		if (pipe && !child.stdin) stop("SANDBOX_BACKEND_UNAVAILABLE");
		if (pipe && child.stdin) {
			const stdin = child.stdin;
			stdin.on("error", () => stop("SANDBOX_MCP_FAILED"));
			pipe.ready({
				write: (data) => {
					stdin.write(data);
				},
				closeStdin: () => stdin.end(),
				close: () => stop("SANDBOX_MCP_CLOSED"),
				exited: new Promise<void>((done) => child.once("close", () => done())),
			});
		}
		child.once("error", () => {
			failure ??= "SANDBOX_BACKEND_UNAVAILABLE";
		});
		child.once("close", (code) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			if (failure) return reject(new Error(failure));
			const output = Buffer.concat(chunks);
			if (code !== 0) return reject(new Error(`SANDBOX_EXIT_${code}: ${capture ? Buffer.concat(errors) : output}`));
			if (capture && (!isUtf8(output) || output.includes(0))) return reject(new Error("SANDBOX_INVALID_TEXT"));
			resolve(output.toString());
		});
	});
}
// The pipe closes even on SIGKILL. Work relative to the pinned cwd, never sweep /tmp by name.
async function guardCopy(directory: string) {
	const script = [
		"[[ -x /usr/bin/rm && -x /usr/bin/rmdir ]] || exit 1",
		"printf ready",
		"IFS= read -r _ || :",
		"/usr/bin/rm -rf -- project shared connect.sock || exit 1",
		'[[ . -ef "$1" ]] && /usr/bin/rmdir -- "$1"',
	].join("\n");
	const guard = spawn("/usr/bin/bash", ["--noprofile", "--norc", "-c", script, "jouzu", directory], {
		cwd: directory,
		env: {},
		detached: true,
		stdio: ["pipe", "pipe", "ignore"],
	});
	const exited = new Promise<boolean>((done) => guard.once("close", (code) => done(code === 0)));
	await new Promise<void>((ready, reject) => {
		guard.once("error", reject);
		guard.stdout.once("data", () => ready());
		guard.once("close", () => reject(new Error("SANDBOX_BACKEND_UNAVAILABLE")));
	});
	return async () => {
		guard.stdin.end();
		if (!(await exited)) throw new Error("SANDBOX_CLEANUP_FAILED_EFFECTS_UNKNOWN");
	};
}
export async function openRestricted(
	directory: string,
	paths: JouzuPaths,
	profile: "restricted" | "workspace" = "restricted",
) {
	const limits = processLimits();
	const omit = new Set(generatedDirectories);
	const include = process.env.JOUZU_SANDBOX_INCLUDE;
	if (include)
		for (const name of include.split(",")) if (!omit.delete(name)) throw new Error("SANDBOX_INVALID_INCLUDE");
	const network = process.env.JOUZU_SANDBOX_NETWORK ?? (profile === "workspace" ? "public-443" : "off");
	if (network !== "off" && network !== "public-443") throw new Error("SANDBOX_INVALID_NETWORK");
	const hosts = networkHosts(network, process.env.JOUZU_SANDBOX_HOSTS);
	const git = process.env.JOUZU_SANDBOX_GIT ?? "off";
	if (git !== "off" && git !== "diff" && git !== "stage" && git !== "commit") throw new Error("SANDBOX_INVALID_GIT");
	function identity() {
		const { JOUZU_SANDBOX_BRANCH: branch, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email } = process.env;
		if (
			!branch ||
			!name?.trim() ||
			!email ||
			!validBranch(branch) ||
			/[\p{Cc}<>]/u.test(name + email) ||
			!/^\S+@\S+$/.test(email) ||
			name.length + email.length > 256
		)
			throw new Error("SANDBOX_INVALID_GIT_IDENTITY");
		return { branch, author: `${name.trim()} <${email}>` };
	}
	const commitIdentity = git === "commit" ? identity() : undefined;
	const server = process.env.JOUZU_SANDBOX_MCP;
	if (server !== undefined && (!server.trim() || Buffer.byteLength(server) > 8192))
		throw new Error("SANDBOX_MCP_INVALID");
	const workspace = await openWorkspace(directory, paths);
	const selected = process.env.JOUZU_SANDBOX_SHARED;
	let shared: typeof workspace | undefined;
	const readRoots: Inspection[] = [];
	async function closeRoots() {
		await Promise.all([workspace.close(), shared?.close(), ...readRoots.map((input) => input.close())]);
	}
	try {
		const configured = process.env.JOUZU_SANDBOX_READ_ROOTS;
		const roots: unknown = configured === undefined ? [] : JSON.parse(configured);
		if (
			!Array.isArray(roots) ||
			roots.length > 16 ||
			(profile === "restricted" && configured !== undefined && !roots.length)
		)
			throw new Error("SANDBOX_PATH_DENIED");
		if (profile === "workspace" && configured === undefined) {
			const parent = dirname(workspace.root);
			const input = await openInspection(parent, paths, true);
			readRoots.push(input);
			if (input.root !== parent) throw new Error("SANDBOX_PATH_DENIED");
		}
		const pinned = [workspace.root];
		for (const path of selected === undefined ? roots : [selected, ...roots]) {
			if (
				typeof path !== "string" ||
				!path.startsWith("/") ||
				pinned.some((root) => root === path || root.startsWith(`${path}/`) || path.startsWith(`${root}/`))
			)
				throw new Error("SANDBOX_PATH_DENIED");
			if (path === selected) {
				shared = await openWorkspace(path, paths);
				if (shared.root !== path) throw new Error("SANDBOX_PATH_DENIED");
			} else {
				const input = await openInspection(path, paths);
				readRoots.push(input);
				if (input.root !== path) throw new Error("SANDBOX_PATH_DENIED");
			}
			pinned.push(path);
		}
	} catch {
		await closeRoots();
		throw new Error("SANDBOX_PATH_DENIED");
	}
	async function shell(
		command: string,
		signal?: AbortSignal,
		options: { probe?: boolean; pipe?: ServerPipe; network?: "off"; capture?: boolean } = {},
	) {
		const { probe, pipe } = options;
		if (options.network !== undefined && options.network !== "off") throw new Error("SANDBOX_INVALID_NETWORK");
		const staging = await mkdtemp("/tmp/jz-source-");
		const source = join(staging, "project");
		let proxy: Awaited<ReturnType<typeof openProxy>> | undefined;
		let cleanup: Awaited<ReturnType<typeof guardCopy>> | undefined;
		try {
			cleanup = await guardCopy(staging);
			await mkdir(source);
			const extra = shared ? join(staging, "shared") : undefined;
			if (extra) await mkdir(extra);
			if (!probe) {
				const budget = { bytes: limits.copyBytes, entries: limits.copyEntries };
				try {
					await workspace.snapshot(source, omit, budget, signal);
					if (shared && extra) await shared.snapshot(extra, omit, budget, signal);
				} catch (error) {
					if (signal?.aborted) throw new Error("SANDBOX_CANCELLED");
					throw error;
				}
			}
			if (network === "public-443" && options.network !== "off") proxy = await openProxy(staging, hosts);
			return await execute(
				{ source, shared: extra, command, proxy: proxy?.path, pipe, capture: options.capture },
				limits,
				signal,
			);
		} finally {
			proxy?.close();
			if (!cleanup) await rm(staging, { recursive: true, force: true });
			else await cleanup();
		}
	}
	try {
		// Exercise an empty copy before staging project files. A successful launcher exit alone is not evidence of isolation.
		const namespaces = ["mnt", "user", "pid", "net", "ipc"].map((name) => `/proc/self/ns/${name}`);
		const host = await Promise.all(namespaces.map((path) => readlink(path)));
		const check = [
			"set -e",
			"[[ $PWD == /work && $HOME == /tmp/home && -d /src && ! -w /src && ! -w /usr/bin ]]",
			...(shared ? ["[[ -d /shared && ! -w /shared ]]"] : []),
			"[[ $(stat -f -c %T /work) == tmpfs && $(stat -f -c %T /tmp) == tmpfs ]]",
			"[[ -w /work && -w /tmp/home ]]",
			'grep -Eq "^CapEff:[[:space:]]+0+$" /proc/self/status',
			'grep -Eq "^NoNewPrivs:[[:space:]]+1$" /proc/self/status',
			`readlink ${namespaces.join(" ")}`,
		].join("\n");
		const actual = (await shell(check, undefined, { probe: true })).trimEnd().split("\n");
		if (
			actual.length !== host.length ||
			actual.some((id, i) => !/^\w+:\[\d+\]$/.test(id) || id === host[i] || id.split(":")[0] !== host[i].split(":")[0])
		)
			throw new Error("SANDBOX_BACKEND_UNAVAILABLE");
	} catch {
		await closeRoots();
		throw new Error("SANDBOX_BACKEND_UNAVAILABLE");
	}
	const lifetime = new AbortController();
	const pending = new Set<Promise<unknown>>();
	let closing: Promise<void> | undefined;
	async function run<T>(operation: () => Promise<T>) {
		if (lifetime.signal.aborted) throw new Error("SANDBOX_CLOSED");
		const task = operation();
		pending.add(task);
		try {
			return await task;
		} finally {
			pending.delete(task);
		}
	}
	async function shutdown() {
		lifetime.abort();
		await Promise.allSettled(pending);
		await closeRoots();
	}
	function readOnly(input: Inspection) {
		return {
			root: input.root,
			identity: input.identity,
			read: (path: string) => run(() => input.read(path)),
			list: (path: string) => run(() => input.list(path)),
		};
	}
	return {
		root: workspace.root,
		profile,
		shared: shared ? readOnly(shared) : undefined,
		readRoots: readRoots.map(readOnly),
		identity: workspace.identity,
		limits,
		omittedDirectories: [...omit],
		network,
		hosts,
		git,
		mcpDigest: server ? createHash("sha256").update(server).digest("hex") : undefined,
		mcp: server
			? (input: McpAction, abort?: AbortSignal) =>
					run(() => {
						const signal = abort ? AbortSignal.any([abort, lifetime.signal]) : lifetime.signal;
						return requestMcp(input, signal, (pipe) => shell(server, signal, { pipe }));
					})
			: undefined,
		commitIdentity,
		gitCommit: commitIdentity
			? (
					{ path, before, after, message }: { path: string; before: string; after: string; message: string },
					abort?: AbortSignal,
				) =>
					run(() => {
						const signal = abort ? AbortSignal.any([abort, lifetime.signal]) : lifetime.signal;
						return workspace.review(
							path,
							(name, file, index, objects, parent) => {
								if (!parent) throw new Error("SANDBOX_PATH_DENIED");
								return execute({ name, file, index, objects, stage: [before, after, parent] }, limits, signal);
							},
							{ before, after, signal, commit: { ...commitIdentity, message } },
						);
					})
			: undefined,
		gitStage:
			git === "stage" || git === "commit"
				? (path: string, before: string, after: string, abort?: AbortSignal) =>
						run(() => {
							const signal = abort ? AbortSignal.any([abort, lifetime.signal]) : lifetime.signal;
							return workspace.review(
								path,
								(name, file, index, objects) =>
									execute({ name, file, index, objects, stage: [before, after] }, limits, signal),
								{ before, after, signal },
							);
						})
				: undefined,
		gitDiff:
			git !== "off"
				? (path: string, signal?: AbortSignal) =>
						run(() =>
							workspace.review(path, (name, file, index, objects) =>
								execute(
									{ name, file, index, objects },
									limits,
									signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
								),
							),
						)
				: undefined,
		read: (path: string) => run(() => workspace.read(path)),
		list: (path: string) => run(() => workspace.list(path)),
		write: (path: string, content: string) => run(() => workspace.write(path, content)),
		edit: (...args: Parameters<typeof workspace.edit>) => run(() => workspace.edit(...args)),
		close: () => (closing ??= shutdown()),
		shell: (command: string, signal?: AbortSignal, restriction?: "off", stdoutPath?: string) =>
			run(() => {
				const stop = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
				if (stdoutPath === undefined) return shell(command, stop, { network: restriction });
				return workspace.generate(
					stdoutPath,
					() => shell(command, stop, { network: restriction, capture: true }),
					stop,
				);
			}),
	};
}
export type Restricted = Awaited<ReturnType<typeof openRestricted>>;
