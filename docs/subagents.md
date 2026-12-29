# Agents and runs

Open `/workflow`, or choose **Workflow** in the Palette. Agent definitions appear above **Runs** in the same scrollable pane, including while children are active. Select a definition with `↑`/`↓` and press `Enter` to edit its model, instructions, and execution settings. Page Up/Page Down scrolls longer panes; a position indicator shows content above and below.

Fresh installations provide `coder` and `reviewer` child presets with `model: "same"` and `thinking: "same"`. Each launch or resume uses the main session’s selected model and reasoning effort. A running or queued child keeps the settings captured when it was requested. Saved definitions keep your choices.

The editable `orchestrator` preset applies to the main conversation. In Workflow, choose **Same as this session** for a model and **Same as main** for thinking to inherit those settings. An explicit model or effort stays fixed on resume. A bare model ID must match exactly one provider; the model picker also offers exact `provider/model` selections. Jouzu reports missing or ambiguous models without substituting another model.

Workflow and subagent summaries show the provider or catalog's friendly model name. The picker also shows the provider and catalog source; saved selections retain exact identifiers. Expand role or run output to inspect those identifiers.

For a single assignment with several workers or reviewers, choose a [Fleet recipe](fleet.md) in **Workflow**. Its child attempts appear together under **Grouped runs**. The run records the model and role revisions it used. Resuming a recipe requires the same revisions.

## Side conversations

`/btw` uses a user-owned child session with no tools or extension resources. Its
answers are not delegated-worker completions and do not appear in Workflow or
wake the main agent. The Subagents switch does not disable side questions. See
[Side conversations](side-conversations.md).

## Language inheritance

Each launch or explicit resume inherits the calling agent's active response-language preference. Artifact-producing children also inherit its per-field artifact policy. Running and queued children retain their launch snapshot; staged Settings changes apply only after the next-turn boundary. UI locale does not select child language, and preservation-only or structured roles keep their output restrictions. See [Language, locale and prompt instructions](language.md#child-agents) for profile fallback, precedence and exact-text boundaries.

## Enable or disable subagents

The **Subagents** row controls child execution for this session. Select it and press `Enter`, `Space`, or `←`/`→` to switch **On** or **Off**. The choice survives reload and session resume; new sessions default to On. Other parent sessions are unaffected.

Command shortcuts are `/workflow on`, `/workflow off`, and `/workflow toggle`. Turning subagents off blocks launch, resume, and steering, cancels queued work, and stops running children. The Palette asks for confirmation when children are active; `/workflow off` and `/workflow toggle` apply the requested change directly. Files already written remain. Turning subagents back on does not restart stopped work.

## Concurrency and child writers

The **Concurrency** row opens a form showing the current limit. Press `Enter` there to save a value from 1 to 32, or `Esc` to discard the edit; anything else is reported without saving.

The **Child writers** row chooses what children with `write`, `edit`, or shell tools may do to one workspace: **In parallel** or **One at a time**. Both rows write `agents.json` and apply to the running session immediately, so a raised limit starts queued work without a relaunch.

Every launch has a working directory, which defaults to the parent session's directory. The assignment form's **Workspace** row and the `workspace` argument of the `subagent` tool point a launch at another existing directory, such as a second worktree. Resume keeps the directory saved with the run.

Definitions, main-session roles, run history, output reading, Stop, and completion acknowledgements remain available while subagents are off. The main agent receives the enabled state in its system prompt and is instructed to work directly when disabled. A disabled assignment call reports the setting rather than starting a child. Only the user should re-enable subagents.

## Definitions

**Save** writes the definition. **Cancel** or `Esc` discards the form. Model selection and instruction editing change the draft; save the form to retain them.

In the multiline editor, `Enter` inserts a newline and `Esc` returns the text to the form. Cancelling the enclosing form discards that text too. Applying, launching, or deleting a definition requires saving or cancelling pending edits first.

**Use in main session** changes the idle main agent's model and thinking setting, and adds the role's instructions to subsequent turns. The main session keeps its conversation and tools. **Launch agent** opens an assignment form and starts a separate child session after you submit it; the form's **Workspace** row names the child's directory and defaults to the parent session's. Child tools and execution limits apply to child runs. Editing a definition affects future launches; existing runs retain their saved definition.

**Add agent** and **Duplicate as new agent** support arbitrary role names. Behavior follows the definition's fields, including **Review only**, rather than its name. Review-only definitions run as children and restrict built-in tools to `read`, `grep`, `find`, and `ls`. Bundled extension tools are also available; review-only is an assignment policy, not an OS security boundary.

Definitions are stored in `agents.json` in Jouzu's configuration directory (`jz doctor` shows the directories). With `JOUZU_HOME`, this is `$JOUZU_HOME/agents.json`. The file contains `schemaVersion: 1`, `maxConcurrent`, `workspaceWriters`, and a `roles` array. Each role has:

| Field | Meaning |
| --- | --- |
| `id`, `description` | Unique lowercase ID and a display description. |
| `model`, `thinking` | Model selector and reasoning effort; either accepts `same` to follow the main session on launch and resume. |
| `instructions` | Inline instructions, up to 32,000 characters. |
| `placement` | `main`, `child`, or `both`. |
| `judging` | Fresh review context with read-only built-in tools; requires `child`. |
| `tools` | Built-in child tool names: `read`, `grep`, `find`, `ls`, `write`, `edit`, `bash`, `powershell`. Bundled extension tools are loaded separately. |
| `timeoutSeconds` | Default 7,200 seconds (2 hours). Runtime accepts 10–2,147,483 seconds (about 24 days). |
| `maxTurns` | Default 500. Accepts whole numbers from 1 to 9,007,199,254,740,991. |

Saved definitions keep their configured limits. Edit and save them to use different limits; active runs and resumed follow-ups retain their original definition. The runtime ceiling avoids Node timer overflow; for example, 259,200 seconds allows a three-day run. A run stops at whichever limit it reaches first.

`maxConcurrent` defaults to 4 and accepts 1–32. `workspaceWriters` accepts `parallel` (default) or `serialize`; a file written before the setting existed loads as `parallel`. Workflow applies both settings to the running session when they are saved, and editing the file directly takes effect when a parent session attaches. The queue holds up to 32 waiting tasks.

With `parallel`, children may write in one workspace at the same time and the workspace lock is not used; two children editing the same files can overwrite each other, so give concurrent writers separate worktrees or separate files.

With `serialize`, roles with write, edit, or shell tools run one at a time per workspace; within a parent session, readers also wait for its writer, and separate Jouzu parent sessions serialize child writers through a workspace lock. Main-session edits and external programs do not participate in that lock.

## Delegation from the main agent

The main model receives the `subagent` tool:

```json
{"op":"roles"}
{"op":"launch","role":"coder","task":"Implement the assigned parser change. Run its focused tests and report files, results, and remaining work."}
{"op":"launch","role":"reviewer","workspace":"../target-repo","task":"Review this repository and ../reference-repo. Read their instructions. Report each repository's HEAD, inspected changes, findings, and coverage separately."}
{"op":"list"}
{"op":"read","id":"<run-id>","offset":0}
{"op":"steer","id":"<run-id>","task":"Keep the existing public API."}
{"op":"stop","id":"<run-id>"}
{"op":"resume","id":"<run-id>","task":"Address the reported failure and rerun the check."}
```

Only `op` is required by the shared schema. Each operation checks its own inputs: launch needs `role` and `task`; read/stop need `id`; resume/steer need `id` and `task`; acknowledge needs the delivered `batchId`. Roles, list, and parent trace need no other fields. Launch defaults to fresh context and the parent's workspace.

Omit unrelated fields. If a strict provider requires every field, use `null` for unused optional fields—not empty strings, empty arrays, or invented IDs. For example, a fresh launch must omit `entryIds` or set it to `null`. If that field is rejected, remove it and retry; changing to splice would change the context shared with the child. Splice requires actual IDs obtained through parent trace. An interface that requires unrelated fields but rejects both omission and null cannot represent a valid call; report that interface error rather than guessing values.

Before delegating, the main agent calls `roles` to check live availability and current definitions. It returns `{ "enabled": true, "maxConcurrent": 4, "workspaceWriters": "parallel", "roles": [...] }`, or `enabled: false` with a reason and the configured roles. Definitions can change during a session; choose a role with `child` or `both` placement. Launch checks the current definition and enable setting again.

Only you can change a role's model through Workflow. The tool rejects model overrides, and the agent is instructed not to edit agent configuration to select another model. New launches use the current definition; resume uses the definition saved with that run. A saved `same` model or thinking setting follows the main session’s current selection on each launch or resume. Explicit choices remain fixed.

Launch returns immediately with a run ID. Unread terminal summaries arrive in a batch after active work and queued messages finish, including successful completion, limit exhaustion, timeout, cancellation, and crashes. Each batch includes status counts and a bounded sample; omitted results remain available through `list` and `read`. A notification reports completion, not acceptance of the work.

`list` returns up to 20 runs; pass its `nextOffset` to continue. `read` pages event output and returns a UTF-8-safe byte `nextOffset`, plus terminal status and a short outcome when the run has ended.

When flow control verifies that all terminal-output pages reached the model in successful requests, that result does not cause another completion turn. Running reads, incomplete page coverage, UI reads, and results removed by a content policy do not dismiss a pending notification. If final-input receipts are unavailable, the completion notification is retained.

Run summaries include the saved child session path for reading complete messages when event previews are truncated.

The terminal preview for `read` shows tool counts for that page and a short assistant message or result. Expand it for readable events and the next byte offset. Records split across pages are omitted from the preview; the agent still receives the original page content and pagination fields.

For a batch that needs no user-facing reply, the agent can call `subagent` with `op: "acknowledge"` and the delivered `batchId` as its only tool call. The visible result says **No reply needed** and ends that notification response without an extra model request. The ID must belong to a batch received in the current run. This action does not hide assistant text or discard queued user work.

Pending notification records survive reload. Delivery is confirmed from conversation history; it does not prove the agent inspected every underlying result. If notification delivery fails or its content is changed by a policy, Jouzu warns and retains those results without retrying them automatically. Later completions can still notify.

Inspect retained results with `list` and `read`; reload when idle to retry.

A steering receipt records acceptance into the controller and then whether the child queued or rejected the message; queuing does not prove model consumption.

Set `workspace` on launch to choose the child's working directory and the repository used for candidate identity (see [Review evidence](#review-evidence)). Paths may be absolute, relative to the parent directory, or start with `~`. It defaults to the parent's working directory. Empty or whitespace-only `workspace` values use that default.

Discovery and run-management operations ignore this launch field. Resume accepts an omitted, empty, or matching workspace; changing its directory requires a new launch. This directory does not restrict file access.

Tool results and completion messages show a themed summary of role, model, status, assignment, short run ID, workspace, and available outcome. Expand tool output for the full ID, token/cost details, and candidate identity metadata.

Zero token counts are omitted; unknown cost is labelled unknown. Terminal elapsed time includes queue time. Status labels carry the same meaning with color disabled. A completed status records process completion, not acceptance.

**Runs** provides output reading, messaging, Stop, and Resume. Stop requests tool cancellation, then forces process cleanup after a grace period. Files already written remain. Resume starts another run using the original role revision, workspace, and saved child conversation. Inherited model and thinking settings are resolved again from the main session; explicit settings stay fixed. Use a new launch for a fresh context or changed definition.

## Subagent dashboard

The dashboard sits above the Session Line, which stays directly on top of the prompt. It groups work into sections, each opened by a divider that names the section and counts its items, for example `── Agents · 1 running · !1 ─────`.

Rows under a divider show a marker (`⠋` running, `○` queued, `✔` done, `✗` failed or cancelled, `!` needs attention), the run's role, elapsed time, and its current tool and task. When space runs out, a section shrinks to its divider, which keeps its counts and names the command that shows the rest. A blank line separates the panel from the Session Line and prompt.

The `!N` count on the Session Line shows how many items need attention. It stays visible when the dashboard is hidden and takes priority over the model name when space is tight. A child's result stays counted until it is delivered to the model or read in full; seeing the row does not clear it. Its row leaves the panel after 30 seconds, but the count remains.

A flow condition clears once flow control resolves it, and `/flow` shows the details.

Settings / Catalogs has a **Dashboard** choice: `compact` (up to 12 lines), `expanded` (up to 24), or `hidden`. The panel also limits itself to one third of the terminal height and the space left by the prompt and other dock components, so running children stay listed while the terminal has room. Finished runs stay listed for 30 seconds.

- `/subagents` opens **Workflow → Runs**, with output, message, Stop, and Resume controls.
- `/subagents hide` hides the dashboard for this session without stopping work or clearing attention.
- `/subagents show` restores the saved display mode, including `hidden` if that is the saved choice. The session-only override resets when the session starts or reloads.

The Runs detail view includes the workspace. Incoming run updates preserve the selected run. In non-interactive mode, `/subagents` reports run summaries as JSON.

## Parent context

Launch accepts `context: "fresh"` (default), `"fork"`, or `"splice"`:

- **Fresh** starts with the assignment, without injecting parent conversation.
- **Fork** adds the active parent branch as bounded reference text.
- **Splice** adds selected message or compaction entries from the active parent branch. Supply 1–100 `entryIds` found through the parent trace. IDs from other branches are rejected.

`parentContext` controls the child's read-only `parent_context` lookup tool. It defaults to true for ordinary roles and false for review-only roles. A fresh child can therefore look up parent history without having it injected into its starting conversation. For independent review, keep fresh context and parent lookup off; explicitly sharing parent history can bias the review.

```json
{"op":"launch","role":"coder","task":"Implement the agreed parser change.","context":"splice","entryIds":["<entry-id>"],"parentContext":true}
```

The snapshot captures the active parent branch before provider authentication and stays fixed through resume. It excludes thinking blocks, images, system messages, tool declarations, and extension state. Historical tool calls are reference text, not executable pending calls.

Inherited text is limited to about 64,000 characters, with 8,000 per entry; lookup uses trace paging. Snapshots larger than 32 MB are rejected: turn lookup off and use fresh context or a focused splice.

Resume keeps the original snapshot and lookup policy; launch a new child to change them. Workspace and context settings appear in run details. Context sharing selects what is supplied to the child; it is not a filesystem sandbox.

## Session traces

Use `subagent` with `op: "trace"` to inspect saved conversation entries. Supply a run `id` for a child, or omit it for the parent session:

```json
{"op":"trace","id":"<run-id>","kind":"tools","limit":20}
{"op":"trace","query":"parser decision"}
{"op":"trace","entryId":"<entry-id>"}
```

`kind` accepts `all`, `messages`, `tools`, `errors`, or `compaction`. `query` is a case-insensitive literal search. Results include entry IDs, text, tool-call arguments and linked results, and compaction summaries; thinking blocks and images are excluded. The trace reads the saved file without migrating or rewriting it and can include entries from other branches of that session.

Each call scans at most 8 MiB and returns at most 100 records (default 20) with a response bounded to 46 KB. Large records contain a UTF-8-safe preview. Continue with `nextOffset`, a JSONL byte cursor, using the same filters.

A partial last line returns a retry cursor; malformed complete lines report an error. A single entry larger than the scan budget may require direct file inspection. Trace remains available when subagents are disabled and does not acknowledge completion notifications; use `read` or the delivered batch's acknowledgement instead.

In the agent's `bash` and `powershell` tools, `PI_SESSION_FILE` names the current conversation file and `PI_SESSION_ID` its session ID. `PI_SESSION_FILE` is unset when the session is not saved. Other saved files are under Jouzu's state directory: `jz doctor --json` reports it in its `fields` list, in the entry whose `id` is `paths.stateDir`. Parent conversations are saved in its `sessions/` folder as `<UTC timestamp>_<session-id>.jsonl`, unless Jouzu was launched with `--session` or `--session-dir`.

The child runs of one parent session share `subagents/<parent-digest>/`. Each run has a `<run-id>/` folder that holds `run.json` (the run record) and `events.jsonl` (its execution output). The child conversation file is in the folder of the run that started it, and a resumed run continues that file; `op: "list"` reports its path as `sessionFile`. A launch with parent lookup on (`parentContext`, which defaults to true for ordinary roles), or with `fork` or `splice` context, also saves a parent snapshot as `parent-context.jsonl`. The child gets the `parent_context` tool only when parent lookup is on, and a resumed run keeps the original snapshot and setting. `/btw` side conversations are saved as runs too, but `subagent` does not list, read, or trace them.

Flow-control state is in a `flow/` folder: at the state root for the parent session, and beside the child conversation for a child. It holds one folder per session branch, with `schema.json`, an `owner.sqlite` lock, and a journal under that folder's own `sessions/flow/`. Beside the branch folders, `session-registry-v1/` holds one folder per session that lists its branches. A session's flow folders are created when flow control first records something for it. Folder names are digests of 32 lowercase hexadecimal characters; find a child's folder from its `sessionFile` instead of computing the digest.

Child runs saved before v0.1.15 are in a `subagents/` folder whose name is a 64-character digest. `subagent` cannot list, read, or trace them; read those files directly. When a session branch is next opened, Jouzu renames its flow folder from the 64-character name to the shorter one if it can.

## Assignment guidance

Core and JA include the `jouzu-delegation` skill for writing launch assignments, steering messages, and resume handoffs. The default prompt routes the parent to it when both the skill and `subagent` tool are available. You can also load it with `/skill:jouzu-delegation`.

While subagents are enabled, every parent model receives a short checklist: write complete sentences with normal spacing; provide one objective, verified context and file paths, constraints, acceptance checks, and an explicit stopping point and report. Follow-ups should state what changed and what remains authorized. The skill adds examples, review-specific requirements, and guidance for distinguishing provider, tool, instruction, and implementation failures. It does not enforce assignment quality or establish that one model performs better than another.

## Review evidence

A review-only child receives the assignment, role instructions, bundled extension tools, and discovered skills. Parent conversation is excluded by default, and project instructions are not loaded automatically. Include requirements, scope, and check evidence in the assignment. The reviewer can read repository instructions as source material. State whether running checks is authorized; the review-only setting does not prevent bundled extension tools from executing commands.

Jouzu records a Git working-tree identity at launch and compares it at completion. This covers HEAD, tracked changes, and untracked files in the selected workspace within bounded snapshot limits. It does not cover sibling repositories merely because the reviewer reads them. For multi-repository work, state each target and baseline in the assignment and require separate coverage evidence.

Changes produce a **changed** review marker. Non-root workspaces, submodules, unavailable Git data, and snapshots exceeding limits produce **unverified** coverage. Ignored files are outside this identity. An unchanged identity establishes only that the captured inputs match.

A completed run means the child returned a final response and exited successfully. It does not mean the assignment passed acceptance checks or the review approved release. Findings and test claims remain evidence for the main agent to verify. Review output requests severity, location, failure conditions, evidence, and incomplete coverage; Jouzu does not parse it into an approval verdict.

## Execution and retained history

Children run through Jouzu's pinned Pi SDK in separate Node processes. They use the selected model and resolved API key/token or headers through a private IPC channel. Authentication requiring extension code or additional credential environment variables is rejected before launch. Long-lived runs do not refresh authentication tokens.

Model-reported usage is accumulated per run, including successful cache-warming requests; missing cost information stays unknown. New launches and resumes copy the global warming mode, while running children retain their launch setting. See [Prompt-cache warming](cache-warming.md) for modes, costs, and limits.

Children load Jouzu's bundled extensions and active profile guidance, plus bundled, user, and workspace skills. Ordinary roles also load repository `AGENTS.md` instructions. Model guidance and TextGuard apply to child sessions. Recall searches the child's own saved conversation; `parent_context` provides the separately configured parent lookup.

Task lists, loops, and flow-control records use child-owned storage. Child startup does not reopen the project's task automation. Resume retains the child's task list.

Launch and list results show `limits.contextWindow` (total context tokens), `compactAboveTokens` (the estimated token count above which automatic compaction can run), and `maxTokens` (the model's response limit). These are separate from the execution log. Use `read` with `nextOffset` to page through that log. It retains up to 32,000 UTF-16 units per assistant message and 16,000 per tool result. For longer entries, use `trace` or inspect the saved `sessionFile` from `list`.

A child retries a transient provider failure at most twice per turn, with jitter around two and four seconds. A 429 or 503 retry hint can extend the delay up to 60 seconds. Longer hints stop retries. Children in the same session using the same provider share a cooldown after a retryable 429. A parent 429 can delay children too. This does not coordinate separate sessions or change the parent's retry settings. Stop the child to cancel a wait. A resumed child has a new run ID; completion notices identify the previous run separately.

A worker joins requested task continuations, background executions, and requested compaction before reporting its final result, within the role's turn and time limits. An unfinished task list alone does not keep a child running.

The parent owns scheduling and additional agent launches. Child roles receive neither the scheduler extension nor the `subagent` launcher. Children should return scheduling and delegation requests to the parent, including when the request would otherwise use a shell command.

On resume, saved child-local schedules are disabled before automation state is restored. The terminal result and Runs details report how many were cancelled; ask the parent to recreate any needed future work. Malformed, oversized, or non-regular schedule state is preserved under a `.invalid-` name and reported as a warning so resume can proceed. Unsafe state directories and filesystem failures still stop launch.

Enabled file tools can access sibling directories and other paths permitted by the operating system. Role tool selection controls built-in tools; bundled extension tools are also available, including background commands and automation. The working directory is not a filesystem sandbox, and commands run with the user's OS permissions.

Workspace locks use the role's built-in tool selection and selected directory; they do not cover arbitrary extension commands or cross-directory writes. Use child roles only for trusted local work.

Run records, events, and Pi child sessions remain under Jouzu's state directory in `subagents/`. They include parent/session links, definition digests, model identity, control receipts, usage, and completion state. Credentials passed to the worker are excluded from these records, though task and tool output can contain sensitive content. There is no automatic retention deletion.

Parent shutdown stops owned children; reopening a parent marks unverifiable active records interrupted, reports them to the main agent, and leaves them for inspection and explicit resume.
