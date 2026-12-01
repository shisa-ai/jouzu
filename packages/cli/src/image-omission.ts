import { createHash } from "node:crypto";
import type { ExtensionContext, InlineExtension, SessionEntry } from "@earendil-works/pi-coding-agent";
import { catalogText, defaultCatalog } from "./cli-messages.js";
import { IMAGE_STATUS_KEY } from "./client-status.js";
import { protectedCommand } from "./human-messages.js";
import type { CatalogBundle } from "./locale-catalog.js";

/** Session entry holding the full set of omitted image digests; the latest entry wins. */
export const IMAGE_OMISSIONS_ENTRY = "jouzu-image-omissions";
/** Sent to the model in place of an omitted image. */
export const OMITTED_IMAGE_TEXT = "[image omitted: the provider rejected a request that included it]";

/** What RPC clients read: the last request rejected because of its images, and how many are omitted. */
export interface ImageStatus {
	version: 1;
	/** Present from an image rejection until a request succeeds; `images` is how many `/images omit` leaves out. */
	rejected?: { code: "image_rejected"; images: number };
	omitted: number;
}

interface ImageBlock {
	type: "image";
	data: string;
}
interface Message {
	role?: string;
	content?: unknown;
	stopReason?: string;
	errorMessage?: string;
	provider?: string;
	model?: string;
}
type Block = { type?: unknown; data?: unknown };

const isImage = (block: unknown): block is ImageBlock =>
	!!block && (block as Block).type === "image" && typeof (block as Block).data === "string";
const digest = (block: ImageBlock) => createHash("sha256").update(block.data).digest("hex");
const imagesIn = (message: Message): string[] =>
	Array.isArray(message.content) ? message.content.filter(isImage).map(digest) : [];

/** Statuses a provider answers with when it refuses the content of a request. */
const REJECTION_STATUS = new Set(["400", "413", "415", "422"]);

/**
 * A provider refused the request because of an image it carried. Providers only return text, so this
 * is the narrowest reading of it: an error that names an image and has a client error status. The
 * status is read only where Pi's provider adapters put it, so a number elsewhere in the text does not
 * count: rate limits and server errors are never image rejections.
 */
export function isImageRejection(errorMessage: string | undefined): boolean {
	if (!errorMessage || !/image/iu.test(errorMessage)) return false;
	// "400: …", "400 {…}", "OpenAI API error (400): …", or a Google response body.
	const status =
		/^\s*(\d{3})\b/u.exec(errorMessage) ??
		/^[^{\n]*\berror \((\d{3})\)/iu.exec(errorMessage) ??
		/^\s*\{\s*"error"\s*:\s*\{\s*"code"\s*:\s*(\d{3})\b/u.exec(errorMessage);
	if (status) return REJECTION_STATUS.has(status[1] ?? "");
	// Bedrock, then an OpenAI Responses stream that failed with an image error code.
	return /^Validation error:/u.test(errorMessage) || /^(?:Error Code )?\w*image\w*:/iu.test(errorMessage);
}

const rejectsImage = (message: Message) =>
	message.role === "assistant" && message.stopReason === "error" && isImageRejection(message.errorMessage);
const succeeded = (message: Message) =>
	message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted";
const modelOf = (message: Message) => `${message.provider}\0${message.model}`;

function messageOf(entry: SessionEntry): Message | undefined {
	if (entry.type === "message") return entry.message as Message;
	return entry.type === "custom_message" ? { role: "custom", content: entry.content } : undefined;
}

function omissionsOf(entry: SessionEntry): string[] | undefined {
	if (entry.type !== "custom" || entry.customType !== IMAGE_OMISSIONS_ENTRY) return undefined;
	const digests = (entry.data as { digests?: unknown } | undefined)?.digests;
	return Array.isArray(digests) ? digests.filter((item) => typeof item === "string") : [];
}

/** Images a message brings in as new input. Sending an omitted image again includes it. */
const isInput = (message: Message) => message.role !== "assistant" && message.role !== "toolResult";

interface BranchImages {
	omitted: Set<string>;
	/** Images each model accepted, by `modelOf`. */
	accepted: Map<string, Set<string>>;
	/** The image rejection no later request or `/images omit` settled, and the images present at that time. */
	failure?: { message: Message; present: Set<string> };
}

/** Read the state of a branch from its entries, so it survives a restart and follows the session tree. */
function readBranch(entries: readonly SessionEntry[]): BranchImages {
	let omitted = new Set<string>();
	let failure: BranchImages["failure"];
	const accepted: BranchImages["accepted"] = new Map();
	const present = new Set<string>();
	for (const entry of entries) {
		const digests = omissionsOf(entry);
		if (digests) {
			omitted = new Set(digests);
			if (digests.length) failure = undefined;
			continue;
		}
		const message = messageOf(entry);
		if (!message) continue;
		if (rejectsImage(message)) failure = { message, present: new Set(present) };
		else if (succeeded(message)) {
			failure = undefined;
			const known = accepted.get(modelOf(message)) ?? new Set<string>();
			for (const key of present) if (!omitted.has(key)) known.add(key);
			accepted.set(modelOf(message), known);
		}
		for (const key of imagesIn(message)) {
			present.add(key);
			if (isInput(message)) omitted.delete(key);
		}
	}
	return { omitted, accepted, ...(failure ? { failure } : {}) };
}

/** Whether a branch has an omission or an unsettled rejection, without reading any image. */
function hasImageState(entries: readonly SessionEntry[]): boolean {
	let failed = false;
	for (const entry of entries) {
		if (omissionsOf(entry)) return true;
		const message = messageOf(entry);
		if (message && rejectsImage(message)) failed = true;
		else if (message && succeeded(message)) failed = false;
	}
	return failed;
}

/**
 * A rejected image would be resent with every later request, so the session could never continue.
 * The runtime never drops content on its own: it reports the rejection, and the user decides with
 * `/images omit`, which leaves the rejected request's images out of later requests, except those the
 * model had already accepted. The session file keeps them; `/images restore` sends them again.
 */
export function createImageOmissionExtension(catalog: CatalogBundle = defaultCatalog()): InlineExtension {
	return {
		name: "jouzu-image-omission",
		factory(pi) {
			let omitted = new Set<string>();
			let rejected: string[] | undefined;
			let published = "";
			const text = (id: string, args?: Parameters<typeof catalogText>[2]) =>
				catalogText(catalog, `jouzu.cli.images.${id}`, args);
			// Print and JSON runs have no notices.
			const say = (ctx: Pick<ExtensionContext, "hasUI" | "ui">, message: string, type: "info" | "warning") => {
				if (ctx.hasUI) ctx.ui.notify(message, type);
				else console.error(message);
			};
			const publish = (ctx: Pick<ExtensionContext, "hasUI" | "mode" | "ui">) => {
				if (!ctx.hasUI || ctx.mode === "tui") return;
				const status: ImageStatus = {
					version: 1,
					...(rejected ? { rejected: { code: "image_rejected" as const, images: rejected.length } } : {}),
					omitted: omitted.size,
				};
				const json = JSON.stringify(status);
				if (json === published) return;
				published = json;
				ctx.ui.setStatus(IMAGE_STATUS_KEY, json);
			};
			/**
			 * The images `/images omit` leaves out after `failed`: those the request carried that its model
			 * had not accepted before, or every one it carried when the model had accepted them all.
			 */
			const suspects = (ctx: ExtensionContext, failed: Message, branch: BranchImages, present?: Set<string>) => {
				const context = ctx.sessionManager.buildSessionProjection().messages as Message[];
				const carried = [...new Set(context.flatMap(imagesIn))].filter(
					(key) => !omitted.has(key) && (!present || present.has(key)),
				);
				const accepted = branch.accepted.get(modelOf(failed));
				const unaccepted = carried.filter((key) => !accepted?.has(key));
				const images = unaccepted.length ? unaccepted : carried;
				return images.length ? images : undefined;
			};

			// The choice belongs to the branch it was made on: load it from the current branch at start and
			// again after navigating the session tree.
			const load = async (_event: unknown, ctx: ExtensionContext): Promise<void> => {
				const entries = ctx.sessionManager.getBranch();
				omitted = new Set();
				rejected = undefined;
				if (hasImageState(entries)) {
					const branch = readBranch(entries);
					omitted = branch.omitted;
					if (branch.failure) rejected = suspects(ctx, branch.failure.message, branch, branch.failure.present);
				}
				publish(ctx);
			};
			pi.on("session_start", load);
			pi.on("session_tree", load);

			pi.on("context", async (event) => {
				if (!omitted.size) return undefined;
				let changed = false;
				const messages = event.messages.map((message) => {
					const content = (message as Message).content;
					if (!Array.isArray(content) || !content.some((block) => isImage(block) && omitted.has(digest(block))))
						// Flow control identifies a message by its object, so an unaffected one is returned as it is.
						return message;
					changed = true;
					const blocks = content.map((block) =>
						isImage(block) && omitted.has(digest(block)) ? { type: "text" as const, text: OMITTED_IMAGE_TEXT } : block,
					);
					return { ...message, content: blocks } as typeof message;
				});
				return changed ? { messages } : undefined;
			});

			pi.on("message_end", async (event, ctx) => {
				const message = event.message as Message;
				// Flow control withholds new input whose content was changed, and the user asked to send it.
				if (omitted.size && isInput(message)) for (const key of imagesIn(message)) omitted.delete(key);
				if (rejectsImage(message)) {
					const images = suspects(ctx, message, readBranch(ctx.sessionManager.getBranch()));
					if (images) {
						rejected = images;
						const command = protectedCommand("/images omit");
						say(ctx, text("rejected", { command, count: images.length }), "warning");
					}
				} else if (succeeded(message)) rejected = undefined;
				publish(ctx);
			});

			pi.registerCommand("images", {
				description: text("description"),
				// Enter accepts an open suggestion before it submits, so a complete argument has none.
				getArgumentCompletions: (prefix) =>
					["omit", "restore"]
						.filter((value) => value !== prefix && value.startsWith(prefix))
						.map((value) => ({ value, label: value })),
				handler: async (args, ctx) => {
					const action = args.trim().toLowerCase();
					if (action === "omit") {
						if (!rejected?.length) {
							say(ctx, text("nothingRejected"), "info");
							return;
						}
						for (const key of rejected) omitted.add(key);
						const count = rejected.length;
						rejected = undefined;
						pi.appendEntry(IMAGE_OMISSIONS_ENTRY, { version: 1, digests: [...omitted] });
						say(ctx, text("omitted", { count }), "info");
					} else if (action === "restore") {
						if (!omitted.size) {
							say(ctx, text("nothingOmitted"), "info");
							return;
						}
						omitted = new Set();
						pi.appendEntry(IMAGE_OMISSIONS_ENTRY, { version: 1, digests: [] });
						say(ctx, text("restored"), "info");
					} else {
						say(
							ctx,
							text("usage", { omit: protectedCommand("/images omit"), restore: protectedCommand("/images restore") }),
							"info",
						);
						return;
					}
					publish(ctx);
				},
			});
		},
	};
}
