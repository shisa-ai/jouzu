import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const cli = resolve(import.meta.dirname, "../packages/cli");
const dest = join(cli, "dist/sandbox");
mkdirSync(dest, { recursive: true });
for (const helper of ["inspect", "command"]) {
	for (const os of ["windows", "darwin"])
		for (const arch of ["amd64", "arm64"]) {
			const output = join(
				dest,
				`${helper}-${os === "windows" ? "win32" : os}-${arch === "amd64" ? "x64" : arch}${os === "windows" ? ".exe" : ""}`,
			);
			execFileSync("go", ["build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w -buildid=", "-o", output, "."], {
				cwd: join(cli, "native", helper),
				timeout: 300000,
				stdio: "inherit",
				env: {
					...process.env,
					GOOS: os,
					GOARCH: arch,
					GOTOOLCHAIN: "go1.27.3",
					CGO_ENABLED: "0",
					GOWORK: "off",
					GOENV: "off",
					GOFLAGS: "",
				},
			});
			chmodSync(output, 0o755);
		}
}
