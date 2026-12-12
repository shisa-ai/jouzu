// Embedded in both pinned write implementations. Recursive mkdir can loop forever
// on Node 22 when mkdir returns ENOENT even though the parent exists (e.g. procfs).
export async function ensureWriteParent(dir, signal, mkdir, stat, dirname) {
	const pending = [];
	let current = dir;
	while (true) {
		if (signal?.aborted) throw new Error("Operation aborted");
		try {
			if (!(await stat(current)).isDirectory())
				throw Object.assign(new Error(`Not a directory: ${current}`), { code: "ENOTDIR" });
			break;
		} catch (error) {
			const parent = dirname(current);
			if (error.code !== "ENOENT" || current === parent) throw error;
			pending.push(current);
			current = parent;
		}
	}
	for (const path of pending.reverse()) {
		if (signal?.aborted) throw new Error("Operation aborted");
		try {
			await mkdir(path);
		} catch (error) {
			if (error.code !== "EEXIST" || !(await stat(path)).isDirectory()) throw error;
		}
	}
}
