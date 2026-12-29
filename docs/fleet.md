# Fleet recipes

A recipe coordinates child agents for one assignment. Start with **Test** to see an example without contacting a model or reading your checkout. Starting a live recipe sends a snapshot of your project to the models named in its preview. Check the files, roles and budget before you confirm. Ordinary prompts still use your usual agent.

## Try Compare

In Jouzu, run `/workflow test compare`. Or use the command line:

```sh
jz workflow test compare
jz workflow test converge
```

Compare produces four candidate patches. Two judges compare a pair each and a third compares the winners. In the scripted example, the fourth worker passes all six checks. Look for `worker-3`, three decisions and a `verified` diff. Converge shows how a repair changes the candidate. Tests use scripted replies, disposable files and fixture checks in place of project commands. They exercise the recipe, not your model, credentials or project tests.

## Run on a project

1. Start Jouzu at the root of a small Git project. For recipes that run checks, use Linux with working unprivileged user namespaces, `/usr/bin/bwrap`, `prlimit`, Git and the required system tools. The built-in project check uses Python 3 `unittest` discovery and requires at least one test.
2. Check what `git ls-files --cached --others --exclude-standard` lists. Fleet reads current file contents, including uncommitted changes and non-ignored new files. It omits deleted files, Git metadata, ignored untracked files and the project's `.multiloop/` directory. Fleet cannot propose changes to that directory. The input must fit in 48,000 bytes as a JSON object. Use plain, non-executable UTF-8 files. Links, binaries, submodules, unresolved merges and common credential paths are rejected. These checks cannot detect every secret. **Do not run Fleet on sensitive inputs.**
3. Enable [Flow control](flow-control.md) and [subagents](subagents.md). In `/workflow`, check the child definitions named by the recipe. `coder` needs write or edit permission. Set **Review only** on `reviewer`. Use an authenticated OpenAI-compatible chat completions model with supported effort and `max_tokens`. Resolve any missing or ambiguous model in Workflow. Fleet does not change your selections.
4. Choose **Recipes → compare → Run**. Enter the assignment, including requirements and anything the workers must leave alone. Choose **Preview** and check the snapshot identifier, models, checks, limits and write policy. Confirm **Launch** to begin.
5. Open **Grouped runs**. Select the run to see the input revisions, checks, decisions, spend and remaining actions. Read the full Research answer or all Review findings here, including the requirement, evidence and disposition for each finding. Use the arrow keys and Enter to choose an action, Page Up and Page Down to read long output, and Esc to go back. Reopen the group if its status changed while you were reading it.

You can also start a recipe directly. Use an active task's ID to bind the run to that task revision:

```text
/fleet compare Fix the streaming parser without changing its public API
/fleet review Check the current implementation for dropped records
/fleet converge --task 3 Fix the parser and preserve empty records
/fleet divide Update the independent reader and writer modules
/fleet research Compare the two parser designs using the supplied files
```

Each child receives one fresh request with its assignment, role instructions and relevant files and evidence. It cannot read the parent conversation, call tools or write to your checkout. Writers return proposed file changes. Reviewers return judgments or findings. The check runner copies each candidate into a separate Bubblewrap environment with temporary writes, system executables and libraries, no host home and no network. Checks cannot rely on installed project dependencies outside the snapshot. A passing check only establishes what that check tested.

## Choose or edit a recipe

| Name | What it does |
| --- | --- |
| `solo`, `self-review` | Try one implementation. Self-review asks the same role to inspect and revise it before final checks. |
| `pair`, `compare` | Compare two or four complete attempts on the same input. A judge can decline to select a winner. A missing contestant stops the bracket. |
| `adaptive` | Try one worker first. Stop if both checks pass. Otherwise finish the pool, use a sole passing candidate or ask a judge, then check the selection. |
| `review` | Review one snapshot for correctness, integration and test coverage. Report findings and disagreements without edits. |
| `converge` | Check one implementation, review it and repair named failures. Confirm fixes on the changed revision. The built-in limit is two repair rounds. Disputes, inconclusive reviews and exhausted limits need a supervisor decision. |
| `divide` | Plan disjoint file assignments, combine the results, ask one integrator to resolve mismatches and check the combined patch. |
| `research` | Investigate the supplied evidence independently, challenge the claims and synthesize a read-only answer. |

Choose **Duplicate** to keep the original. Give the copy an unused lowercase name. **Edit** changes the saved definition for future runs. **+ New recipe** starts with an empty JSON object. Save a version 1 definition with a supported step sequence. This example uses a two-worker tournament and a project-specific command:

```json
{
  "version": 1,
  "name": "parser-pair",
  "limits": {"concurrency": 2, "starts": 3, "tokens": 60000, "timeoutMs": 300000},
  "suites": {"parser": [["python3", "-B", "test_parser.py"]]},
  "steps": [
    {"op": "parallel", "count": 2, "role": "coder", "diversity": "strategies"},
    {"op": "check", "inputs": "candidates", "suite": "parser"},
    {"op": "select", "inputs": "candidates", "role": "reviewer", "strategy": "tournament", "allowAbstain": true},
    {"op": "check", "inputs": "winner", "suite": "parser"}
  ]
}
```

Each check is an argument array, not a shell command. Use separate candidate and winner suites if you want different final checks. Keep project checks independent of the files under test. The default worker prompt is the same across slots. `strategies` varies the approach. A tournament accepts 2, 4 or 8 workers and can name a separate `finalRole`. Other selectors are `checks` (most checks passed), `single` (one judge), `all-pairs` (most wins), `scores` (one score per solution), `cross-test` (additional generated Python assertions before judging) and `adaptive`. Tied totals favor the earlier slot.

Defaults are four concurrent starts, 24 total starts, 30 minutes, 500,000 tokens, 4,096 output tokens per start, zero retries and seven days of retention. The session's child concurrency limit also applies. Every stage draws on the same run budget. Missing prices show as unknown. Fleet refuses a `usd` cap without an enforceable rate. A child can finish without returning usable JSON or a valid decision. Check the run evidence before starting a different assignment.

## Review, apply and recover

**Selected** identifies the choice. Only a candidate that passes fresh final checks gets a preview. **Apply** checks the destination against the original snapshot, writes the selected changes and runs the checks again. It does not commit files. **Accept** records your decision and ends the run, even if you only wanted a verified preview. It does not apply a patch. Adding `{"op":"approve"}` as the last step requires explicit approval first. If you append `{"op":"apply"}` after it, approval also starts application.

Pause holds new starts. In-flight work can finish. Resume uses the saved inputs, owner and child IDs. If a child has no verifiable receipt, Fleet cannot count it as a success. Cancel stops owned work and prevents later application. It does not roll back files already written. If application was interrupted, inspect the destination before retrying **Apply**. Fleet accepts only the original or intended contents during recovery. A changed destination, missing evidence, expired deadline or stale owner can require a new assignment.

Saved definitions are under `fleet/` in the configuration directory. Interactive runs are under `fleet-sessions/` in the state directory. Command-line runs and evaluation `reports/` are under `fleet/` in the state directory. These private records can contain source, responses and checks. Finished run directories are pruned after their retention period on a subsequent session attachment or command in that store. Reports are separate. Treat all recorded model output as untrusted.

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

Use a command-line run ID, not a report ID, for `RUN_ID`. Replay checks the retained files and shows the recorded decision. A different selector requires a new judgment. Neither replay mode applies a patch.

`eval` uses built-in recipes and fixed Python tasks, not your checkout or customized roles. `dev` and `held-out` use separate tasks. The matrix reuses the same workers across comparisons, including the first slot for solo and the first two for pair. It grades patches with separate assertions after decisions are recorded. Failures count against delivered quality. The report includes paired differences sampled by task. Time and tokens for reused work are attributed to each arm, so adding the arms double-counts shared work. `wallMs` measures the run itself; `elapsedMs` also attributes reused stages and selected-patch grading. Scripted scores test the harness, not model quality.

**Live inference may incur charges.** Add `--live --source SOURCE_ID --model MODEL_ID --tokens N` to `eval` or to `replay` with a selector. Supply an active authenticated catalog, its exact chat model ID and a positive token budget. `--timeout-ms` bounds new requests, `--output` caps a normal response and `--effort` selects `low` or `high`. Extended solo gets seven times the output allowance. The matrix's `stronger-final` arm uses high effort and optionally `--final-model MODEL_ID`; its name does not imply better results. A live replay uses retained candidates, not new workers. Inspect `complete`, `usage`, failed rows and cost coverage before interpreting a report.
