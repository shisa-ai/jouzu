# Third-party notices

Jouzu distributes the following release-owned Pi extensions and their default runtime dependencies. License files and notices remain in each bundled package directory. `dist/release-extensions.json` records exact versions, source revisions, integrity values, resource entrypoints, and repository URLs.

| Package | Version or revision | License evidence |
| --- | --- | --- |
| `pi-schedule-prompt` | 0.5.1 | MIT; `LICENSE` |
| `@vanillagreen/pi-background-tasks` | `1ab9fef053de921ea9d1741bf547cfed47808147` (2.0.0) | MIT in `package.json`; `THIRD_PARTY_NOTICES.md` contains the upstream attribution and license text |
| `pi-webaio` | `f65ae726bc95c50dc0e2c5a0ea95c2cdfb9a1bc2` (1.0.5) | MIT; `LICENSE` |
| `pi-code-previews` | 0.1.36 | MIT; `LICENSE` |
| `@lhl/pi-tasks` | `ec7eb8625a98b15926fba7377f22614c12b524d7` | MIT; `LICENSE` |
| `pi-multiloop` | `4b79f551c901f85c73141025c42e1df0b818009b` (after v0.4.1) | MIT; `LICENSE` |
| `@sting8k/pi-vcc` | 0.13.1 | MIT; `LICENSE` |
| `pi-skill-dollar` | `d4225d96a9121a7d14735758464f18416b603d50` (v0.2.1) | MIT; `LICENSE` |
| `@napi-rs/canvas` | 1.2.1 | MIT; `LICENSE`; installed by npm with the target platform's native binding |
| `partial-json` | 0.1.7 | MIT; `LICENSE` |
| `esbuild` | 0.28.2 | MIT; `LICENSE.md` |
| `typebox` | 1.3.27 | MIT; `license` |
| `wreq-js` | 3.3.0 | MIT; `LICENSE` |

The bundled `pi-webaio` entrypoint supplies Jouzu's static `web_fetch` and `batch_web_fetch` tools without starting a browser. The package bundle also contains transitive dependencies. Their package metadata and included license or notice files remain with their source files under `node_modules`.

## Agent Client Protocol

| Package | Version | License evidence |
| --- | --- | --- |
| `@agentclientprotocol/sdk` | 2.12.0 | Apache-2.0; `LICENSE` |
| `zod` | 4.6.7 | MIT; `LICENSE` |

The inbound ACP adapter uses the SDK's stable v1 interface and Zod schema validation. Both packages are bundled with the CLI.

## CLI localization catalogs

| Package | Version | License evidence |
| --- | --- | --- |
| `@fluent/bundle` | 0.19.1 | Apache-2.0 in `package.json`; the package ships no separate license file |

The CLI renders its own interface text from the Fluent catalogs in `dist/locales/`. `@fluent/syntax` is a build and CI dependency only and is not distributed.

## Native sandbox helpers

`dist/sandbox/` includes Go executables for macOS and Windows. The command broker uses `golang.org/x/sys` v0.49.0. The Go runtime license and the license shared by `golang.org/x/sys` and `golang.org/x/net` are in `dist/textguard/licenses/GO-LICENSE.txt` and `dist/textguard/licenses/X-NET-LICENSE.txt`, respectively.

## Native TextGuard helper

`dist/textguard/` contains Linux, Windows, and macOS executables for x64 and
ARM64. `manifest.json` identifies their SHA-256 hashes, source snapshot, Go
toolchain, and scan policy. Build inputs and modifications are recorded in
`upstream/textguard/` in the Jouzu source repository.

`dist/textguard/licenses/` includes the Apache-2.0 TextGuard license, the Go
runtime and golang.org/x/net and golang.org/x/text licenses, the BurntSushi TOML
parser's COPYING file, and Unicode License V3. Embedded confusable and script
data retain Unicode 17.0.0 provenance; generated character classes use Unicode
15.0.0 properties. The helper does not include model-classification runtimes.

## Voice capture and transport

| Package | Version | License evidence |
| --- | --- | --- |
| `@picovoice/pvrecorder-node` | 1.2.9 | Apache-2.0 in `package.json`; source headers credit Copyright 2021–2023 Picovoice Inc. The npm package omits a separate license file; Jouzu's bundled `LICENSE` contains the Apache-2.0 terms. |
| `ws` | 8.23.1 | MIT; `LICENSE` |

PvRecorder's native binaries and JavaScript binding are distributed unchanged. They load only in the microphone helper process when voice capture or device enumeration is requested.

## Optional Cua Driver

Jouzu downloads [Cua Driver 0.76.3](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.76.3) (MIT, Cua AI, Inc.) only after approval on macOS. The signed application, `LICENSE` and `THIRD_PARTY_NOTICES.md` are installed together under `cua-driver-runtime` in Jouzu state. The release manifest in `dist/cua-driver-runtime.js` pins the archive and installed files.

## First-use Camoufox runtime

Jouzu does not distribute or install the following packages by default. The first `tff-fetch_url` or `tff-search_web` call installs them from the npm registry under Jouzu state using the exact versions and SHA-512 integrity values in `camoufox-runtime/package-lock.json`.

| Package | Version | License |
| --- | --- | --- |
| `@the-forge-flow/camoufox-pi` | 0.2.1 | MIT |
| `camoufox-js` | 0.13.0 | MPL-2.0 |
| `ua-parser-js` | 2.0.10 | AGPL-3.0-or-later |
| `impit` | 0.14.9 | Apache-2.0 |
| `playwright-core` | 1.62.1 | Apache-2.0 |
| `better-sqlite3` | 13.2.0 | MIT |
| `@sinclair/typebox` | 0.34.52 | MIT |

Camoufox downloads its browser binary on the first browser launch if the binary is absent. If `better-sqlite3` cannot load because of the host C or C++ library version, Jouzu launches Camoufox with WebGL disabled. `JOUZU_CAMOUFOX_LIBRARY_PATH` adds a compatible library directory only to the browser child.
