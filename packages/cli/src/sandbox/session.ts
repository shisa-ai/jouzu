import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import type { JouzuPaths } from "../paths.js";
import {
	type Access,
	allow,
	createCaches,
	decide,
	hiddenBelow,
	matching,
	type Policy,
	projectPolicy,
	type Rule,
} from "./policy.js";
import { type Grant, type Mode, newGrant, savedAccess } from "./saved.js";
import { type ShellLimits, shellLimits } from "./shell.js";

export interface Change {
	/** null means a new file; undefined means an existing file without a preview. */
	before: string | null | undefined;
	after: string;
}
export interface Request {
	access: Access;
	path: string;
	/** The request covers everything below the path too, such as a search or a command's access. */
	deep?: boolean;
	/** Why the agent wants it, in its own words. */
	reason?: string;
	changes?: readonly Change[];
	/** The exact foreground command requesting access. A write target is a folder. */
	command?: string;
}
/** What the user is shown: the request, what makes it special, and the folders an answer can cover. */
export interface Question extends Request {
	kind: "outside" | "secret";
	folders: readonly string[];
}
export type Answer =
	| { allow: "once" }
	| { allow: "session" | "project"; folder: string }
	| { allow: "everything" }
	| { deny: string | undefined };
export type Ask = (question: Question, signal?: AbortSignal) => Promise<Answer | undefined>;

/** What a child agent starts with: the parent's rules at that moment. */
export interface SandboxSnapshot {
	policy: Policy;
	mode: Mode;
	stateDir: string;
}

const maxFolders = 6;

/** A missing folder is offered too: allowing it creates it, so a command can use it. */
function folderOf(path: string) {
	return statSync(path, { throwIfNoEntry: false })?.isDirectory() ? path : dirname(path);
}

export class Sandbox {
	private policy: Policy;
	private once = new Map<string, Rule[]>();
	private temporary: Grant[] = [];
	private saved: ReturnType<typeof savedAccess> | undefined;
	private folders: Grant[] = [];
	private asking: Ask | undefined;
	private launchMode: Mode | undefined;
	private queue: Promise<unknown> = Promise.resolve();
	private listeners = new Set<() => void>();
	root = "";
	mode: Mode = "ask";
	/** A saved choice was applied at the start, so the session should say so. */
	restored: { mode: boolean; folders: number; damaged: boolean } = { mode: false, folders: 0, damaged: false };

	private constructor(
		private readonly stateDir: string,
		policy: Policy,
	) {
		this.policy = policy;
	}

	/** A session in a folder the user started Jouzu in. `mode` is the choice for this launch only. */
	static open(folder: string, paths: JouzuPaths, mode?: Mode) {
		const sandbox = new Sandbox(paths.stateDir, { read: "allow", write: "ask", rules: [] });
		sandbox.start(folder, paths, mode);
		return sandbox;
	}

	/** A child agent has the parent's rules and nobody to ask. */
	static child({ policy, mode, stateDir }: SandboxSnapshot) {
		const sandbox = new Sandbox(stateDir, policy);
		sandbox.mode = mode;
		return sandbox;
	}

	/** Begin in a folder. The mode given at launch holds for every folder this launch opens. */
	start(folder: string, paths: JouzuPaths, mode = this.launchMode) {
		this.launchMode = mode;
		this.root = realpathSync.native(folder);
		createCaches();
		this.policy = projectPolicy(this.root, paths);
		this.saved = savedAccess(paths.stateDir, this.root);
		const saved = this.saved.load();
		this.folders = saved.folders;
		this.once.clear();
		this.temporary = [];
		this.mode = mode ?? saved.mode ?? "ask";
		this.restored = {
			mode: mode === undefined && saved.mode !== undefined,
			folders: saved.folders.length,
			damaged: saved.damaged ?? false,
		};
		this.changed();
	}

	private effective(once: readonly Rule[] = []): Policy {
		const grants = [...this.folders, ...this.temporary].flatMap(({ path, access }) => this.granted(path, access));
		return { ...this.policy, rules: [...this.policy.rules, ...grants, ...once] };
	}

	/** Reading a folder was only asked about because of the secrets in it, so the answer covers those. */
	private granted(path: string, access: Access) {
		const secrets = access === "read" ? hiddenBelow(this.policy, path) : [];
		return [path, ...secrets].flatMap((each) => allow(each, access));
	}

	private changed() {
		for (const listener of this.listeners) listener();
	}

	onChange(listener: () => void) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	setAsk(ask: Ask | undefined) {
		this.asking = ask;
		if (!ask) this.endRequest();
	}

	canAsk() {
		return this.mode === "ask" && !!this.asking;
	}

	setMode(mode: Mode) {
		// `auto` lasts for this session, so the choice saved earlier stays.
		if (mode !== "auto") this.saved?.update((current) => ({ ...current, mode }));
		this.endRequest();
		this.mode = mode;
		this.changed();
	}

	grants() {
		return [
			...this.folders.map((grant) => ({ ...grant, scope: "project" as const })),
			...this.temporary.map((grant) => ({ ...grant, scope: "session" as const })),
		];
	}

	revoke(id: string) {
		const folders = this.folders.filter((grant) => grant.id !== id);
		if (folders.length !== this.folders.length) {
			this.saved?.update((current) => ({ ...current, folders: current.folders.filter((grant) => grant.id !== id) }));
			this.folders = folders;
		}
		this.temporary = this.temporary.filter((grant) => grant.id !== id);
	}

	snapshot(): SandboxSnapshot {
		return { policy: this.effective(), mode: this.mode, stateDir: this.stateDir };
	}

	endRequest() {
		this.once.clear();
	}

	/** Background jobs omit the command and never consume foreground approvals. */
	shell(command?: string): ShellLimits | undefined {
		const once = command ? this.once.get(command) : undefined;
		if (command) this.once.delete(command);
		return this.mode === "auto" ? undefined : shellLimits(this.effective(once), this.stateDir);
	}

	allows({ access, path, deep }: Pick<Request, "access" | "path" | "deep">) {
		if (this.mode === "auto") return true;
		const policy = this.effective();
		return decide(policy, access, path) === "allow" && !(deep && access === "read" && hiddenBelow(policy, path).length);
	}

	private question(request: Request): Question {
		const rule = matching(this.effective(), request.access, request.path);
		// A path with its own rule is asked about as one thing, not as part of the folder around it.
		if (rule && rule.decision !== "allow") return { ...request, kind: "secret", folders: [rule.path] };
		// Reading is open by default, so what is left to ask about is the secrets inside the folder.
		if (request.access === "read") return { ...request, kind: "secret", folders: [request.path] };
		const folders: string[] = [];
		for (
			let folder = request.command ? request.path : folderOf(request.path);
			folders.length < maxFolders;
			folder = dirname(folder)
		) {
			folders.push(folder);
			if (folder === homedir() || dirname(folder) === folder) break;
		}
		return { ...request, kind: "outside", folders };
	}

	/**
	 * Decide one request, asking the user if the rules say so. Returns why it was refused, or undefined
	 * when it may go ahead. One-time command access expires at the end of the agent run.
	 */
	async authorize(request: Request, options: { signal?: AbortSignal } = {}) {
		if (this.allows(request)) return undefined;
		const place = request.access === "read" ? `read ${request.path}` : `change ${request.path}`;
		if (this.mode === "deny")
			return `Sandbox: the user set /mode deny, so you may not ${place}. Work inside ${this.root || "the project folder"}, or finish and say what you could not do.`;
		if (!this.asking)
			return `Sandbox: you may not ${place}, and nobody can answer a question in this session. Work inside the project folder, or finish and report that this needs the user's permission.`;
		const turn = this.queue.then(async () => {
			// An answer given while this one waited may already cover it.
			if (this.allows(request)) return undefined;
			const question = this.question(request);
			const answer = options.signal?.aborted ? undefined : await this.asking?.(question, options.signal);
			if (!answer || options.signal?.aborted || !this.canAsk())
				return `Sandbox: the question was closed without an answer, so you may not ${place}.`;
			if ("deny" in answer)
				return `Sandbox: the user said no to this request to ${place}.${answer.deny ? ` They said: ${answer.deny}` : ""}`;
			this.settle(question, answer);
			return undefined;
		});
		this.queue = turn.catch(() => {});
		return turn;
	}

	private settle(question: Question, answer: Exclude<Answer, { deny: unknown }>) {
		if (answer.allow === "everything") return this.setMode("auto");
		const folder = answer.allow === "once" ? question.folders[0] : answer.folder;
		// Commands can only be given a folder that exists.
		if (question.kind === "outside" && question.access === "write" && !existsSync(folder))
			mkdirSync(folder, { recursive: true });
		if (answer.allow === "once") {
			if (question.command) {
				const rules = this.once.get(question.command) ?? [];
				this.once.set(question.command, [...rules, ...this.granted(folder, question.access)]);
			}
			return;
		}
		const grant = newGrant(folder, question.access);
		if (answer.allow === "session") this.temporary.push(grant);
		else {
			this.saved?.update((current) => ({ ...current, folders: [...current.folders, grant] }));
			this.folders.push(grant);
		}
		this.changed();
	}
}
