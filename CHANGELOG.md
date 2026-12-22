# Changelog

## 0.3.1 - 2026-12-22

### Added

- Return control to the assistant after a [long Bash command](docs/tools.md#long-bash-commands) runs for 120 seconds. The command keeps running and the assistant can check its output or stop it with `bash_job`.
- Let [RPC hosts](docs/tools.md#rpc-hosts) opt into desktop control for person-started requests. Hosts can show the approved app, time limits, permissions and action results, and pause or stop control during a turn.

### Changed

- Update the embedded Pi runtime to 1.11.0. File tools keep leading `@` and Unicode spaces in paths; `/settings` adds Show link URLs; thinking-level descriptions no longer show token budgets; `models.json` accepts decision and image models; Claude Opus 5.6 and Sonnet 5.6 are available on Anthropic. Long transcripts and prompts redraw faster. See [Pi update review](docs/PI-UPDATES.md).

- Update the Windows installer to Node.js 24.24.0 and PortableGit 2.56.1.2 for security fixes. If the Launcher reports an older bundled runtime, run the full installer.

### Fixed

- Keep saved session history readable when the disk fills during a write or transcript upgrade. Pause automatic work on storage errors and preserve paused goals and turn counts. See [Flow control](docs/flow-control.md) before retrying an interrupted request.
- Keep unrelated waits moving when another request has a recovery error. Save flow resets in one operation.
- Make deferred MCP tools discoverable when loading `builtin:mcp` without a separate search extension.

## 0.3.0 - 2026-12-18

### Added

- Review a session with `/analyze`. Ask about a specific task or compare attempts while you keep working. The selected model reviews the history in a separate session. Jouzu saves each report with time, token and tool measurements. Use `--stats` or `--json` for local figures without a model request. See [Session analysis](docs/analysis.md).
- In Models, expand a model with `→` to compare its endpoints. Press `Ctrl+O` to filter by processing and storage location or require zero data retention. Filters use catalog data and affect the list only, not requests. See [Models](docs/models.md#filter-by-data-location-and-retention).
- Enable the [project sandbox](docs/sandbox.md) preview with `JOUZU_SANDBOX=project`. Choose when Jouzu asks with `/mode` and manage folder access with `/permissions`. The sandbox allows network access and most file reads. On Windows it limits file tools only, not commands.
- Enable experimental [desktop control](docs/tools.md#desktop-control-experimental) with `JOUZU_CUA=1` on macOS, Windows or Linux. Approve an app before Jouzu downloads Cua Driver or accesses the desktop. Window text and screenshots can reach your model provider.

### Changed

- Load provider code later in startup, group more bundled files to reduce file opens on Windows, and omit unused browser assets from the PDF reader.
- Reuse catalog lookups and avoid repeated work when reading long session histories and checking for background results.

### Fixed

- Print mode follows saved model preferences. Running `jz -p` leaves the last-used model and recent models unchanged, even with `--model` or a failed sign-in.
- Preserve the selected thinking level when starting a session with a native GPT-6.3 Astra model. Process session list refreshes queued while a previous refresh finishes.
- Fix the signed Windows installer build with Tauri CLI 2.13. Wait for the published package to reach npm before preparing Windows updates.
- Update bundled `semver` to 7.8.6 to fix excessive processing time for some version ranges ([GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)).

## 0.2.8 - 2026-12-13

### Added

- `/persistent on` asks the agent to check for further improvements before finishing each assignment. `/goal --persistent` applies that instruction to one goal. Both accept optional `--time` and `--tokens` limits. See [Persistent mode](docs/tools.md#persistent-mode).

### Changed

- Recognize GPT-6.3 Astra and GPT-6.2 Sol in pooled model IDs so they receive the same instructions as directly selected models.
- Child agents retry temporary provider failures up to twice per turn. Children in the same session using the same provider share a cooldown after a retryable HTTP 429. Completion notices identify resumed runs and explain how to read clipped output. Launch and list results show context, compaction and response limits.
- `vcc_recall` can find messages added by extensions, including background results. These messages share an existing entry number, so earlier references still work (pi-vcc 0.13.1).
- Open fewer files at startup by grouping TypeBox modules. In a Windows test, the median time from Node startup to the first large terminal write fell by 154 ms on repeated launches.
- Load bundled extensions from files prepared at build time. In local tests, the first RPC response arrived about 0.3 seconds sooner.
- Update the embedded Pi runtime to 1.10.0. Pi names the active model in the system prompt and updates it when you switch models. The OpenAI and Codex catalogs include GPT-6.3 Astra. Long transcripts redraw faster in regular terminal mode.
- Without `--session-dir`, `/new`, `/fork`, and `/clone` from a session resumed in another folder save the new session with the current folder's sessions. A prompt sent while another is starting joins that turn instead of failing. On Windows, pass long Git Bash commands through an environment variable to avoid truncation, including for background tasks. `/model` lists unloaded llama.cpp models when the router loads models on demand. Custom `models.json` entries with `"api": "openrouter-images"` for chat-completions image models must change to `openrouter-chat-images`, and on Windows an MCP `command` with embedded arguments must move them to `args`. See [Pi update review](docs/PI-UPDATES.md).

### Fixed

- Show the `jz --session` command on exit and when a runtime update requires a restart. Keep custom session directories and file paths in the command.
- Keep system instructions and extension context with queued prompts. Count completed requests when a goal reaches its deadline. Refuse to resume a goal with no tokens left. Raise its cap with `/goal tokens` followed by a larger total, or remove it with `/goal tokens off`, then run `/goal resume`.
- Keep accepting messages after a blocked image. Report an error instead of hanging when the operating system refuses to create a folder for a file write.
- Deliver messages from an external input adapter in the order they were submitted. A later message could start the turn ahead of an earlier one, and the earlier one then waited for that turn to end. See [External user-input adapters](docs/user-input-adapters.md#submit-literal-text).

## 0.2.7 - 2026-12-03

### Added

- Ask about the current work with `/btw <question>` while the main agent continues. The side conversation has its own saved history and no tools, and nothing from it enters the main conversation until you bring it in. See [Side conversations](docs/side-conversations.md).
- List up to three recent sessions from the current folder, and other folders with sessions, under the startup banner. `/resume <number>` opens a listed session and `/resume <text>` opens the picker with that search. Set `JOUZU_STARTUP_SESSIONS` to `project` or `off` to narrow or hide the list. See [Configuration](docs/configuration.md#recent-sessions-at-startup).
- Publish read-only TextGuard and flow-control state as JSON status (`jouzu-textguard`, `jouzu-flow`) to RPC clients, and to ACP hosts that opt in, as `_jouzu/status` notifications: mode, items waiting for review, holds with stable reason codes, and attempts and model requests whose outcome is unknown. See [TextGuard](docs/textguard.md#notifications), [Flow control](docs/flow-control.md#rpc-and-acp-clients), and [ACP](docs/acp.md#jouzu-status).
- Report a provider's rejection of an image in the conversation and add `/images omit` and `/images restore`, so a session whose image a provider refuses can continue. Images the model had already accepted are kept. RPC clients receive the state as `jouzu-images` status JSON, and ACP hosts that opt in as `_jouzu/status` notifications. See [Models](docs/models.md#images-a-provider-rejects).
- End a turn when the assistant keeps repeating the same tool call with nothing new, and pause automated work such as goals until your next message. Identical rounds of `read`, `grep`, `find`, `ls`, `edit`, `write`, or `vcc_recall` calls are noted at three, blocked at five, and end the turn at eight, including cycles of two or three calls. For every tool, 50 quick identical rounds end the turn. Clients see the pause code `repeat`. See [Repeated calls](docs/tools.md#repeated-calls).
- Mark sessions that are in use in both resume pickers, and offer a fork instead of refusing to open one. The fork leaves the live session unchanged.
- Bundle the `jouzu-analysis` skill for turning evidence into findings and recommendations. See [Profiles](docs/profiles.md).
- Apply the Astra working guidance to `gpt-6.1-sol`, `gpt-6.1-terra`, and `gpt-6.2-astra` in main and child sessions. See [GPT-6 Astra](docs/astra.md).

### Changed

- Update the embedded Pi runtime to 1.7.0. Pi's install telemetry, its setting, and `PI_TELEMETRY` are removed. `/settings` has one switch per transcript notice (cache misses, cache warming, compaction costs, and dropped reasoning), and an existing choice carries over. Path patterns given to the `find` tool are relative to the search folder, so `src/*.ts` no longer matches `pkg/src/a.ts`; use `**/src/*.ts`. The llama.cpp connection defaults to port 9931 instead of 8080. See [Pi update review](docs/PI-UPDATES.md).
- Update the bundled scheduler to 0.5.1. Jobs move from `.pi/schedule-prompts.json` in the project to a per-project file in the Jouzu agent folder; a trusted project's old file is imported once and kept. New `idle` jobs run after a period without user activity.
- Update the bundled compaction and recall package to pi-vcc 0.12.1, and the launcher to Tauri 2.13.
- Apply `/fast` changes to the next eligible request, also while the agent is working, and accept `gpt-` models over Chat Completions and IDs with a prefix such as `pool/gpt-example`. If a provider rejects priority processing, Jouzu retries once without it and leaves Fast mode off for that model and provider on the branch. See [Models](docs/models.md).
- Reuse session metadata between resume pickers, so long session lists open faster. Set `JOUZU_SESSION_CACHE=0` to turn the cache off. See [Configuration](docs/configuration.md#session-list-cache).
- Retry transient provider failures for up to 50 attempts with jittered backoff: 1s, 2s, 4s, 15s, 30s, 60s, 2m, 4m, then 8m. Compaction, branch summaries, and bug-report summaries keep a 3-retry, 60-second budget. See [Configuration](docs/configuration.md#provider-retries).
- Show recognized Shisa inference errors as the server's message and one error code instead of a JSON object. Authentication, balance, plan-access, and exhausted free-allowance failures end the turn without another attempt; rate, traffic, capacity, and temporary verification failures stay in the retry budget. The error code decides, not billing or quota wording in the message. See [Shisa](docs/shisa.md#inference-errors).
- Refuse `write` and `edit` tool calls that would change TextGuard's saved scan results and approvals or flow-control journals and holds, in the main session and in child agents. Shell commands and extensions can still change these files. See [TextGuard](docs/textguard.md#approvals-and-their-scope).

### Fixed

- Send TextGuard messages to RPC and ACP clients as notifications instead of stderr.
- Announce a flow-control recovery hold once per hold, and never after it was released. A session that reopens behind a model request cut off by a killed process now says so at once, and `/status` lists it. See [Flow control](docs/flow-control.md#rpc-and-acp-clients).
- Make Stop final. A prompt stopped before its turn starts is cancelled instead of running later; RPC answers it with the disposition `aborted`, and ACP reports `cancelled`. A model request the Stop reaches before the provider receives it no longer holds later messages for a recovery decision. An RPC prompt sent right after a Stop waits for the stopped turn to end instead of being refused as arriving mid-turn. See [Flow control](docs/flow-control.md#stopping-a-turn).
- Send automated input, such as a task continuation or a job result, once automatic work resumes when a Stop, session switch or quit reached it before the provider received it. It was dropped before. `/flow resolve <attempt> retry` now also offers that attempt's work again; before, the work stayed blocked. See [Flow control](docs/flow-control.md#stopping-a-turn).
- Keep Flow state usable when the Jouzu home folder moves or is reached through another absolute path. See [Flow control](docs/flow-control.md#branches-and-resuming).
- Wait for another live process that is applying the profile at startup instead of exiting with a misleading "profile state is unreadable" error.
- Leave nothing behind for a session that is started and closed without a message. Flow state and the session file are written the first time Flow records something; background-task state and the child-agent owner lock are created on first use. See [Flow control](docs/flow-control.md#branches-and-resuming).
- Let models leave out optional tool arguments on OpenAI Responses endpoints. Jouzu now sends `strict: false` with each function tool that does not set it; without it, the endpoint could require every argument, and models filled the unused ones with placeholder values. A model configured with `supportsStrictMode: false` does not receive the field. Gateway catalogs can set `supportsStrictMode` for Chat Completions models.
- Keep `vcc_recall` searchable when a provider makes the assistant fill in every argument. A placeholder range disabled the search, and the assistant could repeat the call without end. A call that names entries that do not exist now runs its query, and one with every argument at its default shows recent entries. See [Tools](docs/tools.md#compaction).
- Point the assistant to each user request after compaction instead of one range that also covered everything between them, which could load most of the compacted history again. See [Tools](docs/tools.md#compaction).
- Stop a runtime that exits during a background model catalog refresh from delaying the next start by about 30 seconds. On exit, Jouzu waits for catalog saves that are already running and starts no new ones.
- Choose the model of a new RPC or ACP session the way an interactive start does: the project default, the last used model, and the activated catalog's recommendation now apply before the first available model. See [Which model a new session uses](docs/models.md#which-model-a-new-session-uses).
- Stop starting new sessions on a model your plan does not include. A request refused with `model_not_in_plan` no longer counts as the last used model, a saved model that cannot be selected gives way to the next step instead of the first available model, and the catalog recommendation applies to every new session in a process until a choice is saved. See [Which model a new session uses](docs/models.md#which-model-a-new-session-uses).
- Report a request the provider rejects with a client error such as HTTP 400 or 422 at once. A number or word in its message, such as "500 pixels" or "internal error", could make Jouzu resend the unchanged request until the retries ran out. See [Configuration](docs/configuration.md#provider-retries).
- Run a complete `/fast on` or `/fast off` on the first Enter.
- Leave leftover scheduler files out of the workspace comparison that marks a review as changed. See [Review candidate identity](docs/review-candidate.md).
- Update Undici to 8.14.0, cross-spawn to 7.1.2, and minimatch to 11.0.9 for their security fixes. The cross-spawn fix closes a command injection through batch-file arguments on Windows.
- Resolve a path given to `write` the way `edit` does. For a `file://` URL, `write` created a folder named `file:` in the workspace; for an absolute path with `..` after a link, it could write to a different file than `edit` would change.

## 0.2.6 - 2026-11-16

### Added

- Expand `/status` with session and workspace identity, Git state, model and thinking level, context, usage and cost, per-model subagent totals, running work, and items needing attention with their commands. See [Session interface](docs/interface.md).
- Add `/help` for the localized shortcut overlay and `/plugins` for Pi package installation and customization guidance.
- Offer terminal recovery actions from `/flow`: authorize a retry, release saved holds with confirmation, resume automatic work, or show details. Authorization and release do not resend messages. See [Flow control](docs/flow-control.md).
- Show cumulative cache-read share and cost provenance in the status bar. Mark estimated context usage after compaction with `~`.

### Changed

- Tailor system-prompt guidance to the tools and features available in the session.
- Update the embedded Pi runtime to 1.5.2, including richer Mermaid diagrams, moved-folder session forks, large-file tool fixes, Windows search and paste fixes, and MCP authentication and shutdown repairs. Jouzu keeps prompt-cache warming off by default and uses complete Anthropic messages for flow-controlled requests. See [Pi update review](docs/PI-UPDATES.md).
- Omit empty OpenAI-compatible `tools` arrays. Older proxies that require the field after tool use can set `compat.requiresToolsWithToolHistory: true` in `models.json`. Remote grep overrides should use `execute()`; `GrepOperations.readFile` no longer supplies context lines.

### Fixed

- Preserve approved, unchanged skill input through TextGuard and flow admission, including `/skill:` invocations and ordinary messages quoting skill markup. Keep mutation and denial checks in force.
- Reject a recovery confirmation when its branch or request state changes before release, so a confirmation cannot clear another branch's holds.
- Wait for accepted asynchronous work and its continuations before print-mode output and shutdown; stop waiting on cancellation or branch change.
- Preserve recall references to user requests and corrections across compaction, including image-only requests, without relying on shortened goal summaries.
- Qualify bundled llama.cpp inference for flow control while retaining discovery, authentication, and request checks.
- Use the catalog endpoint returned by Shisa sign-in; separately saved catalog tokens and environment API keys keep the standard API endpoint.
- Open Jouzu's model picker after completed `/model` commands, including full-width slash entry.
- Translate `/status` rows, flow help and control notices, thinking labels, and fixed Settings values while preserving user text, stored values, and provider errors.
- Preserve child-agent billed zero and known partial costs, distinguish estimated amounts, and omit unavailable cost segments.

### Development

- Require npm 11.13.0 or newer for source builds and report an unsupported version before installing. This fixes the npm 11.9 `EALLOWGIT` failure without weakening the checkout's Git-dependency policy or changing published CLI requirements. See [Development](docs/development.md).

## 0.2.5 - 2026-11-08

### Added

- Show the selected catalog model's context window and maximum output together, with known input, output, cached-input, and cache-write prices in USD per million tokens. Omit unknown rates, preserve explicit zero rates, and wrap prices on narrow terminals. Published reference rates do not change billing or session cost accounting. See [Models](docs/models.md).
- Add Accept and Reject controls for held catalog updates, with model-count summaries, Esc to defer, and `U` to reopen from Catalogs. `jouzu catalog status` prints exact accept/reject commands; `jouzu catalog reject` discards a held revision. See [Catalogs](docs/catalogs.md#held-updates).

### Changed

- Apply valid catalog revisions automatically, including large model additions, removals, and ID changes. Hold a complete empty revision only when it would replace a non-empty catalog.
- Use muted provider labels and regular text for context and model ratings. Leave unknown ratings blank and show only rating columns present in the unfiltered model inventory; searching keeps the same columns.
- Update the embedded Pi runtime to 1.5.0, including incremental streamed tool-argument parsing, cached terminal rendering, context-edit-aware branch summaries, and failed-session-write rollback. Preserve Jouzu's summary evidence and streamed Gemini signature handling. See [Pi update review](docs/PI-UPDATES.md).
- Validate extension tool arguments through Pi's JSON Schema validator, pi-schema. TypeBox-only refinements, codecs, BigInt/Undefined schemas, and custom TypeBox formats no longer apply to tool arguments; extensions loaded through Pi retain TypeBox compatibility imports.

## 0.2.4 - 2026-10-29

### Added

- Add `jouzu acp` for Agent Client Protocol hosts, using Jouzu RPC child sessions for streamed text and tools, persisted session loading, cancellation, model selection, and extension dialogs. See [ACP hosts](docs/acp.md) for setup, host capabilities, and permission limits.
- Add catalog-supplied Strength (`★`), Speed (`↯`), and Cost (`$`) ratings to the Models view on wide terminals. Missing or invalid ratings show `—`; ratings do not change numeric prices. See [Models](docs/models.md).
- Add exact `/exit` as an alias for `/quit` in the interactive prompt, using the same immediate shutdown path while idle or busy. A third-party `/exit` command keeps its meaning.

### Changed

- Enable Node's optional startup compile cache, render help before loading the main application, and avoid unnecessary npm-root lookups. Set `NODE_COMPILE_CACHE` to move the cache or `NODE_DISABLE_COMPILE_CACHE=1` to disable it. See [Configuration](docs/configuration.md).
- Apply authenticated catalog model recommendations only to untouched first-use sessions. Saved defaults, explicit model choices, resumed sessions, and conversations already started keep their selections. See [Model selection](docs/models.md#which-model-a-new-session-uses).

### Fixed

- Preserve Current, Previous, Favorites, Recents, and alphabetical model ordering while filtering. Keep rating symbols aligned with their headers and request text presentation for terminal glyphs.
- Refresh authenticated catalogs and the live model registry after `/login shisa`. Report the selected model accurately, preserve saved credentials when a later refresh is cancelled, and show `/reload` guidance without restarting the cancelled work or cancelling independent user choices.
- Keep multiloop continuation revisions current until consumption, preserving duplicate-delivery and failure safeguards so early history reads cannot strand the next turn.
- List and load ACP sessions across aliases of the same working directory. Handle disabled automatic-release reporting without accessing unavailable callbacks.
- Pass the active locale to Labels, TextGuard review, and runtime diagnostics at startup. Translate the exact too-small-compaction error in Japanese while preserving arbitrary provider error details.
- Use readable brand colors on light terminals. The prompt cursor, model name, Models list, Palette headings, JOUZU wordmark, banner versions, and the status bar's workspace, context, and token counts follow Pi's light or dark theme.
- Use light syntax colors in code previews on light terminals. Without `CODE_PREVIEW_THEME` or a saved code-preview theme, previews use `light-plus` with Pi's light theme and `dark-plus` with its dark theme. See [Tools](docs/tools.md).
- Preserve Gemini tool-call thought signatures through OpenAI-compatible gateways, saved sessions, and replay. Do not forward those signatures after switching model or provider, or mistake legacy encrypted reasoning metadata for a Google signature.

### Installation

- Ship the patched Defuddle diagnostics sidecar in the Windows launcher runtime so the web-fetch extension loads after a fresh install. Reject a prepared runtime when the extension requires the sidecar and it is missing.

### Development

- Classify CLI-launching regression tests under the child-process duration budgets, including the ACP saved-session reload test.

## 0.2.3 - 2026-10-25

### Added

- Add `pi.registerUserInputAdapter`, which lets an authorized extension deliver authenticated human input with user-input ordering, durable receipts, and a target-scoped binding. See [External user-input adapters](docs/user-input-adapters.md).

### Fixed

- Accept a leading full-width slash (`／`) for interactive commands and completion, including queued follow-ups. RPC and external adapter input remain literal. See [Japanese command entry](docs/language.md#japanese-command-entry).
- Wrap Japanese Markdown prose at punctuation-aware boundaries while preserving explicit line breaks, styling, links and inline literals. Code blocks and tables keep their own wrapping behavior. See [Japanese text wrapping](docs/language.md#japanese-text-wrapping).
- Translate missing Japanese shortcut hints, model labels, Catalogs labels and active counts.
- Keep the selected Settings row in place when moving focus expands or collapses catalog details.
- Retry transient Windows file-replacement failures when saving private state, including language preferences, without deleting the existing file.
- Link Shisa signup offers and eligibility instead of displaying fixed credit amounts, and keep Settings' connection status separate from offers.
- Close an RPC session whose input ends: unanswered dialogs resolve their defaults, each accepted command receives one response, a command still unfinished after five seconds reports one failure, and cleanup gets a further five seconds before one shutdown failure and status 1. A final command without a trailing newline still runs, a shutdown requested after input ends waits for that drain, a JSON line that is not a command object reports one parse failure, and shutdown failures from extension requests or signals report once instead of exiting early or leaving output unflushed. See [RPC mode](docs/diagnostics.md#rpc-mode).
- Let extension commands await tree navigation and continue on the selected branch, with flow control on or off. Refuse busy navigation before callbacks or branch changes, refuse host operations during navigation preparation (including in `session_before_tree` callbacks), and keep previously captured input bound to its original branch. See [Branches and resuming](docs/flow-control.md#branches-and-resuming).
- Keep automatic replies paused when a local command such as `/flow` or `/about` runs while flow control is holding model input for recovery or waiting on a request. See [Flow control](docs/flow-control.md).
- Do not start a local command that is still waiting on recovery state when the session was replaced or its branch changed meanwhile. See [Flow control](docs/flow-control.md).
- Apply ordinary recovery holds to input that is not a recognized command, including unknown names and prompts sent with template expansion off. Interactive submission trims surrounding whitespace before command dispatch, so leading spaces do not quote a command. See [Flow control](docs/flow-control.md).

### Development

- Require passing native Windows qualification of the accepted candidate package before npm publication.

## 0.2.2 - 2026-10-24

### Added

- Add an English/Japanese interface choice, with Japanese marked as a preview, and independent response and artifact-language preferences. First-run setup asks for interface and response languages separately. `/language` previews and saves choices; confirmed UI choices override startup flags and environment inputs. See [Language and prompt instructions](docs/language.md).
- Add session Fast mode with `/fast on` and `/fast off` for eligible GPT models using Responses or Codex connections. Show the choice beside the model's thinking level and restore it with the session. Provider eligibility and higher rates apply. See [Fast mode](docs/models.md#fast-mode).
- Bundle an optional Jouzu reference skill for detailed usage guidance.

### Changed

- Upgrade the embedded Pi runtime to 1.4.0 and refresh bundled dependencies, including security fixes for Undici and source dependency advisories.
- Make Models, Workflow and Settings scrollable on short terminals, including long forms, explanations and errors. Keep editable agent definitions above Runs and put Language first in Settings.
- Localize supported Pi settings and selectors, Jouzu screens and built-in slash-command descriptions while preserving user and unrelated extension content. Some screens require reopening; Japanese remains a preview. See [Localization coverage](docs/localization.md).
- Make new coder and reviewer presets inherit the main model and reasoning effort on launch and resume. Preserve saved explicit choices and pass the caller's configured response and artifact-language preferences to children.
- Send Jouzu's prompt additions as named Pi sections, so supported routes can update changed sections while keeping stable instructions intact. Actual prompt-cache reuse depends on the provider. Include the current date and guidance for parallel independent tool calls and steering during active work.
- Remove repeated instructions from the default prompt and shorten task tool descriptions. Offer multiloop iteration tools while a loop or goal is active, and put browser parameter details in the tool parameter descriptions.

### Fixed

- Preserve extension tool activation in child sessions and resolve Session Line shortcuts after terminal initialization.
- Pause automatic replies after an unrecovered provider error or output truncation without discarding pending work. Resume with a new message or `/flow resume`. See [Flow control](docs/flow-control.md).
- Keep request-history capacity recoverable, avoid disposal deadlocks from overlapping commands, and allow extension commands to replace sessions on Pi 1.4.
- Normalize numeric tool formats for Responses connections. Preserve native TextGuard decoding evidence and keep command-name findings advisory.
- Avoid loading an unused native HTTP library that prevented browser tools from starting on older Linux systems.
- Save Defuddle extraction diagnostics with web-fetch results instead of printing parser warnings over the terminal interface. Expand the tool entry to review them. See [Web tools](docs/web.md#extraction-diagnostics).
- Count prompt-cache refreshes that complete after the next request or a context change replaces their schedule in usage and cost totals. See [Prompt-cache warming](docs/cache-warming.md).

### Installation

- Bundle Node.js 24.22.1 in the Windows launcher and refresh signed runtime dependencies. Improve startup and update controls, report component-preparation failures, and offer recovery for outdated bundled Git.
- Acquire Windows process locks under long state paths and remove the launcher's PATH entry before uninstalling its helper.

### Development

- Separate the ordinary hosted CI tier from full release qualification, consolidate matrix jobs, and add affected-test selection, timing records, duration budgets and stress testing. Keep full Linux/macOS release qualification and native Windows checks.

## 0.2.1 - 2026-10-19

### Added

- Add `/scrollback`, which prints the active conversation to the terminal's normal screen for terminal or tmux search and selection, then returns to Jouzu. See [Transcript scrollback](docs/configuration.md#transcript-scrollback).
- Enable MCP servers with deferred tool discovery and project-trust checks; codemode stays off. See [MCP servers](docs/tools.md#mcp-servers).

### Changed

- Update the pinned Pi runtime to 1.3.0. See the [Pi qualification log](docs/PI-UPDATES.md).
- Show Models in one ordered list with Name, Provider, and Context columns: the current model, models used earlier in the session, favorites, recent models, then everything else. Typing moves the cursor to the best match. The first `Esc` clears a search and returns to the model selected before searching; `↑`/`↓` move into the results with the query kept.
- Open the Palette centered in terminals that show inline images. Images are hidden while it is open and return when it closes.
- Send copied text through tmux to the attached terminal's clipboard. See [Copying inside tmux](docs/configuration.md#copying-inside-tmux).
- Split flow repair into two commands. `/flow clear` releases a stuck reservation and keeps flow state. `/flow reset confirm` discards all queued messages, flow receipts, and waits; use it only if `/flow clear` does not fix the problem. `/flow reset` alone explains the consequences without changing anything. Running jobs keep running after either command.

### Fixed

- Let prompts and automatic work continue after a flow reset.
- Keep user instructions, including numbered, bulleted, and non-English ones, in compacted goals, and keep notifications out of them.
- Prevent valid waits from failing when a health check started before the wait was created.
- Resume saved sessions whose messages differ only in fields that are not stored.
- Keep web-extraction parser warnings from writing over the terminal.
- Let favorite bindings on printable keys act on a searched model, and include provider display names in model search.
- Build from a source checkout when dependencies are hoisted, and enforce full bounds for pinned dependency ranges.
- Allow Windows runtime repair from a failed publish run when its runtime-producing job succeeded and its artifact identity is valid.

## 0.2.0 - 2026-10-14

### Added

- Add the Windows launcher with onboarding, a workspace screen, component management, diagnostics, logs, terminal access, Git Bash support, and recovery controls.
- Add a bundled Windows runtime containing Jouzu, Node, pnpm, PortableGit, and Windows Terminal.
- Add signed launcher updates and signed Jouzu update recipes with separate verification keys and feeds.
- Add journal and scalar flow storage with crash recovery and compatibility coverage.

### Changed

- Upgrade the embedded Pi runtime to 1.0.0 while preserving saved settings, sessions, and background work.
- Keep running agents visible in the dashboard and Workflow.
- Run child writers in parallel by default and expose child concurrency and workspace sharing as settings.
- Scope agent file searches to relevant project paths.
- Prioritize Shisa in the CLI login provider menu.
- Shorten the README and move detailed setup and usage guides into the [documentation index](https://github.com/shisa-ai/jouzu/blob/v0.2.0/docs/README.md).

### Fixed

- Keep GPT-6 Astra requests compatible with API-key and ChatGPT sign-in authentication, including prompt-cache settings.
- Prevent rejected tool-result metadata from bypassing TextGuard checks, including calls made through another tool.
- Recover interrupted flow-journal repairs without losing completed records or blocking session reopening.
- Resume resolved waits after abandoned input.
- Keep autonomous loops moving after task waits.
- Use bundled TypeBox after npm installation failures.
- Resolve native canvas dependencies in npm installations.

## 0.1.18 - 2026-09-30

### Changed

- Show background jobs in the work dashboard. The producer claims the dashboard before publishing rows and hides its native inline panel only while the claim is held, so a job appears once. `/bg` or `Alt+Shift+H` still opens the background-job manager, and `/bg watch <task>` opens it focused on a job. Loops keep their own panels. See [Interactive session UI](https://github.com/shisa-ai/jouzu/blob/v0.1.18/README.md#interactive-session-ui).
- Treat work attribution as recorded evidence instead of a tool permission. A turn that carries no user or task work no longer refuses `bg_task`, `schedule_prompt`, a command the background extension would auto-background, or `subagent` launch and resume; each falls back to the host work registered when the branch attached. Exact producer, handle, and execution identities are still required, so a wait cannot observe the wrong job. This resolves the two flow-control refusals recorded in 0.1.17.

### Fixed

- Continue a running loop after a non-loop turn while preserving user suppression, and register a requested compaction's continuation as host work so the continuation's tools run.
- Restore a completed task continuation's live creation origin, so the next task acquires execution authority without borrowing unrelated or stale work.
- Replace a wait by its exact live token after task attribution changes. A paused task keeps its wait association, so resuming does not duplicate the wait and stopping the task cancels it, and a task can wait on any execution registered in the same branch.
- Recheck work selection after attempt reads, before unclassified fallback, and after automatic authority preparation, so a selected turn cannot migrate between attachments, and keep a newer task selection when an older completion returns.
- State the execution and recovery expectations in the model guidance: a failed check is an intermediate result, authorized in-scope repairs follow, the original deliverables stay active across prerequisites, a steering instruction is applied in the same turn, and a final report names any dependency that blocks progress.

### Development

- Delete the Pi tool-execution wrapper that refused a tool call outliving its invocation, and update the testing guidance to describe work labels as attribution rather than permission.
- Add transition, recovery, attachment-race, and wait-control regressions, and migrate the installed background-flow patch from its previous pinned hash with the widget-claim change only.

### Testing limits

- Background-job dashboard rows are covered by fixtures and the bundled background extension's lifecycle regressions. Live background-job rendering in a terminal, loop rows, and macOS and Windows terminal behavior are unqualified.
- The model guidance is verified to reach main and child sessions. Its effect on model behavior on a coding task is not measured.

## 0.1.17 - 2026-09-29

### Added

- Show live work in a dashboard above the prompt editor. Each producer gets a section opened by a divider carrying its counts and route; rows carry the state marker shared with the Session Line, the producer kind, elapsed time, and detail. An unread child result raises an attention row and a count, the row leaves 30 seconds after it appears, and the count clears when the result is read. Compact (five lines) and expanded (ten lines) modes are saved in Settings and capped at one third of terminal height. Child agents, tasks, and flow alerts use the dashboard; background jobs and loops keep their native panels until the pinned producers implement the widget-claim interface. See [Interactive session UI](https://github.com/shisa-ai/jouzu/blob/v0.1.17/README.md#interactive-session-ui).
- Name sessions and panes automatically. Naming runs after the first completed task turn on the selected provider/model and is on by default. `/labels` reports status, and `/labels global on|off`, `/labels on|off`, `/labels pin|auto`, and `/labels pane pin|auto` control it. Owned pane labels appear in stock tmux and Byobu status formats without renaming windows. See [Session labels](https://github.com/shisa-ai/jouzu/blob/v0.1.17/docs/session-labels.md).
- Draw the prompt with a single `❯` leader on the first row and a blank gutter on continuation rows, replacing the rail and the background fill that replaced it. The model label uses the same teal as the leader and the provider stays dim.

### Changed

- Adopt `@lhl/pi-tasks` `a07c749`. Task continuations keep Jouzu's flow ownership while retaining upstream custom messages and idle wake options; the tree reconnection anchor is repaired and a source upgrade from an older pin is refused.
- Remove the practical default ceiling on native provider request payloads, so a session history carrying images is no longer cut at 8 MiB. Explicit byte budgets and automatic-result limits are unchanged.
- Astra diagnoses and repairs a problem the user points out by default, while diagnosis-only and review-only requests keep their scope.

### Fixed

- Declare optional subagent and `agent_wait` fields nullable at registration, and read an explicit `null`, an empty string, and the `none` sentinel as omission. A provider that requires every declared property can express an omitted field without relaxing authority checks, required fields, or unknown-field rejection.
- Name the recovery in subagent argument errors, and ignore launch context on operations other than launch and resume.
- Explain how to recover from a task package source mismatch without weakening the overwrite guard.
- Count queued and running children on the Session Line from the child source only, treat disabled flow control as nothing pending, and poll idle flow state every five seconds instead of every second.
- Coalesce dashboard source polls during an active read, expire finished rows without a producer event, and pause dashboard animation while the session streams.
- Keep the model identity from overlapping a shortened Session Line that carries attention, and order flow alerts by first observation.

### Development

- Pin Pi's interactive root order in `scripts/check-pi-contract.mjs`, so a Pi upgrade fails qualification instead of dropping the dashboard panel.
- Capture native stderr in the Windows acceptance harness without masking exit status or launch failures, and stop the notification-test timer before form disposal can reenter its callback.

### Testing limits

- Dashboard coverage uses fixtures and one live qualification in tmux at 137x67. Expanded mode, the Settings route on short terminals, resizing, streaming-session animation, the loop producer, voice input, a multiline editor, and Windows or macOS terminal behavior are unqualified.
- Session-label coverage uses fixtures and live tmux windows. It does not establish naming quality for every repository or query shape.
- Background and scheduled tools require an owning work item. A turn that carries none, such as a scheduled-prompt wake turn or a continuation whose work already completed, refuses a command the background extension would auto-background, `bg_task`, and `schedule_prompt`; the next host turn accepts them. A tool call that outlives the invocation holding its work is refused as inactive and succeeds when reissued.

## 0.1.16 - 2026-09-25

### Fixed

- Open a session again after upgrading from v0.1.15. Shortening the flow identity digest in v0.1.15 also shortened the directory key that holds a session's flow registry and branch storage, so the transcript's own markers named a registry the code no longer looked for, and opening the session failed with `Active Pi branch differs from its flow registry`. Flow storage written under the previous digest is now adopted on open, a flow session file that records the directory it was written at is accepted there, and a registry that still cannot be reconciled with the transcript is rebuilt from it instead of blocking the load, with the dropped state saved beside the live one and reported in the session.
- Stop rebuilding a navigated branch's registry on every open. A rebuilt record holds no navigation transition of its own, so comparing it against the transition still recorded in the transcript rebuilt the registry again each time.

### Testing limits

- Flow recovery coverage uses fixture registries, transcripts, and session files. It does not establish behavior for every registry shape an earlier version could have written, and it does not cover a moved state root.

## 0.1.15 - 2026-09-24

### Added

- Choose a subagent's context at launch: `fresh`, `fork` (the parent conversation as references), or `splice` (selected entries). A child can read bounded parent context without inheriting it, snapshots survive resume, and review roles default to independent context. See [Agents and runs](docs/subagents.md).
- Load bundled extensions, discovered skills, active profile guidance, and TextGuard into child sessions, and let child work join task, background, scheduled, and compaction continuations while keeping cancellation and total turn limits intact.
- Show a subagent dashboard above the editor with an activity pane, show/hide controls, and a direct route to Runs. Run selection survives dashboard updates.
- Write read-only parent and child session traces as bounded, filterable JSONL with resumable byte cursors. Tracing does not change completion receipts or saved sessions.
- Re-drive a multiloop lane when its flow gate clears. A lane whose continuation was never submitted previously waited for an `agent_end` that never fires again on an idle session.
- Bundle `jouzu-anti-slop`, a filler-removal checklist for existing prose that keeps facts, qualifiers, and exact technical content. Core installs four optional skills.

### Changed

- Upgrade embedded Pi from 0.86.1 to 0.87.1. Session projections, queue admission, and source recovery keep their behavior across Pi's new provider-context model. See [Pi update review](docs/PI-UPDATES.md).
- Move background execution state and retained results into a versioned canonical sidecar with bounded progress persistence, migration markers, fail-closed recovery, and session-transition handling. The whole-transcript history capacity lockout is gone, and long sessions use record-bounded streaming and writer-aware indexed verification.
- Treat a command's own send as the user's instruction, so `/goal resume` and similar sends are admitted where typed input is instead of being held with no visible effect. A refused user submission and a reopened session's recovery hold are reported once per message and reason, so a hold is never visible only to someone who runs `/flow`.
- Keep an undispatched continuation retained across reattachment and issue the recorded message again at the next release boundary, retiring the superseded record so it is not issued at every later open.
- Issue each inherited continuation on its own during replay, so one record that cannot be sent or retired is reported and retried at the next open instead of stopping the records behind it.
- Keep child scheduling under parent ownership: the scheduler is excluded from every child role, and saved child schedules are disabled before resume restores automation.
- Resume the attached run or the only active or paused run from a bare `/multiloop resume` or `multiloop_resume` call, instead of handing the choice to the agent. Completed and archived runs still need an explicit target.

### Fixed

- Keep a child's flow storage inside the path length SQLite can open on Windows. A child nests a run identifier and two identity digests below the state root, which put its lock file past the roughly 250-character limit SQLite enforces there even though the filesystem allows longer paths, so no subagent could start. Identity digests used as path components are now 128-bit; the directory layout is otherwise unchanged.
- Read the placeholders a strict provider forces into optional `agent_wait` fields as the omission they stand for: explicit `null`, an empty string, and the documented `none` sentinel for `replaceToken`. Required fields, unknown-field rejection, and placeholder-token refusal are unchanged, and callers that do not opt in keep the strict default.
- Name the live wait token in the redeclare refusal, so a caller whose context no longer holds the earlier receipt can copy the token it must replace instead of being told only to copy it.
- Drop an inapplicable `checkAfter` rather than refusing the declaration, and distinguish a token belonging to another work from one that names no live wait. A rejection survives history pruning.
- Keep a declined optional tool argument from reaching a tool as a supplied value. A provider that requires every declared property leaves a model no way to omit an optional field, so an empty-string placeholder could act as a chosen role, owner, or dedupe key.
- Scale the output safety reserve to the larger of 4096 tokens or five percent of estimated input while preserving caller caps and overflow recovery.
- Recover a child session from invalid schedule state by preserving the state under a quarantine name and reporting a persistent warning, instead of blocking resume.

### Development

- Record the Pi 0.86.0, 0.86.1, and 0.87.1 reviews in [Pi update review](docs/PI-UPDATES.md), including provenance, upstream changes, and qualification evidence for each candidate.
- Allow substantial work in the current worktree; a pull request still uses a branch.
- Document that a lane-keyed multiloop submit replaces an earlier unadmitted continuation, and why the attempt accounting stays consistent.

### Testing limits

- Subagent, dashboard, and trace coverage uses assembled sessions and fixtures. It does not establish live-model delegation quality or trace usefulness on a real workload.
- Long-session storage tests cover migration, injected faults, and a bounded large-session corpus; they do not establish behavior on every filesystem or an unbounded transcript.
- Wait-tool compatibility tests cover the all-required argument shape and nullable forms; a provider that transforms the registered schema outside the session can still present a shape these tests do not reproduce.

## 0.1.14 - 2026-09-20

### Added

- Open Settings on a **Shisa AI** row above the catalog list. It reports the connected organization and the dashboard for the gateway that issued the sign-in, signs in through the same device flow as `/login shisa` without leaving the panel, and signs out after a confirmation. Signed out, the row carries the signup credits.
- Wait for an exact subagent run or a newly created schedule through copyable `agent_wait` receipts. Subagent waits observe terminal outcomes; schedule waits observe only the first trigger, not completion of the scheduled work. Both support deadline wake-ups without polling.
- Open `/about` for running and installed Jouzu builds, Pi version, and startup time. `/session` includes a compact runtime line; `/about` stays available while flow work is held without releasing the hold.
- Leave an end-of-run summary card after every measured run, goal, and loop run that finishes, stops, or is paused. It reports the outcome, the objective, the local start and finish times, wall-clock elapsed against active agent time, and the step, turn, tool-call, and token counters, and it names the command that resumes a run that has not finished. A measured run's card also reports the metric it reached against its baseline and how its last iteration was accepted. The card is a session entry: it stays in the transcript and does not enter model context. A host without entry rendering shows it as a notification.

### Changed

- Upgrade embedded Pi from 0.85.1 to 0.86.1. Preserve system instructions independently of cancelled user input, verify compacted summaries by message role, and use Pi's packaged native clipboard helpers. Default prompt-cache warming to `off`; explicit `streaming` and `idle` choices remain available in `/settings`.
- Prepare an editable Jouzu issue draft with `/bug`, without automatic transcript collection or attachments. Always show the GitHub issue form link; offer submission as the verified `gh` account only after review and explicit confirmation. See [Report a Jouzu bug](docs/bug-reporting.md).
- Tell agents to prefer completion notifications and bounded waits over sleeping, repeated status calls, or scheduled check-ins. Waits use the current invocation when `work` is omitted.
- Limit model-picker history to 512 projects and 16 MiB, evicting least recently dispatched histories while preserving explicit defaults, favorites, and reasoning preferences.
- Use the embedded TextGuard scanner exclusively. The optional Python comparison-scanner flags from v0.1.13 are removed; native scanning modes and approvals remain.
- State what a Shisa AI account provides in the first-launch offer: open coding models such as Qwen and GLM, $10 in credits for a new signup, and $25 more when a credit card is attached. Each line carries a `◆` marker, so a pipe, `NO_COLOR`, and `TERM=dumb` keep the same shape. The default answer stays `N`, and the prompt names `/login shisa` for connecting later.
- Show when each background task finished in the completion receipt. The expanded heading carries the span from the first start to the last finish, and each task row carries its duration and local finish time. A receipt written before this change still renders, without timing.
- Stopping or pausing a run no longer repeats the same sentence as a notification, because the summary card carries it.

### Fixed

- Keep built-in OpenAI requests compatible with flow control while preserving Astra reasoning settings and explicit cache disable. `/reload` refreshes added, removed, and changed OpenAI model entries without a restart.
- Preserve Unicode spaces in file-tool paths. Writes and edits no longer target an ASCII-space sibling; reads prefer an existing exact path before trying pasted-space compatibility fallbacks.
- Preserve incomplete Shisa sign-in confirmation warnings, distinguish environment-key connections from saved account identities, and avoid presenting signup offers as balances. Settings sign-in refreshes catalogs and model availability in the same session. The account row scrolls with the catalog pane, and expanded catalogs take priority over extra source rows.
- Give prompt-cache refreshes separate request checks without consuming conversational input. Include successful child refresh usage in parent totals and copy the global warming mode into new and resumed child runs. See [Prompt-cache warming](docs/cache-warming.md) for settings and limits.
- Allow a task to wait on a background job started by its parent invocation without transferring job ownership or allowing sibling-task access.
- Resolve terminal execution evidence before checking live health policies, so completion between launch and wait registration does not invalidate a copied receipt. Rejected wait declarations explain recovery and leave no new subscription behind.
- Require registered launch receipts for subagent and schedule waits. Unreadable retained producer state keeps automatic work held while allowing session reopening and `/flow` inspection.
- Bound empty request-history records during continuous tool runs, including after compaction, rather than waiting for an idle turn. Preserve records needed by live input, projections, waits, and retries.
- Keep tool results intact when a cancelled run never reached their content check, and omit message-less sessions from the resume list.
- Disable SQLite journaling on held process-lock connections and verify that acquisition, contention, and release leave the lock database empty with no journal sidecars.
- Report subagent lock storage failures instead of queueing indefinitely. A failed lock release marks affected work failed and requires a restart; it no longer disappears during run finalization or shutdown.
- Hold the subagent session lock and each workspace-writer lock for as long as the owning process runs, instead of leaving a record file that a later process ages out and reclaims. A Jouzu process that exits for any reason, including a kill, releases its locks immediately, so a stopped process no longer blocks a session or leaves a workspace writer queued, while a suspended process keeps its lock. A lock file left behind by an earlier run no longer blocks a new owner, and the five-second recovery grace period is gone. A Jouzu process running a version from before this change does not share these locks, so close other Jouzu processes before upgrading and start them again afterward.

### Development

- Refresh installed dependency trees when pinned patch inputs change, and include release-metadata checks in the ordinary check gate.
- Test task-continuation timing through the installed adapter without a separate source checkout. CI uses a four-minute per-file test bound and finite suite deadlines.
- Keep the root and npm README copies synchronized and clarify the Python package's non-functional reservation status.

### Testing limits

- Parent refresh admission, cancellation, and child warming settings/accounting are covered by loopback tests; those tests do not establish live-provider cache hits, retention, or savings. Account-flow tests verify same-session catalog and authentication changes with isolated services, not live signup or inference.

## 0.1.13 - 2026-09-19

### Added

- Turn flow control off and on for a session with `/flow off` and `/flow on`. While it is off, what you send runs as an ordinary turn, and jobs, tasks, and loops deliver their own notifications instead of flow control composing them. The session, its records, and every running job are kept, and producer tools keep their own delivery paths.
- Resume a recent conversation branch by returning to it. Its unfinished work comes back with it, including a wait on a background job, and a retained late result stays readable. Restart rebinds to the branch that owns the newest transcript entry; a rewind inside the active branch still starts a new branch with nothing inherited.

### Changed

- Stop the Camoufox browser after five minutes without a browser tool call and relaunch it on the next call, so a long session no longer keeps an idle Firefox resident. Set `JOUZU_CAMOUFOX_IDLE_STOP_MS` to a whole number of milliseconds from 1000 to 2147483647 to change the delay, or `0` to keep the browser loaded until the session ends; an invalid value keeps the browser tools from loading until it is fixed.

### Fixed

- Retire completed, cancelled, and archived flow work into indexed history. A long session no longer accumulates unbounded active records, retained evidence stays readable after retirement, and routine reads query exact records instead of scanning bounded windows.
- Keep retired result history outside the active manifest quota, keep retired wait history out of active state limits, and backfill result trigger indexes from archived attempts, so archived work stops pinning active reads.
- Retire explicitly reset native requests that never reached an outcome, retire a completed retry chain as one group, and keep cancellation checks in force after a request is retired.
- Preserve producer rounds across nonprefix retirement, and recheck retirement authorization before the ledger commits.
- Bound the branch registry by its byte budget instead of its record count, so many small branches cannot grow the registry past its limit.
- Give automated turns host work when no producer owns them, so their tools run instead of being refused.
- Recover an interrupted branch transition by rebinding to the branch that owns the leaf instead of holding the session, and fence controller revocation while queue maintenance runs.

### Installation

- A failed Windows installation now names the stage that failed, the launcher error, and the automatic setup log path, and each activation check allows 90 seconds instead of 30. The unsigned x64 installer preview includes this release's CLI changes.

### Testing limits

- Flow retention and indexing changes are covered by component tests with controlled fixtures; long-session behavior under live provider traffic is not measured.
- Native Windows installer acceptance covers Windows Server 2025 x64. Clean Windows 10/11 testing remains pending, and the installer is unsigned.

## 0.1.12 - 2026-09-17

### Added

- Control subagents per session with `/workflow on`, `/workflow off`, `/workflow toggle`, or the Workflow On/Off control. Disabling stops running and queued children without undoing their file changes; retained results remain readable.
- Include the `jouzu-delegation` skill in Core and JA, with assignment and follow-up examples. Give every parent model a short checklist for objectives, verified context, constraints, acceptance checks, and stopping points while subagents are enabled.
- Show goal, loop, and child-agent activity on the Session Line, with an animated marker while work runs and lifecycle counts. Keep workspace, Git, runtime, and context information in the Status Bar.

### Changed

- Reserve subagent model selection for the user. The agent-facing tool rejects model overrides; new launches use the configured role model and resumes keep their saved model and definition. Change role models through Workflow.
- Display friendly subagent model names and readable activity/output previews while retaining exact model identifiers and original paged output.
- Resolve a sole saved goal directly with `/goal resume`; route ambiguous targets to the agent and deliver explicit resumes through flow control.

### Fixed

- Fix archiving multiloops on Windows by creating only the archive parent directory before moving the run.
- Reconnect tasks and multiloops after conversation-tree navigation, preserving saved tasks while discarding abandoned scheduling state.
- Reconcile unread child completions after tree navigation. Require successful model-input receipts before complete terminal reads suppress a completion notification.
- Prepare missing tool results as explicit unknown outcomes before ordinary and automatic model requests and built-in summaries. Preserve saved transcripts and tool side effects; reject ambiguous or mismatched tool results.
- Refresh authenticated catalogs without an activated revision before initial model selection, with an eight-second budget. Keep cached catalog refreshes in the background and tolerate malformed catalog configuration during startup.

### Installation

- Document the Windows installer's `/LOG` flag for diagnosing failed activation. The unsigned x64 installer preview includes this release's CLI changes.

### Testing limits

- Automated tests verify delegation guidance delivery, not model compliance or improved task performance. Flow and catalog regression tests use controlled fixtures; live-provider recovery across branches remains unverified.
- Native Windows installer acceptance covers Windows Server 2025 x64. Clean Windows 10/11 testing remains pending.

## 0.1.11 - 2026-09-16

### Added

- Check GitHub Releases daily from the Windows working-folder screen and show a download link for newer stable x64 installers.
- List running and paused goals with `/goal`, and pause, stop, or resume one with `/goal pause`, `/goal stop`, or `/goal resume`, optionally followed by a `lane/run-tag`. Without a target, the command selects the attached goal or the only matching goal; `/multiloop` shows all runs.
- Show the selected working folder in the Windows launcher before it opens a terminal, with an option to remember it for later launches. If the saved folder is unavailable, the launcher asks for another folder instead of opening a different one. The launchers and installer use a transparent JZ icon.
- Report catalog access failures with the cause and the action to take: DNS resolution, connection, timeout, proxy authentication, HTTP 401, 403, or 407, certificate verification, or local catalog-data access. The first refresh failure is retained until a refresh succeeds, and `catalog status` reports it as `Last error` with the overall status degraded.

### Changed

- Explain held flow work in `/flow`: the submitted source, the stage that failed, the owning task and its dependencies, and the original failure cause after a reset.
- Render `batch_web_fetch` as one row per requested URL with its queued, fetching, done, or error status, elapsed time, and extracted size, instead of one summary line.

### Fixed

- Shorten Windows installer activation by checking startup files and the CLI instead of hashing the entire payload. Show an animated progress bar and the active step after extraction. Keep full diagnostic verification available through `JouzuConsole.exe --verify`, with file-count progress.
- Continue automatic work across mid-run compaction, including compaction that keeps no original transcript tail. Recovery verifies the compaction boundary and earlier delivery instead of replaying input, and settles the terminal response from history when the active summary covers it.
- Keep the continuation instruction in model context so a requested compaction continuation is admitted instead of rejected.
- Keep `/flow` inspection and reset usable while work is held: report released holds, retain the original admission error and request receipts across a reset, and defer competing idle dispatches.
- Return task tool authority to the invoking work after a task completes automatically, and allow task inspection without granting authority to the completed task.
- Authenticate catalog models with the saved Shisa login, so `/login shisa` alone supplies the account's models without an environment key or a separate catalog token.

### Testing limits

- Flow recovery and compaction changes are covered by assembled-session and unit tests. No live provider session has been resumed against the rebuilt implementation.
- Native Windows Server 2025 tests cover launcher behavior, update discovery, activation checks, and progress visibility. Clean Windows 10/11 testing, visual scaling, desktop proxy authentication, and live model access remain unverified.
- Catalog login and failure diagnostics are covered by tests with environment keys unset and by a loopback HTTP fixture; no live gateway or paid model request was made.

## 0.1.10 - 2026-09-15

### Added

- Add an unsigned Windows installer preview with per-user installation, bundled Node.js/npm, Git Bash, Windows Terminal, ripgrep, and fd. Desktop and Start menu shortcuts open a project-folder picker and Jouzu setup. Installation verifies the payload before activation, supports rollback, and preserves user data outside the installation directory on uninstall.
- Inspect the loaded flow runtime with `/flow runtime`, including build and extension identity, and warn when a rebuild requires restarting the session.

### Changed

- Start resumed interactive sessions with automatic turns paused. Your next message or `/flow resume` releases the pause; inspecting `/flow` leaves it paused.
- Render flow wakes as readable wait and result summaries, with the full envelope available on expansion. Present structured wait and result content to the model without nested JSON serialization while preserving receipts and source bytes.
- Explain how task continuations, background completion notifications, and dependency waits work together in agent guidance. Encourage waiting for completion instead of repeated polling.

### Fixed

- Stop the full background process tree on Windows so child processes do not survive task cancellation or session shutdown. Ignore late completion notifications after their flow controller closes.
- Return rendered page bodies and the full search result list to the model. Mark truncated pages, empty searches, and searches that reach the requested result limit.
- Attach browser screenshots to tool results, default screenshot requests to JPEG, and report images over 1 MiB with size-reduction instructions.
- Recover flow admission after compaction, interrupted requests, and sustained use exhaust retained history. Preserve pending user input and results through cancellation and recovery, and keep `/flow reset` usable for recoverable retained state.
- Reopen oversized flow journals by checkpointing retained state without loading the entire journal into one string.
- Bind task continuations and wait-decision turns to their owning work so authorized background and wait tools remain usable. Respect task holds and reject stale continuations.
- Recheck quiet background processes through producer snapshots. Keep health decisions on the affected wait so later waits and completion results remain usable; repair older execution health records on reattachment.
- Preserve top-level reasoning-token usage reported by compatible providers.

### Testing limits

- Completed live flow probes found no new session lockups or input/result-loss defects after the repairs; some scenarios remain unverified. Cross-turn management of another work's wait remains restricted; users can cancel a wait with `/flow cancel <token>`.
- The Windows installer is an unsigned preview distributed through GitHub Releases. Native build and acceptance testing covers Windows Server 2025 x64. Clean Windows 10/11 testing remains pending; code signing is planned for v0.2.0.

## 0.1.9 - 2026-09-13

### Added

- Offer Shisa account signup or sign-in during interactive first-launch setup, with signup-credit eligibility explained. The choice is saved; skipping leaves `/login shisa` available later. Configured Shisa credentials suppress the offer.
- Sign in to Shisa with `/login shisa`. Jouzu saves a dedicated API key for inference, the Shisa model catalog, and voice. `/logout shisa` and Shisa in `/logout` attempt server revocation, then remove the local credentials and device link. Unconfirmed revocation includes dashboard disconnect instructions.
- Coordinate automatic turns with session flow control, enabled by default. Completions wait for active work and queued messages, then arrive in batches. Waits have deadlines and can check background-process health. Use `/flow` to inspect held work, pause or resume automation, retry withheld requests, and resolve interrupted turns. Set `JOUZU_FLOW_CONTROL=0` to disable it for a session.
- Save catalog bearer tokens in Settings / Catalogs with private file permissions. Environment variables take precedence. Sources with missing credentials can be saved and configured later; removing a source or disabling its authentication removes its saved token.
- Set **Maximum context** in Settings / Catalogs to lower model context windows. Compaction, context usage, and model-switch checks use the ceiling. An explicit local `modelOverrides.contextWindow` takes precedence; turning the ceiling off restores declared windows.
- Diagnose incomplete catalogs with `jz doctor` and `jz catalog status`: report missing fields needed to add models and undeclared thinking levels that limit reasoning controls.

### Changed

- Advance task lists through their remaining work by default unless interrupted. Reorder tasks with `TaskReorder`; `TaskList` shows the run order and next task.
- Deliver flagged web results with TextGuard findings and instructions to treat the content as untrusted data. Flagged skills still require approval. `/textguard strict` withholds all flagged input; `/textguard off` disables scanning for the session. Child agents inherit the parent's mode.
- Review TextGuard decisions in a scrollable list with finding locations and escaped content. `/textguard reports` shows informational and warning reports. **Always allow this exact content** saves approval across restarts; changed content, scanner, or policy requires another decision. Interrupted checks can also be approved when the full content was captured.
- Pause automatic turns after an interrupt; your next message or `/flow resume` releases the pause. `/flow reset` repairs a stuck session when idle without stopping background jobs or deleting its execution records.
- Limit retained flow-control history while preserving the records needed to explain held work.
- Use declared catalog thinking levels and defaults while preserving explicit per-model preferences. Ignore unknown level names so newer catalogs still load.
- Accept the saved Shisa login for voice, including its speech endpoint. `SHISA_API_KEY` takes precedence. Logout cancels recording and suppresses Shisa access in that process until sign-in, leaving environment variables unchanged.
- Show diagnostics and configuration plans with consistent headings, aligned values, and problems listed first. Status remains readable without color.
- Give child agents the parent's model-specific guidance and allow a per-run `model` override, including `same` for the parent's model.

### Fixed

- Save Shisa credentials and link state before acknowledging delivery. Failed storage leaves delivery unconfirmed; failed acknowledgement retries ask you to sign in again.
- Preserve the prompt editor and flow control when replacing a session, and keep queued user messages pending after an interrupted turn.
- Retain unread background-task summaries after clearing a task, and stop reporting delivered input as held.
- Keep flow recovery available after interrupted or partially recorded requests, and release goal work after local commands finish.
- Serialize Camoufox fetch and search calls so concurrent calls cannot close each other's pages.
- Show a failed child run's provider error. Require a full `provider/model` when a model name matches multiple providers.
- Let an RPC session finish an accepted prompt after end-of-input, and preserve machine-readable Pi output byte for byte.

### Development

- Serialize source builds, reuse an unchanged extension bundle, check Go before building, and use Windows' built-in `tar.exe` for archive extraction.

### Testing limits

- Flow-control tests substitute providers; live-workload qualification remains separate. Shisa login/revocation and voice still need live-service, microphone, and platform-permission checks. See [Testing](https://github.com/shisa-ai/jouzu/blob/main/docs/testing.md).

## 0.1.8 - 2026-09-07

### Added

- Scan skills and web results locally with bundled TextGuard, enabled by default without a separate Python installation. Use `/textguard` to review withheld content and approve it for the current session. The review lists viewing the flagged content first, shows the exact body with its fingerprint, and explains each finding in plain language. `--jouzu-textguard-files` also checks ordinary file reads, including child-agent reads. Scanning does not establish that content is safe.
- Dictate into the prompt with `/voice`. See live transcription while recording, then use `/voice stop` to insert final text for editing. Missing speech is marked `[garbled]`; the prompt is never sent automatically. Requires `SHISA_API_KEY` with realtime speech access. Audio goes to Shisa; Jouzu writes no recording files.
- Build a source checkout with `npm run dev:setup`. Global linking through `npm run dev:link` and automatic rebuild hooks are opt-in.

### Changed

- Remember your reasoning-level override for each model. Without an override, use the catalog's default reasoning level, then the configured global default. Explicit startup settings and resumed-session settings retain precedence.
- Batch unread background-task and child-agent completions after active work and queued messages finish. Results the agent has already read do not trigger another completion response. The agent can acknowledge a delivered batch with **No reply needed** without generating another response.
- Show child runs with themed status, model, assignment, and outcome summaries instead of raw JSON. Expanded output includes usage and review details; completion does not mean the work was approved.
- Let child agents use a chosen working directory and read sibling repositories with their enabled tools. The working directory is not a filesystem sandbox. Review identity checks cover the selected checkout, not every repository mentioned in an assignment.
- Raise default child limits to 500 turns and two hours. Saved role settings and active runs keep their existing limits.
- Align Palette tabs, Workflow and Settings rows, selection highlights, and status colors. Allow plain-HTTP catalog sources with a warning that authentication tokens are sent unencrypted.

### Fixed

- Deliver child completion and queued-cancellation notifications across parent turns, and retain unread completion records across reloads.
- Preserve line breaks in child output and separate run details from their actions in Workflow.
- Bound skill discovery reads, directory iteration, and inventory size before parsing, so an oversized or hostile skill directory cannot consume unbounded work; discovery fails closed with an explicit diagnostic.
- Keep Catalogs selections, transport warnings, forms, and messages within the visible overlay on short terminals; page long failure text and expanded model lists contiguously.
- Build declared Git dependencies and prepare native TextGuard checks during source setup.

### Testing limits

- Voice microphone permissions, device behavior, and transcription quality still need live testing. Over SSH, capture uses the microphone on the machine running Jouzu.

## 0.1.7 - 2026-09-05

### Added

- Configure agent roles, models, and instructions in `/workflow`. Launch child agents, read their output, send follow-ups, stop them, and resume saved runs. Read-only reviewers report whether the workspace changed during review.
- Add catalog models to configured providers and apply names, capabilities, and token limits to active sessions without rewriting `models.json`.
- Add optional TextGuard scanning for skills and web results. It requires a separate TextGuard 1.0.0 installation and is off by default.

### Changed

- Upgrade Pi from 0.84.4 to 0.85.1 and use Pi WebAIO for readable web fetches.
- Install the Camoufox client and browser on first rendered fetch or search, rather than bundling the client in every npm install. `jz doctor` reports its installation state.
- Reduce packaged dependency files and index catalog lookups to reduce installation and model-picker work.
- Preserve useful document structure and sound wording in the Clear Writing skill.

### Fixed

- Include cross-platform clipboard bindings, select the web transport for the installed platform, and use SQLite prebuilt binaries instead of requiring a C++ compiler.
- Keep updates, help, and diagnostics available when interactive runtime imports fail.
- Preserve Jouzu terminal titles and explicit thinking settings; suppress automatic upstream release-note banners.
- Fix catalog cancellation, timeouts, response limits, activation, cache retention, and per-source error handling.
- Use public absolute documentation links in the npm README.

### Release checks

- Require Linux, macOS, and Windows qualification, including a published v0.1.6 upgrade to the candidate, restart, and rollback.
- Publish the exact tested npm tarball and attach the same package, checksums, and manifest to GitHub Releases. Verify registry signatures, provenance, and package bytes before reporting completion.

## 0.1.6 - 2026-09-03

- Publish the complete repository README on npm instead of the condensed package copy, and require byte-identical root, package, and packed README content before release.
- Keep the v0.1.5 runtime and exact Pi 0.84.4 dependency unchanged. Qualify this documentation release on Linux and macOS with Node 22 and 24; Windows release qualification is paused while package size and updater rollback time are reduced.

## 0.1.5 - 2026-09-03

- Add a built-in `shisa-api` catalog source: when `SHISA_API_KEY` holds a bearer token, Jouzu reads the account's model catalog from the deployed Shisa endpoint with no source configuration, refreshes each enabled source with an available credential in the background at interactive startup, and keeps serving cached catalogs. The token is sent only as the source's authorization header, is never written to configuration, cache, or diagnostics, and authenticated refresh never follows redirects. Without the key and without a configured source, Jouzu makes no catalog request. A manual registration with the same endpoint and credential reference keeps its label, enabled state, and cache; the built-in source can be disabled in Settings / Catalogs without storing a credential.
- Manage multiple catalog sources in Settings / Catalogs (`/catalogs`): add, edit, enable/disable, refresh, and remove named sources with per-source ETag validation, account-partitioned cache, mass-change quarantine, and last-known-good retention. `jouzu catalog status|refresh [source-id]` and `jouzu catalog accept REVISION --digest SHA256 --source SOURCE_ID` provide CLI parity; `JOUZU_MODEL_CATALOG_URL` and `JOUZU_MODEL_CATALOG_TOKEN` remain a single-source shorthand when `catalogs.json` is absent.
- Move the goal surface into `pi-multiloop` 0.4.0 and drop the separate `@lhl/pi-goal` package. `/goal`, `get_goal`, and `update_goal` work as before and now come from the same package as `/multiloop`, so a goal is listable and resumable alongside measured runs. Existing goals from 0.1.4 remain readable. The bundle falls from ten release-owned extensions and two package skills to nine and one. A separately installed `@lhl/pi-goal` copy now conflicts with the release-owned goal tools; the load error identifies the copy and points to `jz config` to disable or remove it.
- `/goal <objective>` starts immediately: it derives its own lane, mode, and scope instead of asking setup questions. `/multiloop` reaches a measured launch on one approval rather than a clarification round.
- Report elapsed time, turns, tool calls, and token totals per run in `/goal` and `/multiloop status`. These counters are no longer written into the model's context, where a running total read as a context-window gauge and could cut work short.
- Let the agent ask for context compaction with `compact_context`. The request runs after the current turn ends, uses the bundled pi-vcc compactor, and leaves earlier messages searchable through `vcc_recall`.
- Restore the last dispatched model and its thinking level in a new session, after an explicit `--model`, a resumed session's recorded model, and the project default. Recency updates only after the selected model dispatches its first request.
- Compare model-switch context fit against a 4,096-token safety margin instead of the model's maximum output cap, and offer confirmed compaction before switching to a model whose context is too small.
- Show Models and Settings as top-level Palette sections with `Tab`/`Shift+Tab` moving between them. In Models, `←` and `→` change the Recent, Favorite, or All view, typing or `/` focuses search, a non-empty query ranks the full model inventory from every view, and `Esc` returns to browsing with the query intact before another `Esc` closes the Palette.
- Toggle a Models favorite with `Ctrl+F`, replacing the `Shift+Enter` and `Ctrl+Shift+S` accelerators. `Ctrl+F` reaches the application as a plain control byte, so favoriting no longer depends on the terminal reporting a modified Enter: a terminal that sent an unrecognized `Shift+Enter` did nothing, and one configured to send a bare newline selected a model instead of favoriting it. Inside the Models search field `Ctrl+F` takes precedence over cursor-right, where `→` remains available. Rebind through `jouzu.model.toggleFavorite` in `keybindings.json`.
- Start without Smart Fetch or Camoufox tools when their native bindings cannot load: Jouzu displays a warning and `jz doctor` lists the disabled tools, reports the underlying error, and exits with status 1. The selected native bindings support glibc 2.28 or newer.
- Qualify the bundled extension set on Linux, macOS, and Windows with Node 22 and 24.

## 0.1.4 - 2026-08-27

- Bundle ten release-owned Pi extensions for scheduling, background processes, readable and rendered web access, code previews, tasks, goals, measured loops, context recall, and skill discovery, plus the `pi-goal` and `multiloop` package skills. Matching user-configured copies are suppressed without changing user settings; unrelated Pi packages remain user-managed.
- Add the optional model catalog and `jouzu catalog status|refresh|accept|validate|conformance` commands, with strict duplicate-key and credential rejection, bounded streaming refresh, account-partitioned private cache, ETag validation, mass-change quarantine, and last-known-good retention.
- Add separate opt-in first-run imports for stock Pi `models.json` and `auth.json`; both default to no, preserve source and destination files, and record a local receipt.
- Restore the last Models filter used when the picker opens again.
- Keep queued model switches responsive during active calls, advance repeated `Ctrl+P` presses through queued favorites, and avoid floating Palette overlays on terminals that render inline images above text.
- Preserve JSON `__proto__` as an own property during catalog validation, report picker-state and cached-catalog warnings independently, cap response bodies while streaming, and make model-picker tests independent of the developer's terminal.
- Default isolated Jouzu settings to quiet startup while preserving explicit settings and `--verbose` resource output.
- Route pi-vcc configuration to Jouzu's isolated agent root.
- Add on-demand Clear Writing and database-free Source Check skills to the Core and JA profiles.
- Expand Clear Writing to cover drafting, revision, audit, documentation structure, terminology, and accessibility; point Pi's default system prompt to it while preserving custom prompts.
- Group Core capability selection for session recall, web research, finite tasks, goals, measured loops, background processes, and scheduled prompts; add an untrusted-web rule and routing evaluation corpus.
- Keep current-state skills and documentation focused on active capabilities; reserve prior-component references for versioned release and migration records.
- Qualify the bundled extension set on Linux and macOS. Native Windows qualification remains pending; v0.1.3 is the last release qualified by the full Windows matrix.

## 0.1.3 - 2026-08-26

- Route `/model` and `Ctrl+L` through the Jouzu Models view when slash autocomplete is visible and when Pi copies its stock handlers directly into the Prompt Frame.
- Refresh Pi's effective model inventory when the Models view opens; retain cached models with an in-view warning when refresh fails or times out.
- Use one global favorites list: `Ctrl+F` toggles membership, while `Ctrl+P` and its reverse binding cycle available favorites that fit the active context and effective model scope.
- Remove project favorites, `Alt+F`, and `/scoped-models` from Jouzu's interactive surface. Explicit and configured Pi model scopes continue to constrain the usable inventory.

## 0.1.2 - 2026-08-25

- Add the Jouzu Palette Models view on `/model` and `Ctrl+L`, with Recent/Favorite/All filters, result counts, exact provider/model search, current and previous choices, global favorites, project/global recents, session-only selection, user-local project defaults, documented startup precedence, context-fit blocking, and floating/replacement presentations.
- Add `Ctrl+/` and `Ctrl+?` Jouzu help shortcuts and show the model/help shortcuts in the Session Line.
- Preserve open editor autocomplete behavior before application-level key handling.
- Add the built-in Jouzu Prompt Frame, Session Line, and responsive Status Bar with provider-neutral local facts and CJK/ANSI-safe width degradation.
- Match the retained Session UI color baseline through Jouzu-owned semantic style roles, with a bright Jouzu-cyan Prompt Frame rail that can be replaced by a future global theme.
- Add a public Pi candidate checklist and reverse-chronological update log, including fail-closed v0.84.3 provenance and host-seam findings.
- Preserve project-default activation, failed-selection persistence boundaries, and replacement-editor cursor/paste state; sanitize model labels and render Jouzu RGB roles through the terminal's truecolor, 256-color, 16-color, or no-color mode.
- Identify linked development builds by UTC build time, source commit, and dirty-worktree state without changing the published package version.
- Add experimental `jouzu doctor --json` schema 1 with machine-readable fields and issues; its structure and identifiers may change before v0.3/v0.4.
- Style the Palette through the same Jouzu semantic color roles as the Session UI, so one terminal color policy covers every Jouzu-owned surface.

## 0.1.1 - 2026-08-23

- Change the queued follow-up shortcut from `Tab` to `Ctrl+Enter`, leaving `Tab` available for Pi editor autocomplete.
- Back up and migrate only the exact v0.1.0 `Tab` binding recorded as Jouzu-owned; preserve user-owned and modified bindings.

## 0.1.0 - 2026-08-20

- Launch exact, qualified Pi 0.84.2 through the `jouzu` and `jz` commands while preserving Pi CLI modes and blocking independent Pi runtime self-update drift.
- Automatically update eligible global npm installations before interactive startup by default, with exact-version SHA-512 verification, local rollback, installed-runtime validation, restart-loop protection, explicit status/check/apply/policy commands, and safe source/local/npx fallback.
- Isolate Jouzu configuration, authentication, packages, profiles, and sessions from stock Pi global state on Linux, macOS, and Windows, with `jz --session SESSION_ID` exit guidance that resolves Jouzu's session root.
- Add non-mutating diagnostics, an adaptive Unicode startup presentation, and a provider-neutral `/status` session summary.
- Seed Pi-compatible Jouzu keybinding defaults once (`Tab` follow-up and `Ctrl+Up` dequeue), with semantic-action planning, explicit conflict-safe apply/reset, backups, ownership receipts, user override preservation, and terminal portability diagnostics.
- Bundle a language-neutral Core fallback and optional JA preview with explicit first-run consent, deterministic manifests, dry-run plans, conflict detection, backups, atomic application, safe profile switching, and automatic pre-launch reconciliation.
- Add deterministic Japanese/CJK, encoding, path, terminal, packed-install, and exact Pi compatibility gates.
- Establish npm as the only functional v0.1 channel; PyPI remains the non-functional 0.0.1 reservation.

## 0.0.1 - 2026-08-03

- Reserve the initial Jouzu package names with minimal preview stubs.
