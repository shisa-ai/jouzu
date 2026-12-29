# Fleet recipes

A recipe coordinates child agents for one assignment, checks their work and shows you one result. Your files change only when you apply it. Ordinary prompts still use your usual agent.

Open `/fleet` to see the recipes with the number of model calls each one makes. Select one to read its steps and limits.

## Try one without a model

Choose a recipe, then **Practice run**. Or use the command line:

```sh
jz workflow test compare
jz workflow test converge
```

A practice run uses simulated replies and disposable files. It makes no model calls and does not read your project. In the Compare example only `worker-3` passes all six checks, so it is kept without asking a judge. Converge shows how a repair changes the first attempt.

## Run on a project

You need a Git project and, for recipes that run checks, Linux with working unprivileged user namespaces, `/usr/bin/bwrap` and `prlimit`. Enable [Flow control](flow-control.md) and [subagents](subagents.md). The `coder` agent needs write or edit permission and `reviewer` needs **Review only**. Both need an authenticated OpenAI-compatible chat completions model. Fleet names any problem before it calls a model.

1. Start Jouzu at the root of the project and open `/fleet`.
2. Choose a recipe, then **Use this recipe**.
3. Enter the assignment, including requirements and anything the workers must leave alone.
4. In **Files**, list the files, folders or patterns the models need, such as `src/parser.py tests` or `src/**/*.ts`. Leave it empty to send the whole project. The files sent can total 48,000 bytes.
5. In **Check command**, enter the command that decides whether an attempt works, such as `node --test test/parser.test.mjs`. Leave it empty to use the recipe's check. The built-in check runs your Python `unittest` tests, your `node:test` tests, or both.
6. Choose **Preview**. It shows the models, limits, files and how your current files do on the checks. Nothing is spent until you confirm.

The run opens when it starts and updates as it works. You can leave it. It stays under **Fleet runs**, and Jouzu tells you when it finishes.

Fleet reads current file contents, including uncommitted changes and new files that Git does not ignore. The preview lists what it leaves out: executables, links, submodules, binary files, files over 1 MiB and files that look like credentials. These checks cannot detect every secret. **Do not run Fleet on sensitive inputs.** Checks use the whole project, up to 8,192 files and 32 MiB, even when you send only part of it. Models also see up to 1,200 characters of each check's output, which can quote files you did not send.

You can also start from the prompt. Use an active task's ID to bind the run to that task revision:

```text
/fleet adaptive Fix the streaming parser without changing its public API
/fleet compare --files "src/parser.py tests" --check "python3 -m unittest" Preserve empty records
/fleet review Check the current implementation for dropped records
/fleet converge --task 3 Fix the parser and preserve empty records
```

Each child receives one fresh request with its assignment, role instructions and relevant files and evidence. It cannot read the parent conversation, call tools or write to your checkout. Writers return proposed file changes. Reviewers return judgments or findings. The check runner copies each candidate into a separate Bubblewrap environment with temporary writes, system executables and libraries, no host home and no network. Checks cannot use packages installed outside the project's Git files, such as `node_modules`. If the preview shows them failing for that reason, choose a command that runs without them. A passing check only establishes what that check tested.

## Choose or edit a recipe

| Name | Model calls | What it does |
| --- | --- | --- |
| `adaptive` | 1–5 | Try once. Stop if the checks pass. Otherwise add three attempts and keep one that passes. |
| `compare`, `pair` | 4–5, 2–3 | Make four or two separate attempts and keep the best one that passes. |
| `review` | 3–4 | Review the project for correctness, integration and test coverage. Report findings without edits. |
| `converge` | 4–11 | Write once, review it and repair named failures. Confirm fixes on the changed files, for up to two rounds. Disputed findings and unfinished repairs are left for you to decide. |
| `divide` | 6 | Split the work into separate files, combine the results and check the combined change. |
| `research` | 5 | Investigate a question separately, challenge the claims and write one answer. |
| `self-review`, `solo` | 2, 1 | Make one attempt. Self-review asks the same agent to inspect and revise it before the final checks. |

Checks decide first. Attempts that fail a check are dropped. If one passes, it is kept. If several pass, one judge chooses between them and can decline them all. If the judge gives no usable answer, the earliest passing attempt is kept. A worker that returns nothing usable is asked once more, then set aside while the others continue.

**Edit** changes the number of attempts, check command, time and token limit for future runs. **JSON** holds every setting. Choose **Duplicate** to keep the original, and give the copy an unused lowercase `name` in **JSON**. **+ New recipe** starts with an empty JSON object. This example makes two attempts and uses a project-specific command:

```json
{
  "version": 1,
  "name": "parser-pair",
  "limits": {"concurrency": 2, "starts": 5, "tokens": 60000, "timeoutMs": 300000},
  "suites": {"parser": [["python3", "-B", "test_parser.py"]]},
  "steps": [
    {"op": "parallel", "count": 2, "role": "coder", "diversity": "strategies"},
    {"op": "check", "inputs": "candidates", "suite": "parser"},
    {"op": "select", "inputs": "candidates", "role": "reviewer", "strategy": "single", "allowAbstain": true},
    {"op": "check", "inputs": "winner", "suite": "parser"}
  ]
}
```

In JSON, each check is an argument array, not a shell command. Use separate candidate and winner suites if you want different final checks. Workers cannot change test files or scripts named in a check. Those edits are dropped and listed in the result.

`strategies` gives each worker a different approach. `single` asks one judge to compare every passing attempt. Other selectors are `checks` (most checks passed), `tournament` (pairs, with an optional `finalRole` for the last), `all-pairs` (most wins), `scores` (one score per attempt), `cross-test` (extra generated Python assertions before judging) and `adaptive`. Tied totals favor the earlier attempt. Set `"checksFirst": false` in the `select` step to judge every attempt, including ones that failed. The run then stops if any worker returns nothing usable.

Defaults are four concurrent calls, 24 total calls, 30 minutes, 500,000 tokens, 4,096 output tokens per call, one retry per unusable reply, two minutes per check (`checkTimeoutMs`) and seven days of retention. The session's child concurrency limit also applies. Every stage draws on the same run budget. Missing prices show as unknown. Fleet refuses a `usd` cap without an enforceable rate.

## Review, apply and recover

Open the run under **Fleet runs**. The top of the page says what happened and what to do next. Below it are the answer, findings or changes, each attempt with its checks, the reason for the choice, and the cost. Use Page Up and Page Down to read long output.

- **Apply changes** checks that your files still match the ones the run started from, writes the changes and runs the checks again. It does not commit.
- **Keep without applying** and **Mark done** close the run and leave your files as they are.
- **Discard result** and **Stop run** end the run. Later application is blocked. They do not roll back files already written.
- **Pause** holds new calls. Calls in progress can finish. Paused time does not count toward the time limit.
- **Verify record** checks that the saved files and decisions are intact.

You can act on a finished run after its time limit or after the task that started it ends. Adding `{"op":"approve"}` as the last step requires **Approve** first. If you add `{"op":"apply"}` after it, approval also applies the changes.

If a child has no verifiable receipt, Fleet cannot count it as a success. If application was interrupted, inspect your files, then choose **Apply changes** again. Fleet accepts only the original or intended contents.

Saved definitions are under `fleet/` in the configuration directory. Interactive runs are under `fleet-sessions/` in the state directory. Command-line runs and evaluation `reports/` are under `fleet/` in the state directory. A recipe or run that cannot be read is listed with the reason and its path. These private records can contain source, responses and checks. Finished run directories are pruned after their retention period on a subsequent session attachment or command in that store. Reports are separate. Treat all recorded model output as untrusted.

## Goals and loops

Use `/goal --workflow converge OBJECTIVE` for one assignment on a goal. For a measured loop use `/multiloop --workflow compare SEED`. Review the setup proposal and its ID, then reply `go` to approve it. Confirm the resolved project preview before any child starts. The supervisor uses `fleet_run` once for that assignment and `fleet_status` to inspect it. These launches are preview-only. The goal or loop owns the budget, pause, stop, measurement and completion decision. A preview does not complete the goal or authorize the loop to keep a change. Resuming a campaign does not launch another recipe.

## Evaluate and replay

```sh
jz workflow --help
jz workflow eval --suite coding-small --workflow compare
jz workflow eval --suite coding-small --workflow converge
jz workflow eval --suite coding-small --workflow matrix --split held-out --repeats 2 --seed 4709
jz workflow replay RUN_ID --selector tournament
```

Use a command-line run ID, not a report ID, for `RUN_ID`. Replay checks the retained files and shows the recorded decision. A different selector requires a new judgment. Neither replay mode applies a patch. Add `--json` to any `jz workflow` command for machine-readable output.

`eval` uses built-in recipes and fixed Python tasks, not your checkout or customized roles. `dev` and `held-out` use separate tasks. The matrix reuses the same workers across comparisons, including the first slot for solo and the first two for pair. Its arms judge every attempt and make no retries, except `checks-first`, which selects the way the built-in recipes do. It grades patches with separate assertions after decisions are recorded. Failures count against delivered quality. The report includes paired differences sampled by task. Time and tokens for reused work are attributed to each arm, so adding the arms double-counts shared work. `wallMs` measures the run itself; `elapsedMs` also attributes reused stages and selected-patch grading. Scripted scores test the harness, not model quality.

**Live inference may incur charges.** Add `--live --source SOURCE_ID --model MODEL_ID --tokens N` to `eval` or to `replay` with a selector. Supply an active authenticated catalog, its exact chat model ID and a positive token budget. `--timeout-ms` bounds new requests, `--output` caps a normal response and `--effort` selects `low` or `high`. Extended solo gets seven times the output allowance. The matrix's `stronger-final` arm uses high effort and optionally `--final-model MODEL_ID`; its name does not imply better results. A live replay uses retained candidates, not new workers. Inspect `complete`, `usage`, failed rows and cost coverage before interpreting a report.
