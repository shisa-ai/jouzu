import { catalogText, CatalogMessageId as Id } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import { fitTerminalText, sanitizeTerminalText } from "../terminal-layout.js";
import { changeRecipe, recipeSettings, settingRange } from "./library.js";

export interface FleetRecipeRow {
	name: string;
	summary: string;
	/** How many model calls it makes, such as "1–5 model calls". */
	calls?: string;
	/** What the recipe does and when to use it. */
	details?: string;
	definition: string;
	/** The saved file cannot be read. `details` says why. */
	unavailable?: boolean;
}

export interface FleetRunRow {
	id: string;
	label: string;
	status: string;
	details: string;
	actions: string[];
	/** Action names that depend on the run's state. */
	labels?: Record<string, string>;
}

/** Choices for one launch. Empty values mean the whole project and its own tests. */
export interface FleetLaunch {
	files?: string;
	checks?: string;
}

export interface FleetPaletteService {
	recipes(): FleetRecipeRow[];
	save(definition: string, previous?: string): void;
	preview(definition: string, task: string, launch?: FleetLaunch): Promise<string>;
	/** Returns the new run's ID. */
	start(definition: string, task: string, launch?: FleetLaunch): Promise<string>;
	test(definition: string): Promise<string>;
	runs(): FleetRunRow[];
	action(id: string, action: string): Promise<string>;
}

interface FleetRow {
	id?: string;
	label: string;
	value?: string;
	meta?: string;
	heading?: string;
	hint?: string;
	run(): void;
}

interface Page {
	title: string;
	rows: FleetRow[];
	details?: string;
	/** The form keeps edits until Save. */
	draft?: boolean;
	/** Rebuild from the service, or undefined if the subject is gone. */
	refresh?(): Page | undefined;
	back(): void;
}

interface WorkflowHost {
	show(): void;
	browse(id: string, message?: string): void;
	edit(text: string, commit: (value: string) => void): void;
	confirm(prompt: string, apply: () => void): void;
	perform(label: string, action: () => Promise<string>): void;
}

export class FleetPalette {
	page?: Page;
	/** The field open in the text editor. */
	editing = "";
	constructor(
		private readonly service: FleetPaletteService,
		private readonly catalog: CatalogBundle,
		private readonly host: WorkflowHost,
	) {}
	label(key: string, args?: Record<string, string>): string {
		return catalogText(this.catalog, `jouzu.cli.workflow.fleet.${key}`, args);
	}
	private show(page: Page): void {
		this.page = page;
		this.host.show();
	}
	/** Update an open page after a run changes, without moving the user off it. */
	refresh(): void {
		const next = this.page?.refresh?.();
		if (next) this.page = next;
	}
	/** A storage problem costs this section, not the agents and settings beside it. */
	private guarded(heading: string, rows: () => FleetRow[]): FleetRow[] {
		let items: FleetRow[];
		try {
			items = rows();
		} catch (e) {
			const details = e instanceof Error ? e.message : String(e);
			const title = this.label("unavailable");
			const show = () =>
				this.show({
					title,
					details,
					back: () => this.host.browse(`${heading}-error`),
					rows: [{ id: "back", label: this.label("back"), run: () => this.host.browse(`${heading}-error`) }],
				});
			items = [{ id: `${heading}-error`, label: title, value: details, hint: this.view(), run: show }];
		}
		if (items[0]) items[0].heading = this.label(heading);
		return items;
	}
	private view() {
		return this.label("open");
	}
	recipes(): FleetRow[] {
		return this.guarded("recipes", () => [
			...this.service.recipes().map((recipe) => ({
				id: `recipe:${recipe.name}`,
				label: fitTerminalText(sanitizeTerminalText(recipe.name), 18),
				value: recipe.summary,
				...(recipe.calls ? { meta: recipe.calls } : {}),
				hint: this.view(),
				run: () => this.recipe({ ...recipe }),
			})),
			{
				id: "new-recipe",
				label: this.label("new"),
				hint: catalogText(this.catalog, Id.paletteActionEdit),
				run: () => this.draft("new"),
			},
		]);
	}
	groups(): FleetRow[] {
		return this.guarded("groups", () =>
			this.service.runs().map((group) => ({
				id: `group:${group.id}`,
				label: fitTerminalText(sanitizeTerminalText(group.label), 18),
				value: group.status,
				hint: catalogText(this.catalog, Id.workflowHintInspectRun),
				run: () => this.group({ ...group }),
			})),
		);
	}
	private recipe(recipe: FleetRecipeRow): void {
		const title = sanitizeTerminalText(recipe.name);
		const back = () => this.host.browse(`recipe:${recipe.name}`);
		const actions: FleetRow[] = [
			{ id: "run", label: this.label("run"), run: () => this.assignment(recipe) },
			{
				id: "test",
				label: this.label("test"),
				value: this.label("testHelp"),
				run: () => this.host.perform(`${this.label("test")}: ${title}`, () => this.service.test(recipe.definition)),
			},
			{ id: "edit", label: this.label("edit"), run: () => this.draft("edit", recipe) },
			{ id: "duplicate", label: this.label("duplicate"), run: () => this.draft("duplicate", recipe) },
		];
		this.show({
			title,
			details: recipe.details ?? recipe.summary,
			back,
			rows: recipe.unavailable ? [{ id: "back", label: this.label("back"), run: back }] : actions,
		});
	}
	/** A text field whose row shows a placeholder while it is empty. */
	private field(
		label: string,
		value: string,
		empty = "",
		commit?: (value: string) => void,
	): FleetRow & { text: string } {
		const field = {
			id: label,
			label,
			text: value,
			get value() {
				return field.text.trim() ? field.text : empty;
			},
			hint: catalogText(this.catalog, Id.paletteActionEdit),
			run: () => {
				this.editing = label;
				this.host.edit(field.text, (text) => {
					// A rejected value never replaces the one in the form.
					commit?.(text);
					field.text = text;
				});
			},
		};
		return field;
	}
	private draft(operation: "new" | "edit" | "duplicate", recipe?: FleetRecipeRow): void {
		let definition = recipe?.definition ?? "{}";
		const title = `${this.label(operation)} ${sanitizeTerminalText(recipe?.name ?? "")}`.trim();
		const back = () => (recipe ? this.recipe(recipe) : this.host.browse("new-recipe"));
		const save: FleetRow = {
			id: "save",
			label: catalogText(this.catalog, Id.workflowRowSave),
			run: () => {
				const name: unknown = JSON.parse(definition)?.name;
				if (operation === "edit" && recipe) this.service.save(definition, recipe.definition);
				else this.service.save(definition);
				this.host.browse(
					`recipe:${name ?? recipe?.name}`,
					catalogText(this.catalog, Id.workflowMessageSaved, { agent: sanitizeTerminalText(String(name ?? "JSON")) }),
				);
			},
		};
		const build = (): Page => {
			const settings = recipeSettings(definition).map(({ key, value }) => {
				const label = this.label(`setting${key[0].toUpperCase()}${key.slice(1)}`);
				const empty = key === "checks" ? this.label("automatic") : "";
				return this.field(label, value, empty, (text) => {
					// The editor closes before an error shows, so the last valid draft stays on screen.
					const range = settingRange(key);
					try {
						definition = changeRecipe(definition, key, text);
					} catch (e) {
						throw range ? new Error(this.label("numberRange", range)) : e;
					}
					this.page = build();
				});
			});
			const json = this.field("JSON", definition, "", (text) => {
				definition = text;
				this.page = build();
			});
			Object.defineProperty(json, "value", { value: this.label("allSettings"), enumerable: true });
			return {
				title,
				draft: true,
				back,
				details: settings.length ? this.label("draftHelp") : `${this.label("draftHelp")}\n\n${definition}`,
				rows: [...settings, json, save],
			};
		};
		this.show(build());
	}
	private assignment(recipe: FleetRecipeRow): void {
		const title = sanitizeTerminalText(recipe.name);
		const task = this.field(catalogText(this.catalog, Id.workflowRowAssignment), "", this.label("assignmentEmpty"));
		const files = this.field(this.label("files"), "", this.label("filesEmpty"));
		const checks = this.field(this.label("checksField"), "", this.label("checksEmpty"));
		const launchRecipe = () => {
			const text = task.text;
			if (!text.trim()) throw new Error(catalogText(this.catalog, Id.workflowErrorWriteAssignment));
			const choices = { files: files.text, checks: checks.text };
			this.host.perform(`${this.label("preview")}: ${title}`, async () => {
				const preview = await this.service.preview(recipe.definition, text, choices);
				const launch = `${this.label("launch")} ${title}`;
				this.host.confirm(`${launch}?\n${text}\n\n${preview}`, () =>
					this.host.perform(launch, async () => {
						const id = await this.service.start(recipe.definition, text, choices);
						const run = this.service.runs().find((item) => item.id === id);
						if (run) this.group({ ...run });
						else this.host.browse(`recipe:${recipe.name}`);
						return this.label("launched");
					}),
				);
				return "";
			});
		};
		this.show({
			title: [this.label("run"), title].join(": "),
			back: () => this.recipe(recipe),
			details: this.label("assignmentHelp"),
			rows: [task, files, checks, { id: "preview", label: this.label("preview"), run: launchRecipe }],
		});
	}
	private group(group: FleetRunRow): void {
		this.show(this.groupPage(group));
	}
	private groupPage(group: FleetRunRow): Page {
		const back = () => this.host.browse(`group:${group.id}`);
		const title = sanitizeTerminalText(group.label);
		const find = () => this.service.runs().find((item) => item.id === group.id);
		const rows: FleetRow[] = group.actions.map((action) => {
			const label = group.labels?.[action] ?? this.label(action.toLowerCase());
			const operation = `${label}: ${title}`;
			const apply = () =>
				this.host.perform(operation, async () => {
					const current = find();
					if (!current?.actions.includes(action) || current.status !== group.status)
						throw new Error(this.label("stale"));
					const result = await this.service.action(group.id, action);
					const updated = find();
					if (updated) this.group({ ...updated });
					else back();
					return result;
				});
			const help = { Accept: "acceptHelp", Cancel: "cancelHelp", Replay: "replayHelp" }[action];
			return {
				id: action,
				label,
				...(help ? { value: this.label(help) } : {}),
				run: () => {
					if (["Pause", "Resume", "Replay"].includes(action)) apply();
					else this.host.confirm(`${operation}?`, apply);
				},
			};
		});
		rows.push({ id: "back", label: catalogText(this.catalog, Id.workflowRowBackToRuns), run: back });
		return {
			title,
			back,
			rows,
			details: group.details,
			refresh: () => {
				const current = find();
				return current ? this.groupPage({ ...current }) : undefined;
			},
		};
	}
}
