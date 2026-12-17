---
name: jouzu-session-review
description: Review how a Jouzu session went from its recorded trace. Explain what was asked and delivered, where time and tokens went, what failed or stalled, how much the user had to steer, and what to change. Use for session retrospectives, run statistics, stall or efficiency questions, and comparisons between parts of a session.
license: Apache-2.0
---

# Review a session

Tell the story of the work to someone who was not watching, then explain what it means. The reader wants to know whether they got what they asked for, what it cost, what went wrong and why, and what to do differently. Measurement tables are added below the review, so a number belongs in your text only when you explain what it shows.

The `/analyze` command runs this review in a separate session and submits it with `session_report`. In an ordinary conversation, use `session_stats` to answer the question in chat, and mention `/analyze` if the user wants a saved report.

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

- **Finish means the delivered result, not the end of the first request.** If the user had to correct or restart the work before it was done, those turns belong to it. Questions after the agent's final summary do not.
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
3. **The closing claim.** Compare each part of the original request with evidence that it was done. Look for planned tasks that were never completed, requested tests that were never written, and checks that never ran.
4. **Groups of failures.** Separate normal exploration from repeated attempts at the same problem. Find what finally fixed it, then read that change: it shows the actual cause, which is often not the first explanation given.
5. **Rework.** Files written again, approaches dropped, results that changed after a fix.
6. **Changes of model, thinking level or mode, compactions, goals, loops and child agents.** Did each help, and what did it cost? A child run that finished is not proof that its result was used.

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

Match the length to the session. A ten-turn fix needs half a page. A day of work with several phases needs a full account. Use the headings that fit and drop the rest. The reader knows the goal, not the code: explain what a file, function or parameter does when you first name it, and leave out names that do not help them decide anything. Write in the user's language and translate the headings.

```markdown
# {{Outcome in under 100 characters: what got done, and the main thing that qualifies it}}

{{One paragraph: what the user asked for, what they got, how long it took, how much of that was
work, and the finding that matters most. Someone who stops here should have the right picture.}}

**Scope:** {{turns reviewed, dates and times, model and thinking level, anything excluded}}

## What happened

{{The story in phases, each with its turns, duration, and result. Use a table with Time, Turns,
What happened and Result when there are four or more phases; use paragraphs when the causes
between phases matter. Include dead ends and turning points.}}

## What was delivered

{{Each part of the request against its evidence: delivered, partial, missing, or claimed without a
check. Name files, commits, test counts and measured results.}}

## What went well

{{Specific choices that saved time or caught a problem, with turns.}}

## What went wrong

{{One paragraph per problem, most costly first. Start with a bold sentence naming it. Then: what
happened, what it cost, why, and what would have prevented it.}}

## Where the time and tokens went

{{Explain the two or three facts behind the totals. Skip this section if the story already did.}}

## How much steering it needed

{{The user's interventions, quoted briefly, and what each one changed.}}

## What is still unverified

{{Claims without a check, and the check that would settle each one.}}

## Next time

{{Two to five concrete changes: to the prompt, the setup, the agent's behavior or the tools. Tie
each one to a problem above.}}
```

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

**A list of statistics:** "Tool execution dominated elapsed time. The session made 166 `bash` calls with 17 errors, which may indicate retries."

**A finding:** "**The migration was rewritten three times because nobody read the schema.** At T22, T31 and T38 the agent guessed the name of the `orders` foreign key and the migration failed each time, costing 26m of a 1h 10m run. It opened `schema.sql` at T40 and the next attempt passed. Ask for the schema to be read before any migration is written."

## Before submitting

- Does the title state the outcome instead of naming the document, in one line?
- Have you looked up every number in the title and opening paragraph again, and recalculated each total and percentage?
- Does each finding appear once, in the section where it matters most?
- Would the user learn something they did not see while it was running?
- Is the costliest problem explained, with its cause and a way to prevent it?
- Is every part of the original request accounted for, including anything missing?
- Are all `{{...}}` placeholders gone and empty sections removed?
