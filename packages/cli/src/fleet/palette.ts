import { catalogText, CatalogMessageId as Id } from "../cli-messages.js";
import type { CatalogBundle } from "../locale-catalog.js";
import { fitTerminalText, sanitizeTerminalText } from "../terminal-layout.js";

export interface FleetRecipeRow {
	name: string;
	summary: string;
	definition: string;
}

export interface FleetRunRow {
	id: string;
	label: string;
	status: string;
	details: string;
	actions: string[];
}

export interface FleetPaletteService {
	recipes(): FleetRecipeRow[];
	save(definition: string, previous?: string): void;
	preview(definition: string, task: string): Promise<string>;
	start(definition: string, task: string): Promise<string>;
	test(definition: string): Promise<string>;
	runs(): FleetRunRow[];
	action(id: string, action: string): Promise<string>;
}

interface FleetRow {
	id?: string;
	label: string;
	value?: string;
	heading?: string;
	hint?: string;
	run(): void;
}

interface Page {
	title: string;
	rows: FleetRow[];
	details?: string;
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
	constructor(
		private readonly service: FleetPaletteService,
		private readonly catalog: CatalogBundle,
		private readonly host: WorkflowHost,
	) {}
	label(key: string): string {
		return catalogText(this.catalog, `jouzu.cli.workflow.fleet.${key}`);
	}
	private show(page: Page): void {
		this.page = page;
		this.host.show();
	}
	recipes(): FleetRow[] {
		const rows: FleetRow[] = this.service.recipes().map((recipe) => ({
			id: `recipe:${recipe.name}`,
			label: fitTerminalText(sanitizeTerminalText(recipe.name), 18),
			value: recipe.summary,
			hint: catalogText(this.catalog, Id.paletteActionView),
			run: () => this.recipe({ ...recipe }),
		}));
		rows.push({
			id: "new-recipe",
			label: this.label("new"),
			hint: catalogText(this.catalog, Id.paletteActionEdit),
			run: () => this.draft("new"),
		});
		rows[0].heading = this.label("recipes");
		return rows;
	}
	groups(): FleetRow[] {
		return this.service.runs().map((group, index) => ({
			id: `group:${group.id}`,
			heading: index === 0 ? this.label("groups") : undefined,
			label: fitTerminalText(sanitizeTerminalText(group.label), 18),
			value: group.status,
			hint: catalogText(this.catalog, Id.workflowHintInspectRun),
			run: () => this.group({ ...group }),
		}));
	}
	private recipe(recipe: FleetRecipeRow): void {
		const title = sanitizeTerminalText(recipe.name);
		this.show({
			title,
			details: recipe.summary,
			back: () => this.host.browse(`recipe:${recipe.name}`),
			rows: [
				{ label: this.label("run"), run: () => this.assignment(recipe) },
				{ label: this.label("edit"), run: () => this.draft("edit", recipe) },
				{ label: this.label("duplicate"), run: () => this.draft("duplicate", recipe) },
				{
					label: this.label("test"),
					run: () => this.host.perform(`${this.label("test")} ${title}`, () => this.service.test(recipe.definition)),
				},
			],
		});
	}
	private field(label: string, value: string): FleetRow {
		const field = {
			label,
			value,
			hint: catalogText(this.catalog, Id.paletteActionEdit),
			run: () =>
				this.host.edit(field.value, (text) => {
					field.value = text;
				}),
		};
		return field;
	}
	private draft(operation: "new" | "edit" | "duplicate", recipe?: FleetRecipeRow): void {
		const field = this.field("JSON", recipe?.definition ?? "{}");
		this.show({
			title: `${this.label(operation)} ${sanitizeTerminalText(recipe?.name ?? "")}`,
			back: () => (recipe ? this.recipe(recipe) : this.host.browse("new-recipe")),
			rows: [
				field,
				{
					label: catalogText(this.catalog, Id.workflowRowSave),
					run: () => {
						const definition = field.value ?? "";
						const parsed = JSON.parse(definition);
						if (operation === "edit" && recipe) this.service.save(definition, recipe.definition);
						else this.service.save(definition);
						this.host.browse(
							`recipe:${parsed?.name ?? recipe?.name}`,
							catalogText(this.catalog, Id.workflowMessageSaved, {
								agent: sanitizeTerminalText(String(parsed?.name ?? "JSON")),
							}),
						);
					},
				},
			],
		});
	}
	private assignment(recipe: FleetRecipeRow): void {
		const field = this.field(catalogText(this.catalog, Id.workflowRowAssignment), "");
		const title = sanitizeTerminalText(recipe.name);
		this.show({
			title: `${this.label("run")} ${title}`,
			back: () => this.recipe(recipe),
			rows: [
				field,
				{
					label: this.label("preview"),
					run: () => {
						const task = field.value ?? "";
						if (!task.trim()) throw new Error(catalogText(this.catalog, Id.workflowErrorWriteAssignment));
						this.host.perform(`${this.label("preview")} ${title}`, async () => {
							const preview = await this.service.preview(recipe.definition, task);
							const launch = `${this.label("launch")} ${title}`;
							this.host.confirm(`${launch}?\n${task}\n${preview}`, () =>
								this.host.perform(launch, async () => {
									const result = await this.service.start(recipe.definition, task);
									this.host.browse(`recipe:${recipe.name}`);
									return result;
								}),
							);
							return "";
						});
					},
				},
			],
		});
	}
	private group(group: FleetRunRow): void {
		const back = () => this.host.browse(`group:${group.id}`);
		const title = sanitizeTerminalText(group.label);
		const rows = group.actions.map((action) => {
			const label = this.label(action.toLowerCase());
			const operation = `${label} ${title} (${sanitizeTerminalText(group.id)})`;
			const apply = () =>
				this.host.perform(operation, async () => {
					const current = this.service.runs().find((item) => item.id === group.id);
					if (!current?.actions.includes(action) || current.status !== group.status)
						throw new Error(this.label("stale"));
					const result = await this.service.action(group.id, action);
					const updated = this.service.runs().find((item) => item.id === group.id);
					if (updated) this.group({ ...updated });
					else back();
					return result;
				});
			return {
				label,
				run: () => {
					if (["Pause", "Resume", "Replay"].includes(action)) apply();
					else this.host.confirm(`${operation}?`, apply);
				},
			};
		});
		rows.push({ label: catalogText(this.catalog, Id.workflowRowBackToRuns), run: back });
		this.show({ title, back, rows, details: `${group.label} · ${group.status} · ${group.id}\n${group.details}` });
	}
}
