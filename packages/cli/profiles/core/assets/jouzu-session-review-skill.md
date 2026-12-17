---
name: jouzu-session-review
description: Review how a Jouzu session went from its recorded trace. Explain what was asked and delivered, where time and tokens went, what failed or stalled, how much the user had to steer, and what to change. Use for session retrospectives, run statistics, stall or efficiency questions, and comparisons between parts of a session.
license: Apache-2.0
---

# Review a session

Show someone who was not watching what they got, what it cost, what went wrong and why, and what to do differently. They scan before they read: put numbers and comparisons in tables, and use sentences only for causes and judgment.

Every report starts with a header of measured facts: harness, model, effort, mode, dates and scope as a list, then tables for time, turns, tokens, cost when prices are known, and tool calls. `session_stats` returns it as "Report header".

- **In `/analyze`**, the review runs in a separate session and ends with `session_report`, which inserts the header after your opening summary. Do not write it yourself.
- **In an ordinary conversation**, read `jouzu-clear-writing`, `jouzu-anti-slop` and `jouzu-analysis` before writing a full review; `/analyze` includes them. Where they differ, this skill decides the format and length. Use `session_stats` to answer the question in chat. For a full review, copy the header unchanged to the same place. Mention `/analyze` if the user wants a saved report.

## 1. Read the overview

The `session_stats` overview (`view: "brief"`) lists every user request, how each one ended, where elapsed time went, the longest intervals, failures, checks, commits, milestones and edited files. P2 is the second user request. T40 is the 40th model turn. Read all of it before deciding what matters.

## 2. Choose which turns to review

Decide the boundaries before interpreting totals. The user's words set the scope; the Requests section shows where it starts and ends.

| The user wants | Select |
| --- | --- |
| The whole session | Nothing; omit both fields |
| "Start to finish, not my questions afterwards" | `turns: "1-84"`, ending at the turn that delivered the final result, even if the user had to restart the work first |
| One task in a long session | `turns: "40-95"`, the turns of the requests for that task |
| Everything except a detour | `exclude: "52-70"` |
| Separate pieces of one task | `turns: "1-40,88-120"` |
| A comparison between two parts | One call for each part, then compare |

- **Finish is the first time the agent hands over the result as finished.** Include the turns before it, even if the user had to interrupt or restart the work. Stop there, even if something was missing. Go further only if the user then said the result was wrong or had it redone. A later question, such as "are we done?", and the work it led to come after the finish.
- **Report gaps filled later as gaps.** If requested tests were written after the finish, their status is Missing, with "added afterwards" and the turn as evidence.
- **Suggest a boundary when the user gives none.** Follow-up questions about finished work, status checks and unrelated requests usually distort a review of the main task. Exclude them when they are clearly separate. Keep them when the user was correcting the work.
- **Recalculate after narrowing.** Call `session_stats` with the same `turns` and `exclude`, and use only those totals. Pass the same values to `session_report`.
- **Say what you left out.** `scopeNote` and the review state the excluded turns and the reason. Never exclude a failure, retry or stall because it makes the run look bad.
- **Do not remove waiting time by excluding turns.** Elapsed time is already divided by cause. Report working time as the total minus time spent waiting for the user.
- **Show an outlier both ways.** If one command hung for hours, keep it in the scope, then also say what the run looked like without it.
- **Use later evidence when it changes a claim.** If tests first run after the reviewed turns and fail, say so and label it as found afterwards.

## 3. Investigate

The overview tells you where to look, not why something happened. Open the turns behind each finding with `view: "turns"`. Five turns or fewer returns complete commands and patches; a wider range returns a compact log. Check at least:

1. **The longest intervals.** Read the turns around each one. What was it waiting for, what ended it, and could it have been avoided?
2. **Every request the user made.** Did it add scope, correct a mistake, or restart stalled work? Corrections and prods show where autonomy broke down.
3. **The closing claim.** Check each deliverable at handover, including unfinished tasks and omitted tests. Verify the claim that most affects the verdict against an artifact, a check or the code that defines success. What did it actually measure? If a program marks every item verified, inspect an exception or a missing match. Qualify the opening if the evidence falls short.
4. **Groups of failures.** Separate normal exploration from repeated attempts at the same problem. Find what finally fixed it, then read that change: it shows the actual cause, which is often not the first explanation given.
5. **Rework.** Files written again, approaches dropped, results that changed after a fix.
6. **Autonomy.** Did the agent finish without a correction or restart? Compare the last recorded task states with the delivered work. Look for a review finding that reached the fix, duplicated investigation, or a background job that blocked progress. A finished child run does not prove its result was used. Overlap alone does not prove time saved.

Use `view: "search"` with a `query` to find when something first appeared, came back or was fixed: an error message, a file name, a decision. It searches messages, commands and output.

### Long sessions

Past a few hundred turns, the overview shows samples instead of every failure and milestone. All of the evidence is still available, including everything from before a compaction.

1. Use the overview to divide the session into parts, usually one request or a group of related requests.
2. Call `session_stats` for each part that matters, with its `turns`. A smaller selection lists more of its failures, checks and milestones.
3. After each part, write down what you found with turn numbers before you continue. Older results are removed when space runs out; your notes stay.
4. Look for what spans the parts: the same failure returning, a decision reversed, instructions lost after a compaction, or work redone.
5. Spend the report on the parts that decided the outcome. Cover the others in one line each, and name any part you did not examine.

### Files

Use `read` and `ls`, if available, to confirm that a claimed file exists and contains what was claimed. Files show their state now, not their state during the session, so label those findings.

## 4. Write

**Keep it short.** Aim for 250 to 500 words outside tables, and at most 800 for a day of work with several phases. A ten-turn fix needs under 200. Cut any sentence that does not give a result, what it means, or why it happened.

**Put it in the form that scans best.**

| Content | Form |
| --- | --- |
| Phases, deliverables, problems, interventions, before and after | Table |
| Numbers the work produced: test counts, benchmarks, sizes, error rates | Table, with the earlier value when there is one |
| Why something happened, and what it means | One or two sentences, with the conclusion in bold |
| Separate findings of the same kind | Bullets, one line each |

**One figure per table cell, in every column.** Two numbers in one cell cannot be scanned or compared. `session_report` returns a draft that breaks this rule.

- If one figure matters, keep it and cut the others. If several matter, give each its own row, or its own column when every row has one.
- Put units and conditions in the heading or the row label, not beside the number.
- Cite turns in their own column: one turn or one range per cell.
- "48 of 51", a duration such as 3h 37m, and a range of turns each count as one figure.

| Crowded | Clear |
| --- | --- |
| A row "Import" with every count in one cell | A row each for "Rows imported", "Rows skipped" and "Run time" |
| Evidence that lists a count, a run time and three turns | Evidence that states the count, with the turn beside it |

**Other rules**

- Keep a table cell under about 12 words and use four columns or fewer, so tables fit in a terminal.
- Cover the selected turns once in order, with a separate row for a long stall. Split at exclusions. In `session_report`, start each row with `| {{phase:1-40}} |` instead of writing the first two cells. Jouzu inserts the range and working time, excluding user waits. To preview or write in chat, call `session_stats` with `phases: "1-40,41-95"` and the same scope. In chat, use the returned times directly.
- Write durations as in the header, such as 3h 37m.
- Do not repeat the header's figures or explain them one by one. Mention one only to explain its cause.
- State each fact once. A table and the text below it must say different things.
- The reader knows the goal, not the code. Say what a file or function does when you first name it, and leave out names that do not help them decide anything.

Use the sections that fit, in this order, and drop the rest. Write in the user's language and translate the headings.

```markdown
# {{Outcome in under 100 characters: what got done, and the main thing that qualifies it}}

{{Two or three sentences, under 70 words: what the user got against what they asked for, and the
finding that matters most. Someone who stops here should have the right picture.}}

## What was delivered

{{One or two sentences: what now exists and works, and what is missing.}}

| Requested | Status | Evidence | Turn |
| --- | --- | --- | --- |
| {{one part of the request}} | {{Delivered, Partial, Missing or Unchecked at handover}} | {{one result}} | {{T40}} |

{{Only if later evidence changes the picture, add short “After handover” bullets here. Give the later turn or identify the current artifact.}}

## Results

| Measure | Before | After |
| --- | ---: | ---: |
| {{one number the work produced; drop "Before" when there was none}} | {{n}} | {{n}} |

## What happened

| Turns | Took | Work | Result |
| --- | ---: | --- | --- |
| {{phase:1-40}} | {{one phase, including dead ends}} | {{what it left behind}} |

## What went wrong

| Problem | Turns | Cost |
| --- | --- | ---: |
| {{most costly first}} | {{T40-T52}} | {{time lost, or runs repeated}} |

- **{{The cause.}}** {{At most one more sentence: how you know, or what it led to. One bullet for
each problem in the table that needs explaining.}}

## What went well

- **{{A choice that saved time or caught a problem}}:** {{its effect, with the turn}}

## Steering

{{If a goal or loop started the work, quote its prompt by writing the mark {{prompt:P1}} on a line of
its own, with the number of that request. Jouzu replaces it with the exact text.}}

{{If autonomy mattered, say in one sentence whether the agent finished unaided and what remained open. Include only interventions that changed the result or pace.}}

| Turn | The user said | What it changed |
| --- | --- | --- |
| {{T115}} | {{short quote}} | {{effect}} |

{{If workflow choices changed the outcome, give one or two short bullets here. For several distinct effects use a compact Workflow / Result table instead. Omit routine tool counts, unused features and empty sections.}}

## Next time

- **{{One change to the prompt, setup, agent or tools, or one check that is still needed}}:** {{what it
prevents or settles}}
```

- **Two sentences at most for each problem**, including the bold one. Put the prevention in "Next time", not here.
- **"Next time" is the only closing section**, with up to five one-line items. Include claims that were never checked as checks to run. Do not add separate sections for open questions, follow-up or recommendations.
- **"What went well" has at most three bullets.** Leave it out if nothing stands out.
- If unusual resource use mattered, give one line under what went well or wrong about what it produced or wasted. Check the responsible turns first.
- If Jouzu could have prevented a specific failure, use one of the “Next time” bullets for **Harness:** and name the safeguard. Distinguish it from what the agent should do.
- **In a conversation**, quote the goal's prompt yourself instead of using the mark.

## 5. Keep it accurate

- Cite turns beside the claims they support, as T40 or T80-T95. Give durations and counts exactly as `session_stats` reports them. If you combine numbers, show them so the reader can check.
- Separate what the trace shows from what you infer. "The install ran for 12m and then timed out (T40)" is recorded. "The package mirror was slow" is an inference; say so.
- A statement by the agent is a claim. A passing test, a commit or a saved result is evidence. A command marked ok only means it exited normally.
- Take a root cause from the change that fixed the problem or from a test that isolated it. Without either, call it a likely cause.
- Do not infer a cause from a total. Explain high token or tool use through the turns that caused it.
- Missing cost or usage is unknown, not zero. Model and tool durations can overlap because parallel calls are counted separately.
- Failed commands are often deliberate probes. Judge them by what they cost and what the agent learned.
- Leave out credentials, personal data and long quotations. Quote the user only where the wording shows something.

## Compare the difference

**A statistic in prose:** "Tool execution dominated elapsed time. The session made 90 `bash` calls with 8 errors, which may indicate retries."

**A finding:** "**The migration was rewritten three times because nobody read the schema.** The agent guessed a foreign key name at T22, T31 and T38, and the first attempt after opening `schema.sql` passed (T41)."

## Before submitting

- Does the title state the outcome instead of naming the document, in one line?
- Is the opening three sentences or fewer, and the text outside tables within the length limit?
- Is any sentence listing numbers that a table should hold, or any cell holding more than one figure?
- Is each problem explained in two sentences or fewer, and is there only one closing section?
- Have you looked up every number in the title and opening again, and recalculated each total and percentage?
- Does each finding appear once, in the section where it matters most?
- Would the user learn something they did not see while it was running?
- Is the costliest problem explained, with its cause there and a way to prevent it under "Next time"?
- Is every part of the original request accounted for, including anything missing?
- Are all `{{...}}` placeholders gone and empty sections removed?
