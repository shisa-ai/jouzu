# Jouzu architecture

This contributor overview maps the Jouzu codebase. The TypeScript sources and
their tests remain authoritative.

## Module map and dependency direction

Jouzu publishes one npm package (`jouzu`) from `packages/cli` and keeps its persistent interactive surfaces in the private `packages/session-ui` workspace. The CLI build compiles that workspace first and copies its JavaScript plus third-party notice under `dist/session-ui`; users do not install a second package. The CLI entry point remains `dist/cli.js`, compiled from `packages/cli/src/cli.ts`.

```text
cli.ts  (bootstrap: argument parsing, self-update, lazy main import)
  ├─ updater.ts          Jouzu self-update (verify/install/rollback)
  └─ main-cli.ts         command routing, profile setup, and runtime composition

Runtime modules composed by main-cli.ts:
  ├─ args.ts             argument parsing and usage/help
  ├─ paths.ts            platform path resolution (agent/state/cache roots)
  ├─ metadata.ts         loads bundled Pi lock metadata
  ├─ runtime.ts          profile selection + configurePiProcess
  │    └─ profile-manager.ts   strict profile-state reader, plan/apply
  ├─ profile-choice.ts   first-run Japanese support consent
  ├─ pi-import.ts        opt-in stock-Pi models/auth import
  ├─ model-catalog.ts    strict catalog parser and semantic validation
  ├─ model-catalog-sync.ts  bounded remote refresh and private last-known-good cache
  ├─ catalog-command.ts  catalog status, refresh, acceptance, and conformance commands
  ├─ release-extensions.ts  exact release manifest and runtime resource resolution
  ├─ camoufox-adapter.ts lazy release-owned rendered-browser registration
  ├─ profiles.ts         bundled profile loading
  ├─ profile-manager.ts  profile planning/application (see above)
  ├─ keybindings.ts      durable keybinding defaults
  ├─ flow-control/       input admission, automatic work, waits, and result delivery
  ├─ subagents/          child sessions, role configuration, and run storage
  ├─ workflow.ts         Agents and Runs views and workflow extension
  ├─ textguard*.ts       content scanning, admission, approvals, and review
  ├─ voice/              dictation capture, transcription, and editor integration
  ├─ shisa-link/         account sign-in, credentials, and onboarding
  ├─ mcp.ts              Pi MCP client integration and deferred tool discovery
  ├─ session-labels.ts   automatic session naming
  ├─ scrollback*.ts      terminal scrollback restoration and session observation
  ├─ work-dashboard-sources.ts  automatic-work dashboard adapters
  ├─ doctor.ts           diagnostics (read-only), typed report plus text renderer
  ├─ presentation.ts     startup presentation extension
  ├─ startup-panel.ts    shared rows under the startup banner
  ├─ startup-sessions.ts recent sessions under the banner and `/resume <number>`
  ├─ palette.ts          floating/replacement Palette surface host
  ├─ model-picker*.ts    Models view, ranking, and private picker state
  ├─ command-report.ts   shared styling for doctor/catalog/keybindings/profile text output
  ├─ terminal-layout.ts  stable CLI re-export of shared display-width and color helpers
  ├─ session-ui/         build-time adapters to the standalone workspace
  ├─ runtime-output.ts   session-resume guidance and terminal-title branding
  ├─ state-lock.ts       state-lock primitive for short-lived state files
  ├─ process-lock.ts     held-lock primitive for session ownership
  └─ private-fs.ts       private directory/file boundary and atomic writes

packages/session-ui
  ├─ extension.ts        lifecycle wiring and single surface ownership
  ├─ color.ts            truecolor/256/16/plain detection and RGB mapping
  ├─ snapshot.ts         provider-neutral typed session facts
  ├─ controller.ts       event-driven/coalesced local refresh
  ├─ prompt-frame.ts     custom Pi editor framing and rail
  ├─ session-line.ts     hint plus protected model/thinking identity
  ├─ status-bar.ts       responsive semantic status segments
  ├─ styles.ts           semantic roles and replaceable color mapping
  ├─ layout.ts           ANSI/Unicode terminal-column primitives
  └─ sources/            bounded Git and optional runtime probes
```

`cli.ts` handles self-update before lazily importing `main-cli.ts`, which
composes the runtime. `args.ts` and `paths.ts` have no internal
imports; `state-lock.ts` and `process-lock.ts` depend on `private-fs.ts`.
`runtime.ts` reads profile state through `profile-manager.ts`; `doctor.ts`
combines runtime inspection from the Camoufox adapter, model catalog,
model-picker state, and state-lock modules with the shared command renderer.

## Interactive UX authority

The [Jouzu interaction model](ux.md) defines the contributor requirements for every Jouzu-owned interactive surface: what Jouzu inherits from Pi, how keys are assigned and routed, and how surfaces degrade in narrow, colorless, and non-interactive environments. The [key collision map](key-collisions.md) records operating-system, terminal, tmux, GNU Screen, and Byobu interceptions. The [Palette interaction standards](palette-ux.md) add the Palette chapter.

Read the interaction model and collision map before changing interactive keys. Read the Palette chapter before changing `palette.ts` or a Palette component. Changes to `help.ts`, the Session Frame, focus, hints, messages, or terminal layout require the applicable interaction and width tests listed in those guides.

## State-file ownership and shared primitives

| State | Owner | Location |
| --- | --- | --- |
| Profile state | `profile-manager.ts` | `state/profile-state.json` |
| Profile consent | `profile-choice.ts` | `state/profile-choice.json` |
| Pi import decisions | `pi-import.ts` | `state/pi-import.json` |
| Keybinding state | `keybindings.ts` | `state/keybindings-state.json` |
| Self-update state | `updater.ts` | `state/self-update.json` |
| Model-picker project defaults, favorites, recents, and last used model | `model-picker-state.ts` | `state/model-picker.json` |
| Account-partitioned model catalog cache | `model-catalog-sync.ts` | `cache/model-catalog/<endpoint-hash>/` |

Model-picker state keeps recent history for at most 512 projects. On writes, it evicts
the least recently dispatched project histories first to meet that count and a 16 MiB
UTF-8 file limit. Explicit project defaults, favorites, and thinking preferences are
preserved. If preferences alone exceed the size limit, the write fails without replacing
the saved file. An existing file above the read limit is left unchanged rather than
quarantined or reset. Opening the picker does not refresh a project's dispatch recency.

Locks (`profile.lock`, `pi-import.lock`, `keybindings.lock`, `self-update.lock`, `model-picker.lock`, and per-endpoint catalog `refresh.lock`) are created and
released by `state-lock.ts`, the state-lock primitive used by the
updater, profile, Pi-import, keybinding, model-picker, and catalog operations. It records a PID, a started-at
timestamp, and a release token, refuses locks held by a live process, and
recovers a dead owner's or owner-unknown lock after the stale threshold.
Startup profile convergence is the exception to an immediate refusal: when another
live process holds `profile.lock`, a start waits up to 15 seconds, re-planning as it
waits. It continues as soon as the profile is converged or the lock is free, and
otherwise exits reporting that another profile operation is in progress.

A subagent session's `owner.sqlite` and each workspace-writer
`<digest>.sqlite`, which the `serialize` writer policy takes, use
`process-lock.ts` instead, because those locks are held
for as long as a session or a child agent runs. Ownership is a held SQLite
write transaction on that file. The lock connection disables journaling and performs
no data writes, schema changes, or commits. The operating system releases ownership when the
holder exits for any reason, including a kill, while a paused or suspended
holder keeps it. The file is a rendezvous point: its presence does not mean the
path is locked. Closing the connection releases the transaction, and the file
is left in place for reuse. These locks cover one local filesystem; they do
not coordinate across machines or network shares.

A damaged or inaccessible lock file reports a storage error. A workspace writer
fails without starting rather than waiting for that error to clear. Inspect the
reported path and permissions; if a damaged lock file must be removed, stop all
Jouzu processes using that state directory first. Never delete or replace a lock
file while a process could hold it: another process could then lock a different
file at the same path. A failed lock release fails the affected run and queued
work, rejects further launches, and reports an error during shutdown. The
reservation remains held until process exit; restart Jouzu before continuing.

`private-fs.ts` creates Jouzu-owned roots and descendants with POSIX mode
`0700`, creates copied backup files with mode `0600`, rejects symlinks inside
those owned boundaries, and leaves caller-owned parent directories unchanged.
It also owns `writeFilePrivateAtomic`, the atomic replacement helper used by
every state owner. The payload goes to a uniquely named `0600` temporary file
inside the owned directory, is flushed, and is renamed over the destination, so
a concurrent reader never observes a partial write. The helper does not flush
the parent directory after rename and makes no power-loss durability claim for
the directory entry. Each owner module keeps its own schema validation and
parsing.

## Update lanes

- **Jouzu application updates** (`updater.ts`, `jz self-update`): replace the
  installed Jouzu package for a real global npm install, verifying the exact
  version and SHA-512 integrity and rolling back on failure.
- **Pi qualification** (scripts/pi-upstream.mjs, scripts/check-pi-contract.mjs):
  a maintainer lane that pins an exact reviewed Pi artifact before promotion.
  It is not a runtime code path.
- **Release-owned extension updates** (`release-extensions.json`): move only with a Jouzu application release. They are bundled dependencies rather than mutable Pi package entries.
- **First-use Camoufox installation** (`camoufox-runtime/package-lock.json`): installs the exact reviewed browser client under Jouzu state when a rendered-browser tool is called. It does not add a Pi package setting or update independently.
- **User-installed extension updates** (`jz update --extensions`): follow Pi's package behavior inside the isolated Jouzu root. This lane does not replace or independently advance the release-owned set and remains outside Jouzu's release qualification.

## Release-owned extension boundary

`release-extensions.json` records nine release-owned extension entrypoints, their exact npm versions or Git commits where applicable, one package skill path, and four compatibility dependencies, with source URLs, licenses, and integrity evidence. `release-extensions.ts` resolves those resources from the packed `jouzu` package and adds them to Core and JA launches. The build bundles each TypeScript entrypoint with its local modules into a sibling `<name>.jouzu.mts` file (`scripts/compile-release-extensions.mjs`), and launches load that file in place of the entrypoint, so startup does not resolve each relative import. Package imports stay external, so Pi's loader applies the same import aliases as for the source, and `/reload` evaluates the extension again. A matching user-configured package entrypoint is suppressed in memory without changing `settings.json`; unrelated packages still load. A different package that registers a release-owned tool name produces one consolidated conflict.

`camoufox-adapter.ts` registers `tff-fetch_url` and `tff-search_web` without installing or importing Camoufox during startup. The first browser tool call runs `npm ci` from `camoufox-runtime/package-lock.json` into a private, versioned directory under Jouzu state, verifies the locked package versions, and dynamically imports the runtime. The same call downloads the Camoufox browser when it is absent. A browser left idle for `JOUZU_CAMOUFOX_IDLE_STOP_MS` (five minutes by default, `0` to keep it loaded) is stopped in the background: the adapter resets its cached runtime promise and delegate map synchronously, closes the client without blocking the next call, and reloads a fresh client on the following call. `session_shutdown` closes a client that was loaded during the session, disarms the idle timer, and drains a stop that is still in flight within a grace period.

npm installs the exact `wreq-js` static transport on the consumer platform. The Pi WebAIO bundle resolves that direct dependency; its platform-specific transport tree is excluded from the Jouzu tarball.

## Bundled profile boundaries

Jouzu bundles two profiles, `core` (the language-neutral fallback) and `ja` (the optional Japanese-focused extension). Each profile declares its product-owned assets in `profiles/<id>/manifest.json`; `profile-manager.ts` plans and applies those assets into the isolated agent root. Core and JA use the same release-owned extension and five-skill set. JA adds only its response-language prompt asset.

The optional model catalog is a model-metadata input, not an extension installer. With no configured endpoint, it performs no network work. A configured refresh streams at most 16 MiB, validates strict JSON and semantic references before activation, partitions cache by endpoint and account, holds an empty replacement catalog for user review, and preserves the active last-known-good document on failure.

A catalog cannot create a provider route. An offering that names a model Pi already provides only
overrides fields, so it needs no particular field. An offering that names a model Pi does not
provide has to stand alone, and Pi rejects a model definition without a text input modality, a
context window, and a maximum output size; the offering is dropped and that model never reaches
the model list. `catalogRegistrationGaps` in `model-catalog.ts` names the offerings in that state
and the fields each one leaves out. `jz doctor` reports the count per source and `jz catalog
status` lists the offerings.

## Workspace boundary

`packages/session-ui` is a rename-friendly internal workspace, not a separately published product or stable extension API. Runtime IDs are centralized and it writes no feature-named state or configuration. Pure snapshots, sources, renderers, styles, and layout helpers remain independently testable; `extension.ts` is the only Pi lifecycle adapter. `styles.ts` owns the replaceable semantic color mapping, so renderers do not depend on raw colors or legacy names. `scripts/copy-session-ui.mjs` is the only packaging bridge.

Other CLI modules remain in `packages/cli` until a second consumer needs a stable boundary. File length alone is not an interface.
