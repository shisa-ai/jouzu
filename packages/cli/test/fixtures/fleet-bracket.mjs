/** Every worker must return a patch, and judges compare the whole pool. */
export function bracket(recipe) {
	const step = recipe.steps.find((s) => s.op === "select");
	Object.assign(step, { strategy: "tournament", checksFirst: false });
	recipe.limits.retries = 0;
	return recipe;
}
