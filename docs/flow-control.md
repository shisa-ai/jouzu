# Flow control

Flow control coordinates background jobs, goals, loops, and tasks in one session. It is on by default.

- Background results arrive in batches after the current reply and any queued messages.
- Tasks can wait for your input or for another job before continuing.
- Ask Jouzu to show, reorder, pause, or continue tasks.

Jouzu keeps **receipts**, records used to track delivery of inputs and results.
It also reserves one reply at a time so automatic work does not start overlapping
turns. A stuck reservation can prevent the next reply from starting.

## Commands

| Command | Effect |
| --- | --- |
| `/flow` | Show held inputs and work; offer recovery actions in an interactive terminal |
| `/flow pause` | Pause automatic replies. Background jobs keep running. |
| `/flow resume` | Allow automatic replies again |
| `/flow off` | Turn flow control off for this session. Messages run as ordinary turns; jobs, tasks, and loops send their own notifications. |
| `/flow on` | Turn flow control back on |
| `/flow reset` | Explain the destructive reset without changing anything. |
| `/flow reset confirm` | Destructive reset, available only while idle. Discards all queued messages, receipts, and waits, and releases holds on model requests. Running jobs keep running. Use it only if `/flow clear` does not fix the problem. |
| `/flow clear` | Release saved request holds and a stuck reservation without resending. Preserve receipts, waits, and running jobs. Run while Jouzu is idle. |
| `/flow retry <request>` | Allow one withheld request to go through the pre-send checks again; use its request ID from `/flow` |
| `/flow cancel <token>` | Cancel an entire wait, even if it covers multiple dependencies. Underlying jobs keep running and its work stays open. Use the wait token from `/flow`. |
| `/flow resolve <attempt> retry` or `discard` | Settle a model request with an unknown outcome, using the attempt ID shown by `/flow` |
| `/flow runtime` | Show startup package paths and hashes |

- Interrupting a reply also pauses automatic work until your next message or `/flow resume`.
- A reply that still ends with a provider error or is truncated after retries and context recovery pauses automatic work. The pause explains the failure; your next message or `/flow resume` releases it.
- A local storage failure, such as a full disk, pauses automatic work and reports the error. Fix the storage error, then run `/flow clear`. If the live conversation differs from saved history, clear can fail. Review `/flow details` before deciding whether to reset. Check what ran before resending anything. The interrupted turn can be lost, but saved history stays readable: a failed write is rolled back instead of leaving a partial record. If the disk filled during a reply, Jouzu cannot tell whether that request finished, so it holds new messages until `/flow clear` and never resends the request itself.
- A turn that ends because the assistant [kept repeating the same tool call](tools.md#repeated-calls) pauses automatic work until your next message or `/flow resume`.
- Local commands stay available while flow control holds model input: during recovery, and while a model request is still in flight. Running one, such as `/flow` or `/about`, does not resume automatic replies by itself; use `/flow resume`, `/flow clear`, `/flow reset confirm`, or send a message. If the session is replaced or its branch changes while a command is still waiting on recovery state, the command does not start.
- At the session-input boundary, a command runs locally only when the message starts with its name followed by a space or the end of the message; everything after the first space is the command's argument. Other text, such as `/flow` followed by a tab, `/flows`, an unknown name, or a prompt sent with template expansion off, is a message: flow control holds or delivers it like any other input. The interactive editor trims surrounding whitespace and accepts a full-width slash before dispatch, so leading spaces do not quote an interactive command. RPC input is not trimmed; external adapter input is always literal.
- `/flow clear` repairs a reservation without discarding flow evidence. If that does not fix the problem, `/flow reset confirm` is the destructive fallback: it discards all queued messages and flow delivery state, cancels waits, and leaves underlying jobs running.
- `/flow resolve <attempt> retry` may repeat a request the model already answered. It resolves an unknown attempt outcome; `/flow retry <request>` instead authorizes a withheld request.
- Set `JOUZU_FLOW_CONTROL=0` before starting Jouzu to disable flow control for that process.

## Recovery actions in the terminal

Run `/flow` to read the report and choose an action with the selection keys shown
by the dialog. Depending on the session state, it offers retry authorization,
release of saved holds, resumption of automatic work, and technical details.
Canceling leaves state unchanged. Non-interactive mode shows only the report.

Authorizing a retry does not send input; send a message to continue, and the
pre-send checks still apply. Releasing saved holds requires confirmation and
does not resend input or fix the underlying cause. A branch or request-state
change before release invalidates that confirmation. History, waits, and running
jobs are preserved. Requests with an unknown send outcome still need their
per-attempt decision in `/flow details`.

## Waiting for jobs

When the assistant uses `agent_wait` and the call returns `waiting`, Jouzu waits
for completion, failure, or the deadline before scheduling a response. If a reply
is in progress, it finishes first. Queued user messages also run first and can
include the wait outcome in the model's context. Once the outcome has been
delivered, it does not trigger another response.

An explicit pause or an unresolved execution outcome still blocks automatic replies. The wait outcome stays pending; use `/flow` to inspect the blocker.

Inputs that can no longer be delivered remain visible as undelivered input.
They are not queued and do not block automatic replies. Submit one again only
if it is still needed.

If sending an input was interrupted and its outcome is unknown, inspect the
session and job state before using `/flow clear`. Clearing releases that hold
without sending the interrupted input again.

## Print and JSON runs

Single-shot runs (`jouzu -p` and `jouzu --mode json`) wait for accepted
`agent_wait` dependencies and their continuation replies before closing. This
includes a reply triggered by a wait deadline. An open task or background job
without an accepted wait does not keep the run open.

If automatic replies are paused, the run reports the pause and exits with a
failure status instead of reporting completion. Terminating the process cancels
settlement and closes the runtime.

## RPC and ACP clients

Flow control publishes its state as JSON under the status key `jouzu-flow`.
RPC clients receive it as a `setStatus` request. ACP hosts that opt in receive
it as a `_jouzu/status` notification; see [ACP status](acp.md#jouzu-status).
The state is sent at session start, after every `/flow` command, and when a
turn ends, only when it changed. The latest state replaces earlier ones. It is
read-only: holds are released only by the `/flow` commands.

| Field | Content |
| --- | --- |
| `version` | `1` |
| `enabled` | Whether flow control is on |
| `paused` | While automated work is paused: `code` and localized `text` |
| `recovery` | While a recovery decision holds model requests: `code` and `text` |
| `held` | Input held with a reason: submission `id`, `code`, and `text` |
| `withheld` | Model requests waiting for `/flow retry` or `/flow clear`: request `id`, `code`, and `text` |
| `uncertain` | Ids of attempts whose outcome is unknown after an interruption; settle each with `/flow resolve <attempt> retry` or `discard` |
| `unresolved` | Ids of model requests with no recorded outcome, for example after the process was killed; `/flow clear` releases them without sending them again |

Codes are stable identifiers; `text` follows the session language. A reason
without a code below reports `other`, as can a hold recorded while the session
used another language.

| Field | Code | Meaning |
| --- | --- | --- |
| `paused` | `interrupted` | A turn was interrupted |
| `paused` | `reopened` | The session was reopened |
| `paused` | `command` | Held from `/flow` |
| `paused` | `provider` | A provider request failed after automatic recovery stopped |
| `paused` | `storage` | Local flow storage failed, for example because the disk is full |
| `paused` | `admission` | A flow-control check refused an input |
| `paused` | `repeat` | The assistant kept repeating the same tool call |
| `recovery` | `host-recovery` | Host recovery is still in progress |
| `recovery` | `request-decision` | A withheld request needs `/flow retry` or `/flow clear` |
| `recovery` | `interrupted-outcome` | An interrupted turn or model request has an unknown outcome; see `uncertain` and `unresolved` |
| `recovery` | `wait-reconciliation` | Wait sources are still being reconciled |
| `recovery` | `saved-decision` | Saved work needs a recovery decision |
| `held` | `input-missing` | The input is missing or was cancelled |
| `held` | `input-recovery` | The input waits for recovery reconciliation |
| `held` | `host-retry` | The input waits for a host retry or compaction |
| `held` | `queue-revision` | The input has no exact queue revision |
| `held` | `input-paused` | Automated input is paused until the next user turn starts |
| `held` | `input-interrupted` | Automated input waits for an interrupted turn to be resolved |
| `held` | `context-receipt` | Deferred context needs a persistence receipt before release |
| `held` | `context-idle` | Context that does not start a turn waits for the session to be idle |
| `held` | `input-independence` | Unclassified input cannot proceed while a wait is live |
| `held` | `queued-work` | The input waits for queued user work |
| `held` | `host-idle` | Automated input waits for the host to be idle |
| `held` | `earlier-input` | The input waits for an earlier instruction in its lane |
| `held` | `host-policy-failed` | The host admission policy failed; review the input before retrying |
| `held` | `external-authorization` | External input authorization is unavailable |
| `held` | `host-admission` | The host admission policy holds the input |
| `held` | `semantic-admission` | Automated input waits while admission is re-evaluated |
| `held` | `unavailable` | The input was not dispatched and cannot be delivered; submit it again |
| `withheld` | `required-input` | A retained input could not be included in the request |
| `withheld` | `required-context` | Required host context could not be included in the request |

A request that is still running is neither a recovery hold nor `unresolved`. A
recovery hold is announced once per hold, and not at all if it was released
before the announcement.

## Stopping a turn

Stop is `abort` in RPC, Esc in the terminal, and `session/cancel` in ACP.
Switching sessions, moving to another point in the session tree, and quitting
stop the running turn the same way. A Stop is final:

- A prompt that has not started and is not queued is cancelled. RPC answers it
  with the prompt disposition `aborted`, and ACP reports the stop reason
  `cancelled`. In RPC, this includes a prompt still waiting for admission.
  Queued messages are not cancelled: in RPC they stay queued, and in the
  terminal Esc returns them to the editor. An RPC prompt sent after an `abort`
  waits for the stopped turn to end, then starts its own.
- A running turn ends with stop reason `aborted`. Your message stays in the
  conversation and is sent with the next one; nothing is sent again on its own.
- A model request the Stop reaches is recorded before the turn ends: as aborted
  if the provider may have received it, and as never sent otherwise. A request
  that was never sent holds no later message and needs no recovery decision.
- Automated work stays paused until your next message starts a turn. Work that
  flow control was still holding is kept. Automated input that the Stop reached
  before the provider received it, such as a task continuation or a job result,
  is sent once when automatic work resumes. The stopped copy stays in the
  conversation history but is left out of later requests, so the model sees the
  input once.

`/compact` and an extension that aborts a turn stop the running turn without
cancelling prompts already sent. A request they stop before the provider
receives it holds later messages. If it was stopped while its request body was
being prepared, it stays withheld until `/flow retry` or `/flow clear`. If it
was stopped earlier, it has no recorded outcome and holds messages until
`/flow clear`.

## Request history capacity

Request history records delivery and recovery separately from the model's token
context. Jouzu archives settled requests when no live input, result, wait, or retry
depends on them, using both a record count and a byte budget.

If request history fills up, Jouzu holds new requests. `/flow` remains available
for inspection, and `/flow clear` can release a stuck request while preserving
receipts, waits, and running jobs. Continue with a new message after clearing it.

## Branches and resuming

| Action | Result |
| --- | --- |
| Return to where you left a recent branch | Its unfinished work resumes, including tasks waiting for background jobs |
| Rewind to an earlier point | Starts a new branch; unfinished work does not resume. File changes are not undone. |
| Reopen a session | Continues from its last saved position, which may differ from the branch you last viewed |
| Reopen a session after moving the Jouzu home folder | Continues with its flow state; storage is identified by its place inside the home, not by the absolute path |
| Start a session and quit without sending a message | Nothing is saved. Flow control keeps a new session's state in memory and writes it, with the session file, the first time it records something, such as your first message |

Flow state is saved in Jouzu's state directory. [Session traces](subagents.md#session-traces) lists its folders.

Extension commands can await `ctx.navigateTree()` with flow control on or off. Navigation requires an idle session with no queued input or other active host operations. A busy refusal leaves the current branch usable. Wait for navigation to finish before starting another host operation, including while the old branch attachment closes and the new one opens.

A command continues to own host work on the selected branch until its callback ends; independent navigation remains busy during that continuation. Retained input captured before navigation stays bound to its original branch. A callback that outlives the command cannot use the command's old attachment after navigation.

## Missing tool results

- If a branch lacks a tool result, Jouzu tells the model the outcome is unknown. It does not rerun the tool, copy a result from another branch, or edit the saved conversation.
- If Jouzu cannot match tool calls to their results, it stops the request.
