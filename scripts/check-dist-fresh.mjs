#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { compiledExtensionResources } from "./compile-release-extensions.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = resolve(root, "packages", "cli");

function walk(dir) {
	const entries = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) entries.push(...walk(path));
		else entries.push(path);
	}
	return entries;
}

function mtime(path) {
	return statSync(path).mtimeMs;
}

function maxMtime(paths) {
	return Math.max(...paths.map(mtime));
}

function assertFresh(source, output, label) {
	if (!existsSync(output)) {
		console.error(`stale dist: ${label} is missing (${output}); run npm run build`);
		process.exit(1);
	}
	if (maxMtime(source) > mtime(output)) {
		console.error(`stale dist: ${label} sources are newer than ${output}; run npm run build`);
		process.exit(1);
	}
}

function assertTreeFresh(sourceRoot, outputRoot, label) {
	for (const source of walk(sourceRoot)) {
		const relativePath = relative(sourceRoot, source);
		assertFresh([source], join(outputRoot, relativePath), `${label} ${relativePath}`);
	}
}

const src = walk(join(cli, "src")).filter((path) => path.endsWith(".ts"));
for (const source of src) {
	const relativePath = relative(join(cli, "src"), source).replace(/\.ts$/, ".js");
	assertFresh([source], join(cli, "dist", relativePath), `compiled CLI ${relativePath}`);
}
assertFresh([join(root, "upstream", "pi.lock.json")], join(cli, "dist", "pi.lock.json"), "Pi lock");
assertTreeFresh(join(cli, "profiles"), join(cli, "dist", "profiles"), "bundled profile");
assertTreeFresh(join(cli, "catalog"), join(cli, "dist", "catalog"), "catalog schema");
assertTreeFresh(join(cli, "locales"), join(cli, "dist", "locales"), "locale catalog");
assertFresh(
	[join(cli, "release-extensions.json")],
	join(cli, "dist", "release-extensions.json"),
	"release extension manifest",
);

/** Module sources of an installed package, without its dependencies, declarations, or Jouzu bundles. */
function packageModuleSources(dir) {
	const sources = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name !== "node_modules") sources.push(...packageModuleSources(path));
		} else if (/\.[cm]?[jt]s$/u.test(entry.name) && !/\.d\.[cm]?ts$|\.jouzu\.mts$/u.test(entry.name)) {
			sources.push(path);
		}
	}
	return sources;
}

const releaseManifest = JSON.parse(readFileSync(join(cli, "release-extensions.json"), "utf8"));
for (const record of releaseManifest.packages) {
	const packageRoot = join(cli, "node_modules", ...record.name.split("/"));
	const resources = compiledExtensionResources(record);
	if (resources.length === 0) continue;
	const sources = packageModuleSources(packageRoot);
	for (const [, compiled] of resources) {
		assertFresh(sources, join(packageRoot, compiled), `release extension bundle ${record.name}/${compiled}`);
	}
}
console.log("dist is fresh");
