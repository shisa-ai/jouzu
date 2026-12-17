# Review a session

Use `/analyze` to find out how a session went: what you asked for, what was delivered, where the time went, what failed and what to change. The selected model reads the session's history and writes a report with evidence. Measurement tables follow the report in the saved file.

| Command | Result |
| --- | --- |
| `/analyze` | Review the whole session. |
| `/analyze only the parser work, not my later questions` | Review part of the session, or focus on a question. The tables cover the same turns as the report. |
| `/analyze --stop` | Cancel a running review. |
| `/analyze --stats` | Show the tables without a model request. |
| `/analyze --json` | Print the measurements and saved path as JSON without a model request. |

The review runs in its own session with the current model and thinking level, so it starts with a fresh context. In a terminal you can keep working while it runs. A panel above the prompt shows its progress. The finished report appears in your session as formatted text, but the main model does not see it. The review's own tokens count toward the session total and not toward the work it measures.

A review takes one to several minutes and can use several hundred thousand input tokens, mostly from the provider's cache. If the model request fails, Jouzu retries temporary errors and otherwise shows the measurements alone.

## Choose what to review

Describe the part you want in your own words. The model finds the matching turns, leaves out the rest and states what it left out. These requests work well:

- `start to finish, not my questions afterwards`
- `everything except the detour about fonts`
- `compare the first attempt with the second`
- `why did the parser fix take so long?`

Turn numbers also work, such as `turns 40-95`. Reports cite turns as T40 and your requests as P2.

The review covers the active branch, including messages from before a compaction. In a long session, the model reads an overview of the whole session, then searches and opens the parts that matter. It should name any part it did not examine.

## What the review can see

The review sends these to the selected model:

- your request, messages from you and the assistant, commands, edits and excerpts of their output
- time, token and error measurements, and the titles of Git commits made in the workspace during the session
- files in the workspace that the model opens to check a claim

It cannot run commands, change files, or open hidden files and files outside the workspace. File access is off when the workspace is your home folder. Private reasoning is left out, and the session's [TextGuard](textguard.md) checks apply. Conversation text and command output can still contain sensitive information, so read a report before you share it. Use `--stats` or `--json` to keep the analysis on your computer.

Every run writes a separate file under `analyses/` in the Jouzu state folder, next to `sessions/`, and prints its path.

## Read the tables

- **Elapsed time** is divided by what ended each interval: a model response, a tool, your next message, a background result, or a retry after a model error. When turns are excluded, the time between the remaining parts is not counted.
- **Model and tool time** add up individual durations. Calls can run in parallel, so these totals can be larger than elapsed time.
- **Tokens** in the summary include cached input, compaction and other recorded usage, as in `/status`. Model rows count assistant responses only. Reasoning is part of output. A `~` marks estimated cost, and `≥` marks a minimum when some records are incomplete.
- **Requests** start with your message or a goal you set, and run until the next one.
- **Child runs** appear in their own table. Their usage is not added to the session's.

## Ask in chat

You can also ask the main model about the session, for example "which commands failed most?" It uses the same history through the `session_stats` tool, and the answer becomes part of the conversation. The `jouzu-session-review` skill contains the guidance for both.
