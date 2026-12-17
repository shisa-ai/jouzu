# Analyze a session

Use `/analyze` to review what the model accomplished and where it spent time. The report opens with a model review, followed by measurements for the active branch. The review can point to evidence in the conversation; it does not run tests or inspect the working tree.

| Command | Result |
| --- | --- |
| `/analyze` | Review the session using the selected model. |
| `/analyze What slowed down the parser fix?` | Focus the review on a question. The tables still cover the whole active branch. |
| `/analyze --stats` | Show the tables without a model request. |
| `/analyze --json` | Print the measurements and saved path as JSON without a model request. |

Every run writes a separate Markdown or JSON file under `analyses/` in the Jouzu state folder, next to `sessions/`. The name includes the session identifier, time and a unique suffix. The command prints the path. Run `jz doctor --json` and look for `paths.stateDir` to locate the folder.

**Privacy:** The review sends measurements, your question and excerpts of user and assistant messages to the selected model. It can include text from before a compaction. The excerpts omit tool arguments, tool results and private reasoning blocks, but conversation text can still include sensitive information. Review saved reports before sharing them. Use `--stats` or `--json` to keep analysis local. If the model request fails, the command still saves the measurements.

## Read the tables

- **Time:** Elapsed time spans the first and last message, including pauses. Model and tool times sum recorded durations. Parallel work can overlap, so subtracting the sums from elapsed time does not measure idle time. p50 and p90 are the request durations at the 50th and 90th percentiles. Output tokens per second use only requests with both output counts and positive durations.
- **Tokens:** The summary counts cached input and includes recorded compaction, summary and other usage, as in `/status`. Model rows count assistant responses by provider, model and thinking level. Input in these rows excludes cache reads and writes. Reasoning is part of output. A `~` marks estimated cost; `≥` marks a subtotal. Missing records limit comparisons.
- **Workflow:** Persistent turns follow the recorded session switch. Goal and loop rows show saved run summaries, including pauses. Task updates and subagent actions count requests, not confirmed outcomes. Child runs linked to this branch appear separately; their usage is not added to the parent. Flow rows count automated deliveries by kind.
- **Prompts and turns:** A prompt starts a group that runs until the next user message. Group zero covers work before the first prompt. Each assistant response counts as one turn, including tool requests. The slowest-turn table names tools requested by that response; their runtime is separate. Errors include failed tool results and failed or aborted model responses.

For a follow-up in chat, ask the model to use `session_stats` and check the relevant turns in session history. The tool reads the current branch without saving a file. It limits long tables and sets `truncated` when it omits rows.
