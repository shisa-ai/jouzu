import type { CodingProblem } from "./coding-small.js";
import { scriptedDiscovery } from "./discovery.js";
import type { Answer, Config, Request } from "./dispatch.js";
import { compile, type Recipe } from "./recipe.js";

export function stage(key: string) {
	return key.startsWith("worker-")
		? "generation"
		: key.startsWith("judge.") || key.startsWith("score.")
			? "judge"
			: key === "cross"
				? "cross-test"
				: key.split("-")[0];
}
export function scripted(root: string, definition: Recipe, problem?: CodingProblem): Config {
	const recipe = structuredClone(definition),
		plan = compile(recipe);
	const checks = Array.from({ length: 6 }, (_, i) => [
		"python3",
		"-I",
		"-B",
		"-c",
		`import sys;sys.path.insert(0,'.');from solution import result;assert result(${i})==${i}`,
	]);
	if (!problem) for (const name of Object.keys(recipe.suites)) recipe.suites[name] = checks;
	const files = problem?.files ?? { "solution.py": "def result(i): return -1\n" };
	const solution = problem?.solution ?? { "solution.py": "def result(i): return i\n" };
	const roles = Object.fromEntries(
		[...plan.roles].map(([id, access]) => [
			id,
			{
				model: "scripted",
				access,
				effort: "off",
				timeoutMs: 60000,
				context: 500000,
				output: 65536,
				revision: "1",
				instructions: "",
			},
		]),
	);
	function response({ key, prompt, revision }: Request): unknown {
		const { inputs, instruction, extra } = JSON.parse(prompt);
		if (/^(review|decide|confirm)-/.test(key) && revision) return scriptedDiscovery(key, instruction, revision);
		const scores = inputs.map((i: { checks: { passed: boolean }[] }) => i.checks.filter((c) => c.passed).length);
		if (key.startsWith("judge."))
			return { pick: scores.indexOf(Math.max(...scores)), reason: `Visible checks: ${scores.join(", ")}.` };
		if (key.startsWith("score.")) return { score: scores[0], reason: "Visible checks." };
		if (key === "cross") return { script: "import solution" };
		if (key === "plan")
			return {
				parts: Array.from({ length: extra }, (_, i) => ({
					task: "Implement one module.",
					paths: [i ? `part${i}.py` : "solution.py"],
				})),
			};
		if (key.startsWith("part-"))
			return { changes: { [extra[0]]: key === "part-0" ? solution["solution.py"] : "# module" } };
		if (problem && key === "integrated")
			return {
				changes: {
					...solution,
					...Object.fromEntries(
						Object.keys(inputs[0].files)
							.filter((k) => k !== "solution.py")
							.map((k) => [k, null]),
					),
				},
			};
		if (/^(challenge|investigate|synthesize)/.test(key))
			return { summary: "Inspect solution.py:1. Boundary behavior needs a check." };
		if (key.startsWith("worker-") && plan.kind !== "solo") {
			const slot = Number(key.slice(7));
			const limit = slot === plan.n - 1 && plan.kind === "compare" ? 6 : [4, 5, 4, 6][slot % 4];
			if (limit < 6)
				return {
					changes: problem
						? { "solution.py": `${files["solution.py"]}\n# attempt ${slot}\n` }
						: { "solution.py": `def result(i): return i if i < ${limit} else -1\n# slot ${slot}\n` },
				};
		}
		return { changes: solution };
	}
	const records = new Map<string, Answer>();
	return {
		root,
		recipe,
		roles,
		files,
		owner: { sessionId: "fixture", branchId: "test", id: "offline", revision: 1 },
		task: problem?.task ?? "Make result(i) return i for every integer.",
		driver: {
			async start(req) {
				const a = {
					text: JSON.stringify(response(req)),
					charge: { stage: stage(req.key), input: 0, cached: 0, output: 0, cost: 0, durationMs: 0, queueMs: 0 },
				};
				records.set(req.id, a);
				return a;
			},
			async recover(id) {
				const a = records.get(id);
				if (!a) throw Error("Missing child.");
				return a;
			},
		},
	};
}
