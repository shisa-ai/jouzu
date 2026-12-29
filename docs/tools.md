# Built-in tools

The `core` and `ja` profiles load the same tools.

| Tool | Purpose |
| --- | --- |
| `schedule_prompt` | One-time and recurring prompts |
| `bg_task` | Run and monitor shell processes without blocking |
| `web_fetch`, `batch_web_fetch` | Fetch readable HTTP content. See [Web tools](web.md). |
| `tff-fetch_url`, `tff-search_web` | Browser-rendered fetch and search. See [Web tools](web.md). |
| `TaskCreate` and related task tools | Track finite work |
| `get_goal`, `update_goal` | Work toward a goal you set with `/goal` |
| `multiloop_*` | Record approved measured-improvement loops |
| `subagent` | Run child agents. See [Agents and runs](subagents.md). |
| `vcc_recall` | Search earlier session history, including compacted entries |
| `compact_context` | Request compaction after the current run settles |

Also included:

- Code previews for supported tool calls and results. Syntax colors follow Pi's light or dark theme when a session starts. To choose a fixed Shiki theme, set `CODE_PREVIEW_THEME` (for example `CODE_PREVIEW_THEME=github-light`) or pick one in `/code-preview-settings`.
- Skill suggestions when you type `$` at the start of a word.

## Long Bash commands

In the main CLI session, a model's Bash command that runs for 120 seconds returns its output so far and a job ID. The same process keeps running. The assistant can use `bash_job` to list running IDs, read output (`log`), or stop a job (`stop`). It gets one reminder after 600 seconds without output and a separate completion message. The quiet period starts at launch and resets on output. Closing or reloading the session stops these jobs.

Set these environment variables before starting Jouzu. Values are seconds. Set any one to `0` to disable that limit or reminder.

| Variable | Default | Effect |
| --- | ---: | --- |
| `JOUZU_BASH_FOREGROUND_SECONDS` | `120` | Return control while the command continues |
| `JOUZU_BASH_QUIET_SECONDS` | `600` | Remind the assistant once about a quiet job |
| `JOUZU_BASH_MAX_SECONDS` | `0` | Stop the command after this much total runtime, including background time |

A shorter per-call `timeout` still stops the command. If you use `--tools`, include `bash_job` alongside `bash` for automatic handoff. These settings apply to built-in model Bash calls, including with `--no-extensions`. Commands launched by `bg_task` or diverted directly to it as monitoring loops use that extension's own settings.

## MCP servers

Jouzu connects to Model Context Protocol (MCP) servers to use their tools and resources. Put user-level servers in `mcp.json` inside your [agent/config directory](../README.md#state-and-isolation), or project servers in `.pi/mcp.json`.

Project configuration is read only after you trust the project. Keep credentials and personal servers in the user-level file.

For example, configure a streamable HTTP server:

```json
{
  "mcpServers": {
    "docs": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" },
      "description": "Search the team's documentation"
    }
  }
}
```

Replace the URL with your server and set `DOCS_TOKEN` in the environment.

Local servers use `command`, `args`, and optional `env` instead of `url` and `headers`. They run with your user permissions, so review their configuration before connecting.

Use `/mcp` to inspect connections, sign in, reconnect, or enable and disable servers. Run `/reload` after editing the configuration outside the session.

MCP tool results and resources pass through [TextGuard](textguard.md) by default. The default (`/textguard on`) mode annotates flagged visible content and omits structured metadata; strict mode withholds flagged results until approval.

By default, server tools are **deferred**: the assistant uses `tool_search` to find them, then calls the matched tools directly. `--no-extensions --extension builtin:mcp` includes discovery. If you restrict tools with `--tools`, include `tool_search` for deferred servers.

Set `exposure` to `direct` to declare a server's tools immediately, or `hidden` to make them unreachable. `toolExposure` overrides this per tool. Jouzu also maps saved `codemode` exposure to `deferred` without rewriting your configuration.

## Desktop control (experimental)

The assistant can operate one app on your desktop: read its windows, take screenshots, click and type. Start `JOUZU_CUA=1 jouzu` in a trusted project in an interactive terminal, or launch an RPC host with `JOUZU_CUA=1` and `JOUZU_CUA_RPC_USER_INPUT=1` as described under [RPC hosts](#rpc-hosts). Name the app and the task. To try it, open a blank document in a text editor and ask:

- macOS: “Use desktop control to type `sample` in the blank TextEdit window (`com.apple.TextEdit`), read it back and leave it unsaved.”
- Windows: “Use desktop control to type `sample` in the blank Notepad window, read it back and leave it unsaved.”
- Linux: the same request with your text editor.

Use a model that accepts images if you want it to inspect screenshots.

| Platform | Requirements | Limits |
| --- | --- | --- |
| macOS 13 or later | Accessibility and Screen Recording access for **Cua Driver** | |
| Windows | A signed-in desktop session | Programs running as administrator refuse input unless Jouzu is too. |
| Linux on X11 | glibc 2.30 or later, libxkbcommon and the X11 client libraries; an app that supports AT-SPI accessibility | Flatpak apps aren't supported. |
| Linux on Wayland | Same as X11 | Same as X11. Outside named controls, input works only with the window in front. Finding windows and taking screenshots depends on the compositor. |

On Linux and Windows, Jouzu identifies an app by its program file. Apps that share a runtime, such as Python scripts, share that file, so approving one approves them all. Approving a terminal lets the assistant type commands into it.

### Approval

The `computer_use` tool asks before the first download or desktop access. Check the app before approving. Jouzu downloads [Cua Driver 0.76.3](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.76.3) from GitHub, checks the archive and installed files against digests built into Jouzu, and keeps the driver under `cua-driver-runtime` in the state directory. On macOS it also checks the app's signature. Later sessions can use the verified copy offline but need fresh approval. `jouzu doctor` checks the local files without launching the driver.

Approval allows launching the selected app, listing, reading and capturing its windows, and mouse and keyboard input. Close sensitive windows first. Text and images can reach your model provider and stay in session history. [TextGuard](textguard.md) cannot inspect pixels.

Run `/cua-stop` to end desktop control for the session, or `/cua-pause` and `/cua-resume` to suspend it. Use `/mcp` to check or reconnect `jouzu_cua`; in the terminal, it can also disable the server. The server details show the driver version and approved app. Jouzu registers it for this session without editing `mcp.json`. Start a new session to choose another app. Disconnecting does not erase history or revoke macOS permissions. If a response is missing, check the window before asking Jouzu to retry an action.

### macOS permissions

After the first download, Jouzu offers to open **Accessibility** and **Screen Recording** in System Settings. Choose each in turn. Jouzu selects `CuaDriver.app` in Finder so you can drag it into the list if needed. Enable the switches for **Cua Driver**, not your terminal, then return to Jouzu and choose **Continue to desktop control**. Cancel leaves the download in place without starting desktop control.

Run `/cua-permissions` to reopen either setting later. Reconnect `jouzu_cua` in `/mcp` after changing permissions.

### RPC hosts

An RPC host offers desktop control when it launches Jouzu with `JOUZU_CUA=1` and `JOUZU_CUA_RPC_USER_INPUT=1` in `--mode rpc`. Set the second variable only if the host sends prompts, steers and follow-ups exclusively from a person. Jouzu cannot distinguish a script from a person on the same RPC connection. Run automation in a separate process without this opt-in. Jouzu removes the variable from its own environment at startup, so commands, MCP servers and nested Jouzu processes do not inherit it. Jouzu rejects flow messages, extension input and mixed input sources for desktop control. Approval prompts use the RPC `extension_ui_request` `select` method. RPC has no message that withdraws a prompt: close an open approval dialog when `state` leaves `pending`, for example after `/cua-pause` or `/cua-stop`. Jouzu ignores a later answer.

The runtime publishes desktop-control state as JSON under the `jouzu-cua` status key through `setStatus`. The payload carries `version` (`1`), `state` (`available`, `pending`, `active`, `paused`, or `stopped`), `pendingApp` while an app awaits approval, `grant` while active or paused (`app`, `driverVersion`, `grantedAt`, `expiresAt` 8 hours after the grant, `idleExpiresAt` 30 minutes after the last desktop-control tool call), `permissions` after a `check_permissions` result (`accessibility`, `screenRecording`, optional `inputMonitoring`, `checkedAt`), and `activity` for the latest desktop-control tool call (`tool`, optional `effect` of `confirmed`, `partial`, `unverifiable`, `suspected_noop`, or `refused`, and `at`).

When either deadline passes, Jouzu disconnects the driver and requires fresh approval. Pausing or reconnecting does not extend the deadlines.

Send `/cua-pause` to unregister `jouzu_cua` without discarding the session grant; `/cua-resume` registers it again. `/cua-stop` revokes the grant and disconnects `jouzu_cua` for the rest of the session in the current Jouzu process. Resuming the session in a new process, including through ACP `session/load`, makes desktop control available again, with fresh approval required. `/cua-permissions` runs the macOS permission setup. RPC clients send these as prompts; each is handled as an extension command without a model turn. ACP hosts that opt in receive the same state as `_jouzu/status` notifications.

## Goals and loops

| Command | Effect |
| --- | --- |
| `/goal` | List running and paused goals with command hints |
| `/goal pause [lane/run-tag]` | Pause a goal |
| `/goal stop [lane/run-tag]` | Stop a goal |
| `/goal resume [lane/run-tag]` | Resume a goal |
| `/multiloop` | Show all loops |
| `/goal --workflow NAME OBJECTIVE` | Start a goal with one [Fleet assignment](fleet.md#goals-and-loops) |
| `/multiloop --workflow NAME SEED` | Include an assignment in the loop setup proposal |

- Without a target, pause and stop act on the attached goal, or the only matching one.
- Resume picks the only saved goal directly. With more than one goal, the agent uses the conversation and saved goals to find the one you mean.
- Resume prompts the agent immediately when idle, or queues the request while it works.
- The Session Line shows running, paused, stopped, and completed counts for goals and loops in the session.

## Persistent mode

Use `/persistent on --time 2h --tokens 500k` to ask the agent to check for
worthwhile improvements before finishing each assignment. Both limits are
optional. `/persistent` or `/persistent status` shows the deadline and remaining
tokens. `/persistent off` turns off the session setting. Running `on` again
starts a fresh budget. The Session Line shows `/persistent` while the policy
is active. The setting follows the session branch across restarts.
It does not change the model, thinking level, or permissions.

For an objective that should continue across replies, use a persistent goal:

```text
/goal --persistent --time 2h --tokens 500k Fix the import bug and verify the result
```

Put the optional limits before the objective. Use `s`, `m`, or `h` for time
and `k` or `M` for thousands or millions of tokens. The maximum interval is
2,147,483,647 milliseconds. Time includes waiting.
The goal has its own budget and uses the goal completion check. Its time limit
pauses the goal. `/goal resume` grants another interval. Use `/goal tokens`
to inspect its token cap. If you've spent the budget, raise the cap with
`/goal tokens 100k` or remove it with `/goal tokens off` before resuming.
After a restart, `/goal tokens` selects the only paused goal if none is attached.
For a specific saved goal, use `/goal tokens 750k <lane/run-tag>` or
`/goal tokens off <lane/run-tag>`. Use `/goal` to list the IDs.
`/persistent off` does not stop a goal.

Token limits use reported input and output, excluding separate cache counts.
They can overshoot during a request. Session limits end the session policy,
not the session. Background jobs continue independently. Custom system prompts
keep their own instructions.

## Compaction

[pi-vcc](https://github.com/sting8k/pi-vcc), based on [VCC](https://github.com/lllyasviel/VCC), compacts the conversation without a model call when it nears or exceeds the context window.

- Compaction shortens the active transcript. Running work continues.
- Summaries list the recall index of each user request and later correction, and tell the assistant to read them once, in order, before continuing. The list survives repeated compaction even when goal bullets or transcript excerpts omit details. It holds up to 40 requests: the first five and the latest 35. Requests without a recall index are not assigned one, and objectives set with `/goal` or `/multiloop` arrive in their own messages. A recall reference cannot guarantee that the assistant follows the instruction.
- `vcc_recall` retrieves details from the current session, including entries removed from the active transcript. Each call runs one operation: `mode: "touched"`, `expand`, `range`, or `query`, in that order when several are filled in. The result names what it did not use. It cannot start compaction.
- Some providers make the assistant fill in every tool argument. `vcc_recall` reads a `[0, 0]` or negative range beside another operation as no range. When the entries a call names do not exist and it has another operation, it runs that one and says so. A call with every argument at its default shows recent entries.
- `compact_context` lets the assistant request compaction explicitly. Compaction waits until the current run settles and queued messages have been handled. After successful compaction, the agent continues; a failure reports the problem without automatically continuing.

## Repeated calls

Jouzu ends a turn when the assistant keeps making the same tool calls and learns nothing from them. It counts rounds: one set of calls repeated, or a cycle of two or three sets. A round counts only when its tools, arguments, and results all match the round before it; for `vcc_recall`, matching arguments are enough. Any other call, a new result, a reply, a new message from you, or compaction starts the count again. Calls with different arguments are not repeats, even when they fail the same way.

| Identical rounds in a row | `read`, `grep`, `find`, `ls`, `edit`, `write`, `vcc_recall` | `bash`, `powershell` |
| --- | --- | --- |
| 3 and 4 | The result says that repeating it returns nothing new | No change |
| 5 to 7 | Blocked; the assistant is told to do something else | A suggestion to wait without polling, on every fifth round |
| 8 | Blocked, and the turn ends | Same as above |

- Ending the turn pauses automated work, such as a goal, until your next message or `/flow resume`. See [Flow control](flow-control.md#commands).
- With flow control off, the turn still ends, but a goal can start another one.
- A subagent that is stopped this way reports that it ended without a complete answer.
- For every tool, 50 identical rounds in a row end the turn. A round whose tools take two seconds or longer is waiting for something, so it starts that count again.
- Other tools have no other limit.

## Bundled and added packages

- Bundled tools and their dependencies ship inside the `jouzu` package. A normal launch installs nothing from npm or Git.
- Exception: the browser client installs on first use. See [Web tools](web.md#browser-runtime).
- Packages you add yourself are separate, user-managed state. Jouzu release testing does not cover them, and they run with your user permissions.
