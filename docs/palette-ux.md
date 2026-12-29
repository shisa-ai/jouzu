# Palette interaction standards

This guide defines keyboard interaction, focus, feedback, and layout for Jouzu-owned Palette views. Contributors must apply it when adding or changing an interactive terminal view. It states intended behavior; tests encode it. A view that disagrees with this guide is a defect in the view.

[`ux.md`](ux.md) governs every Jouzu surface and holds the key-assignment rules, the routing precedence, and the platform key-collision tables. Read it first; this guide adds the Palette-specific requirements.

## Interaction model

A Palette view has one visible mode at a time:

- **Browse:** move through a collection and run an action on the selected item.
- **Edit:** change a form and either save or cancel it.
- **Confirm:** approve or cancel one destructive action.

**Busy** is a state layered on any of the three, not a fourth mode. While an operation runs, the view names the operation, disables conflicting actions, and offers cancellation when the operation supports it.

Search focus is a named state of browse in a searchable view, not a mode and not a secret. The title names it, such as `· Search`; the hint footer lists only keys that work in it; and cancel leaves it before closing the view. Every committal row action — selecting an item, toggling a marker such as favorite, writing a default — must remain reachable while search holds focus, through a semantic accelerator or a one-keystroke transition that keeps the query.

The title, selection marker, fields, and key hints must make the active mode and the busy state apparent. Do not require the user to infer a mode or state from a key that stopped working.

### Common keys

Use the same key for the same class of action across Palette views:

| Key | Meaning |
| --- | --- |
| `↑` / `↓` | Move by one item or one form field. |
| `Page Up` / `Page Down` | Move by one visible page in a long collection. |
| `Home` / `End` | Move to the first or last item, in a view with no live text field. |
| `Ctrl+Home` / `Ctrl+End` | Move to the first or last item in a view whose text field is live. |
| `←` / `→` | Move the cursor in text, change a visible discrete choice, or collapse and expand a selected item, resolved by [key precedence](#key-precedence). |
| `Enter` | Run the selected item's primary action, save an edit, or accept a confirmation. |
| `Esc` | Cancel the active edit or confirmation. In browse mode, close the Palette. |
| `Space` | Toggle a focused boolean field. Unavailable in a view with a live text field. |
| `Tab` / `Shift+Tab` | Move forward or backward through the visible top-level Palette sections. |
| Typing | Edit the focused text field or the view's visible search field. |

Resolve selection, paging, confirmation, and cancellation through `KeybindingsManager` semantic actions. Pi defines no select-scope action for `Home`, `End`, `Tab`, `Space`, `←`, or `→`; match those keys directly and keep the meanings in this table.

`tui.select.cancel` resolves to both `Escape` and `Ctrl+C` by default, so both cancel one level. Hints show the effective list, such as `Esc/Ctrl+C`; user bindings replace that list.

### Key precedence

`←`, `→`, `Home`, `End`, letters, digits, punctuation, and `Space` are claimed in this order:

1. **A focused text field takes them.** A search field in search mode and a text field in edit mode keep `←`, `→`, `Home`, `End`, and every printable character, including IME composition input.
2. **A focused non-text control takes `←` and `→`** to change a visible discrete choice.
3. **The selected row takes `←` and `→`** to collapse and expand disclosure, when neither of the above applies.

A mode with a live text field has no bare-letter and no bare-`Space` shortcuts. A mode without one may use them, because the two are never eligible at the same time. This keeps search usable and keeps IME composition out of the shortcut layer. A view with type-to-search, where typing focuses the search field, has no usable bare-letter layer even in browse: every printable character edits the field, so browse actions there use non-printable unmodified keys only.

### Primary and secondary actions

`Enter` always invokes the action named first in the current hint. Examples include selecting a model, editing a catalog, saving a form, and confirming removal.

Modified-key shortcuts are secondary actions for operations such as add, refresh, remove, favorite, or project-default selection. They must not be the only way to perform any action; see the reachability rule in [`ux.md`](ux.md#key-assignment-rules). Check a proposed shortcut against Pi's complete `KEYBINDINGS`, Jouzu's `JOUZU_KEYBINDING_DEFINITIONS` and seeded `JOUZU_KEYBINDING_DEFAULTS`, and the [key collision map](key-collisions.md) before claiming it. Recorded exceptions: Models favorite (`jouzu.model.toggleFavorite`, `Ctrl+F`) and Models filter (`jouzu.model.filter`, `Ctrl+O`) are accelerator-only. Both defaults are plain control bytes that terminals send without an enhanced keyboard protocol.

When an item supports disclosure as well as a primary action, reserve `Enter` for the primary action and use `←` and `→` to collapse and expand it.

### Navigation between views

- The Palette holds one view at a time and switches in place. Opening the Palette again routes the existing instance and focuses it; it does not create a second panel.
- The top-level tab row shows every registered section. `Tab` and `Shift+Tab` move through that row in browse mode.
- A section switch while an edit is dirty must confirm or refuse. Discarding unsaved form input without asking is a defect.
- Nested filters and choices are not tab rows. Change a visible choice with `←` and `→` when no text field holds focus.
- `Esc` in browse mode closes the Palette. There is no separate root level to return to first.
- Cancel restores the editor text that was present when the Palette opened.
- `/catalogs`, `/about`, `/model`, and `/workflow` route directly to a view. A route is registered only when its view exists.

## Browse mode

- Select the first actionable item when the view opens unless retained state identifies another valid item.
- Preserve selection when data refreshes and the same item still exists.
- Keep a visible non-color marker on the selected row. Background color may reinforce selection but cannot be the only indicator.
- A searchable view starts in browse mode. Typing or `/` focuses search. The first `Esc` with a non-empty query clears it and returns the selection to where it was before the search, whether focus is in the search field or the results. With an empty query, `Esc` leaves the search field, then closes the Palette.
- While search holds focus, `←`, `→`, `Home`, `End`, and printable input go to the search field. `↑` and `↓` move results and leave the search field with the query kept.
- While search holds focus, the title names the search state and committal row actions keep working through their semantic accelerators. Moving with `↑` or `↓` returns to browse with the query intact, so a browse-only key is one keystroke away and is hinted as such. `Esc` never preserves a query; it clears it.
- Report the result count against the total when a search or filter is narrowing the collection.
- A search with no results says so and keeps the search text editable. It does not close, clear the query, or fall back to an unfiltered list.
- Render an item that cannot be acted on as unavailable, with the reason, rather than hiding it or failing on `Enter`.
- If an empty view has one safe setup action, open that action directly. `Esc` then closes the Palette without writing; the auto-opened form is not a nested level.
- Name the selected item's primary action in the first hint line.

## Edit mode

- Put the mode and object in the heading, such as `Add catalog` or `Edit Office pool`.
- Use `↑` and `↓` to move between fields.
- Send ordinary text-editing keys to the focused text field.
- Render discrete choices as choices, for example `Authentication  < None >`, and change them with `←` and `→`.
- Render dependent fields directly beneath the choice that reveals them.
- Explain why a dependent field is needed and whether Jouzu can use its value. Never render credential values.
- Use `Enter` to validate and save the complete form. Keep field values and focus when validation or saving fails.
- Use `Esc` to discard the in-memory edit and return to browse mode, or to close the Palette when the form was opened directly into an empty view. Canceling must not write state.
- Disable conflicting actions while a save is in progress. If the operation supports cancellation, `Esc` cancels it and returns to the form.

## Confirm mode

- Ask for confirmation only for destructive or difficult-to-reverse actions.
- Name the object and action in the prompt.
- Use `Enter` to confirm and `Esc` to return without writing.
- Do not overload unrelated keys while confirmation is active.

## Authentication fields

Authentication is a visible discrete choice, not a hidden mode toggle.

- Label the choice `Authentication` in full.
- Use user-facing values such as `None` and `Bearer token`.
- Show the token-variable field only when `Bearer token` is selected.
- State that the field accepts an environment variable name rather than a token value.
- Report whether the named variable is available to Jouzu without displaying its value.
- Offer an optional direct-token field for `Bearer token`. Render its content masked, never echo a saved value back into the field, and say where the entered token is stored and that the variable takes precedence over it.
- Allow saving a bearer source whose variable is unset. Warn like a transport warning — in the source list summary and in the selected item's detail — instead of blocking, and name the recovery: set the variable or save a token, then refresh.
- Identify HTTP 401 as an authentication failure and HTTP 403 as denied access.

## Hints and explanatory text

Hints describe available actions, not implementation details.

- Put the primary action first, followed by movement and cancellation.
- Show only keys that work in the active mode and state. While a text field holds focus, omit printable-character bindings from hints; those keys type.
- Resolve key labels through `KeybindingsManager` where the action has a semantic ID, so a rebound key is named correctly.
- Keep required controls visible without relying on a README.
- Prefer two short hint rows over one clipped row.
- Remove or compact lower-priority hints before truncating the primary action.
- Do not explain automatic endpoint probing, cache paths, request sequencing, or other internal behavior in a form. Perform automatic work without making the user manage it.

## Messages and progress

[`ux.md`](ux.md#messages) defines the message rules for every surface. In the Palette:

- Name the operation while it runs: `Testing catalog…`, `Saving catalog…`, or `Refreshing Office pool…`.
- Keep a successful message on screen until the next input or the next state change, whichever comes first. Do not replace the view's stable state with a success-only screen.
- Clear a stale message when the user moves selection or edits text.

## Layout and terminal behavior

- Measure terminal display columns rather than JavaScript string length.
- Keep every rendered line within the supplied width, including ANSI styling and CJK or emoji text.
- Render every required label in full at 48 columns, the Palette's minimum floating width. Reduce value width or change layout instead of clipping labels.
- Below 12 columns a view may render its title alone.
- Bound long collections to the available terminal rows and keep the selected item visible.
- Do not use color, cursor shape, or position as the only indication of selection, state, or failure.
- Preserve the same interaction, actions, and cancel result in floating and replacement presentations. The Palette selects replacement below 58 columns or 16 rows. In terminals that render inline images, the floating Palette hides those images while it is open and redraws them when it closes. `JOUZU_PALETTE_PRESENTATION=floating` or `replace` overrides the choice.

## Anti-patterns

Do not ship a Palette view with any of these behaviors:

- `Tab` is the only way to reach a form field.
- A view with no visible top-level tab row advertises `Tab` navigation.
- A nested filter uses `Tab` instead of the top-level section row.
- `Enter` expands an item when the expected primary action is edit or select.
- An action is reachable only through a modified key, such as `Ctrl+Enter` to save.
- A bare letter or `Space` is a shortcut in a mode whose text field is live.
- A committal row action works in browse but has no route while search holds focus.
- A hint names a printable-character shortcut while a text field holds focus.
- `Space` cycles an enum without showing that the row is a choice.
- `←` or `→` moves a list or toggles disclosure while a text field holds focus.
- A conditional field appears without a visible parent choice or explanation.
- A required label is clipped by a fixed-width column.
- A long error is forced into one row and loses the status or recovery action.
- Help text describes internal URL probing or another automatic implementation detail.
- The hint names keys that are inactive in the current mode, or names a default key the user has rebound.
- A raw key check bypasses a semantic keybinding action that already exists, or shadows a key Pi has already defined.
- Canceling an edit writes partial state.
- Switching views discards an unsaved edit without confirmation.
- A credential value appears in configuration, cache, logs, errors, tests, or rendered output.

## Required tests

An interaction change must include tests for the affected modes and transitions:

1. `↑` and `↓` move selection or form focus.
2. `Enter` performs the mode's primary action.
3. `Esc` cancels one level and does not write canceled edits.
4. Discrete choices respond to `←` and `→`; conditional fields appear and disappear with the choice.
5. `←` and `→` reach the text cursor, not the list, while a text field holds focus.
6. Empty-state setup, empty search results, busy state, success, and representative failures render the intended controls.
7. Credential tests prove that availability can be shown without rendering the value.
8. Render tests cover 48 columns and mixed-width text; every line stays within the requested terminal columns.
9. `Tab` and `Shift+Tab` move top-level sections in browse mode and cannot discard an edit.
10. Hints contain the active primary action, omit inactive or internal controls, show user-rebound semantic bindings, and omit printable bindings while a text field is live.
11. Committal row actions fire through their semantic accelerators while search holds focus, and the title names the search state.

Run the focused interaction tests while iterating, then run `npm run check` and `npm test` before committing.

## Settings

Settings is one scrollable pane: Language first, then account and general controls, Model Catalogs, and About. `/language`, `/catalogs`, and `/about` focus their respective sections. `Tab` and `Shift+Tab` remain top-level navigation. A catalog edit or confirmation blocks external routes. Overflow shows a position indicator; paging reaches content below the last selectable row. Forms and confirmations also scroll instead of dropping fields or recovery instructions.

Settings includes a **Shisa AI** row above the context-limit row and the catalog list. Signed out, the row reports `Not connected` with a link below it to offers and eligibility, and `Enter` runs device sign-in inside the panel: the verification URL and code appear in the message area, and `Esc` cancels sign-in rather than closing Settings. With a saved sign-in, the row reports its organization and dashboard address. An environment key shows `Connected · SHISA_API_KEY` without borrowing the saved sign-in's organization. `Enter` reports the dashboard address, and `D` signs out after confirmation.

Settings also includes a **Dashboard** choice below **Maximum context**. Use `←`, `→`, or `Enter` to save `compact`, `expanded`, or `hidden`. The choice applies across sessions. `/subagents hide` is a session-only override; `/subagents show` restores the saved choice without changing it.

Settings includes **Auto labels** below Dashboard. `Enter`, `Space`, `←`, or `→`
toggles the persistent global naming switch. It shares its setting with
`/labels global on|off`; a session-level off choice or pane pin remains effective.
Turning it off cancels pending naming and releases pane ownership in the current
process. Invalid saved settings remain off and saving reports an error without
overwriting them.

The whole pane scrolls, including account information and catalog offerings. Focus navigation reveals the selected control. Page Up/Page Down can inspect explanatory content without changing its value. Form input after manual paging first reveals the selected field. Long messages have their own page controls; `Ctrl+Home`/`Ctrl+End` reaches the form's edges while a message is displayed.

After sign-in, Jouzu refreshes authenticated catalogs and model availability in the same session. If credentials were saved but server confirmation failed or was interrupted, the panel retains the warning and asks the user to sign in again. Signup offers are not displayed as an account balance.

About shows the running and installed Jouzu builds, Pi version, and process startup time. Running identity is captured at startup; a changed installation is reported separately with a restart notice. `↑`/`↓` and semantic paging controls scroll a report taller than the available area. `Esc` closes the Palette without writing settings. Outside the TUI, `/about` reports the same information as text.

Language shows **Display language**, **Response language**, and **Artifact policy**, with their values and resolution sources. Move into the items with `↓`; `←` or `→` cycles the focused item's candidate as a preview. A preview changes only the Settings panel and writes nothing. `Esc` cancels it and restores the effective value; a second `Esc` closes Settings.

`Enter` opens a confirmation showing the requested changes. A second `Enter` saves them for future sessions; `Esc` cancels. The panel reports the save result. Confirmed display language overrides CLI and environment inputs and refreshes supported screens. Response and artifact choices apply on the next agent turn, without changing a reply already in progress. Screens that retain their opening language switch when reopened or after a restart.

Display-language choices are `auto`, `English`, and `日本語`. Response-language choices also include `简体中文` and `繁體中文`; their presence does not offer Chinese UI catalogs. See [Language, locale and prompt instructions](language.md) for precedence, profiles, custom prompts and child inheritance.

The view must preserve input, selection, scroll position, and running work when it defers a change during text composition, a destructive confirmation, a streaming reply, a running tool, or an update. A language change must never answer a destructive confirmation. Changing Jouzu's display language does not translate third-party extension content or service-owned web pages.

## Workflow

Workflow shows agent definitions above Runs in one scrollable pane, including while children are active. `Tab` remains reserved for Models / Workflow / Settings. A **Subagents: ‹ On › / ‹ Off ›** row controls child execution for this session with `Enter`, `Space`, or `←`/`→`. Disabling asks for confirmation if children are queued or running, then stops them without undoing file changes. Definition editing and result inspection remain available. `/workflow on`, `/workflow off`, and `/workflow toggle` provide command shortcuts; off/toggle apply directly. Run updates request a redraw without changing the selected control.

Two rows below it write `agents.json` as soon as they change. **Concurrency** opens a form whose number field accepts 1–32 and saves on `Enter`. **Child writers** is a choice between **‹ In parallel ›** (the default), which lets writers share a workspace, and **‹ One at a time ›**, which runs one writer per workspace and takes the cross-session workspace lock. The saving session applies either change at once; other sessions pick it up when they next save or attach. An assignment form adds a **Workspace** row that names the child's directory; it defaults to the parent session's.

```text
╭ Workflow ─────────────────────────────────────╮
│ Models  [Workflow]  Settings                   │
│ → Subagents: ‹ On › · this session             │
│   Concurrency: 4 · 1–32                        │
│   Child writers: ‹ In parallel ›               │
│   orchestrator · provider/planner-model        │
│   coder · provider/coder-model                 │
│   reviewer · provider/review-model             │
│   + Add agent                                 │
│   Runs                                        │
│   coder · running · read                      │
│ Enter edit · ↑/↓ move · Esc/Ctrl+C close       │
│ Tab/Shift+Tab sections · PgUp/PgDn scroll      │
╰───────────────────────────────────────────────╯
```

Select a definition to edit it. The form groups identity and model, placement and child tools, thinking and execution limits, then instructions and actions. Main-session application and child launch are visible rows. Applying, launching, or deleting refuses unsaved edits. A definition save checks whether another session changed the configuration and preserves the draft on conflict.

Workflow forms contain nested model and multiline editors. This extends the form's Enter behavior: Enter on a text field saves the form; Enter on a choice changes it; Enter on a visible action performs that action. The first hint names the focused action. In a multiline editor, Enter inserts a newline and semantic cancel returns the text to the enclosing draft. Only Save persists changes; cancelling the enclosing form discards the draft. Top-level navigation and external routes are disabled throughout nested editing.

[Fleet](fleet.md) recipes come before Agents, and Fleet runs before Runs. A recipe row says what it does and how many model calls it makes. Its page puts **Use this recipe** first, then the steps, checks and limits in plain language. The launch form keeps its values when a preview is cancelled. The preview names each model, the files sent and left out, the limits, and the check results on the current files. Starting a run opens its page. That page redraws as the run changes and keeps the selected action. The most useful action comes first, and actions that end a run or change files ask for confirmation. Outcome and next step lead the details, with identifiers last. A recipe or run that cannot be read appears as one row with its reason and path, and the rest of Workflow stays usable.

Runs show role, state, and current tool or assignment, with queued and running children first. Enter opens run details with model, usage, and output/control rows. Output uses bounded byte pages and a line viewport; semantic Page Up/Page Down moves through the text. Stop opens a confirmation that states existing changes remain. A completed or interrupted run offers Resume with a new assignment. Failures remain visible in the panel and keep the relevant form values.

At narrow widths, rows use terminal cell width and truncate long identities. Fields and action rows scroll with selection. An overflowing browse, run-detail, or form pane shows a position line with above/below markers; semantic Page Up/Page Down reaches hidden content, including text after the last selectable row. Width tests cover 24, 48, 80, and 120 columns, including Japanese model searches. The Agents/Runs layout sketch is illustrative; rendered key hints resolve the user's effective bindings.
