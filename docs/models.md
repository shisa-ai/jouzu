# Models

Open the Models view with `/model` or `Ctrl+L`. Your prompt draft is kept.

## Models view keys

| Key | Action |
| --- | --- |
| Type a character, or press `/` | Search provider/model IDs and display names |
| `↑` / `↓` | Move through the list. While the search field is focused, the first press leaves it and keeps the query. |
| `Esc` | Clear a search, leave the search field, or close the view, in that order |
| `Tab` / `Shift+Tab` | Switch Palette section: Models, Workflow, Settings |
| `Enter` | Select the model and save it as this project's default |
| `→` / `←` | Show or hide the endpoints of a model offered through more than one endpoint. `←` on an endpoint returns to its model. While the search field is focused, they move the text cursor. |
| `Ctrl+F` | Toggle favorite (also while searching) |
| `Ctrl+O` | [Filter](#filter-by-data-location-and-retention) by data location and retention (also while searching) |
| `Ctrl+Shift+R` | Refresh catalogs and providers |

`Esc` clears a non-empty search and returns the cursor to the model you were on before searching. With an empty, focused search field, it leaves the field. Otherwise, it closes the Models view.

- `Ctrl+P` outside the Palette cycles your favorites within the current model scope.
- The header shows the number of matching models and the total you can select.
- To rebind `Ctrl+F`, `Ctrl+O`, or `Ctrl+Shift+R`, see [Keybindings](keybindings.md). If you bind an action to a printable key, press `↑` or `↓` to move into the search results before using it; the query stays in place.

## Model list

With an empty search, the list shows models in this order:

1. The current model (`●`)
2. Models used earlier in this session, most recent first (`↺`)
3. Favorites (`★`), in the order you added them
4. Models that sent a request recently, with this project's models first
5. Every other model, alphabetically by name

Typing filters the whole list while keeping the order above and moves the cursor to the first matching model. The remaining models stay alphabetical by displayed name; matching provider/model IDs do not change their order. Clearing the search, with `Esc` or by deleting the text, returns the cursor to where it was before you started typing.

Each row shows the model name, its provider, and its context window. `◆` marks this project's default. The line above the list shows the selected model's exact provider/model ID and catalog. When two catalogs offer the same provider/model ID, the Provider column also names the catalog.

When the selected catalog offering publishes token rates, a separate line shows its known input, output, cached-input, and cache-write prices in USD per million tokens. Unknown rates are omitted; explicit zero rates are shown. Prices wrap on narrow terminals and yield to navigation controls in short terminals. These are published reference rates, not an account-specific billing quote; upstream comparison prices are not shown.

### Models with several endpoints

A catalog can offer one model through more than one endpoint, such as different upstream providers. Those endpoints share one row, named after the endpoint that comes first in the list order, with a count such as `▸3`. Press `→` to list the endpoints under it; each endpoint row shows its exact provider/model ID. Press `Enter` on the model row to select the endpoint it shows, or on an endpoint row to select that endpoint. `Ctrl+F` favorites the selected endpoint. Endpoints from different catalogs are never combined.

### Data location and retention

When a catalog publishes where an endpoint processes and keeps data, a Policy column shows the processing country codes and `ZDR` for endpoints with zero data retention. A line above the list shows the selected endpoint's processing countries, storage countries, retention, and the date the catalog checked them; missing values read `unknown`. The column and line are hidden when no listed model has this data.

### Model ratings

Wide terminals also show catalog-supplied Strength (`★`), Speed (`↯`), and Cost (`$`) ratings, each with one to four text symbols. More stars means stronger, more zigzag arrows means faster, and more dollar signs means more expensive. A missing or invalid rating leaves its cell blank, and a rating column is hidden when no model in the list has that rating. Searching does not hide or show rating columns. Ratings belong to the selected catalog offering; Jouzu does not infer them from model names or token prices. Narrow terminals hide the three rating columns together, then Policy, then Context, then Provider.

## Filter by data location and retention

Press `Ctrl+O` to open the filter form. Use `↑` / `↓` to choose a field, `←` / `→` to change it, `Enter` to apply, and `Esc` to cancel.

If no model in the catalog lists a processing country, Location shows `processing location unknown` instead of a country selector. You can still require zero data retention (ZDR). Models without an explicit ZDR claim won’t match that filter.

Below the fields, the form states what the chosen values require and that the filter does not restrict requests. On a short terminal those notes go first, and the focused field always stays visible.

| Field | Choices | A model matches when |
| --- | --- | --- |
| Location | Any, or a country that a listed catalog names as a processing location | Every processing location is that country, and the endpoint either retains no data or stores retained data only in that country |
| Retention | Any, ZDR required | The catalog states zero data retention |

- A model whose catalog does not state a value the filter needs is hidden. Jouzu does not guess.
- A line above the list names the active filters and how many models they hide. When nothing matches, the list reports how many models lack location or retention data.
- The filter applies to every search result, however many there are.
- A model row's count shows hidden endpoints too: `▸2/3` means two of three endpoints match. `1/3` means only one matches, so there is nothing to expand.
- The filter changes only which models the Models view lists. It does not restrict favorite cycling, saved defaults, the model a session starts with, child agents, or requests.
- The filter lasts until Jouzu exits.

## Which model a new session uses

Jouzu uses the first of these that applies:

1. `--model`
2. The model recorded in a resumed session
3. The project default (set with `Enter` in the Models view)
4. The last model that sent a request
5. Jouzu's saved user-wide default
6. The highest-priority available, authenticated catalog recommendation (`metadata.default`)
7. Pi's fallback model

Catalog recommendations apply to each new session until a model choice is saved. They can also select the first model after sign-in or a delayed catalog refresh, provided you have not selected a model or started a conversation. A later refresh does not change that selection. Models without a priority keep the normal fallback behavior.

- Restoring a model from step 3 or 4 also restores its saved thinking level, unless you pass `--thinking`.
- If a saved model from step 3 or 4 cannot be selected, Jouzu names it in a warning and continues with the next step. The saved choice is kept. If steps 5 and 6 do not apply and the model arrives with a later catalog, Jouzu selects it then, provided you have not selected a model or started a conversation.
- A request refused with `model_not_in_plan` does not count as use: the model leaves the recent models and step 4, and the model used before it applies again. The current session keeps its model, and project defaults and favorites stay.
- Resume, continue, session, model, and scoped-model arguments skip steps 3, 4, and 6.
- Interactive, print, RPC, and [ACP](acp.md) starts follow every step. JSON mode skips steps 3, 4, and 6.
- Print runs (`-p` or `--print`) leave the last-used model and recent models unchanged, even if you pass `--model` or the request fails.
- Step 6 uses activated catalogs. Only an interactive start fetches catalogs at startup.

## Thinking levels

- Each model remembers the thinking level you set for it. The choice is saved immediately.
- Without a saved choice, Jouzu uses the catalog's `defaultThinkingLevel`, then Pi's configured default.
- These override a saved choice: startup thinking arguments, a resumed session's level, and scoped-model thinking pins.
- If a catalog declares `supportedThinkingLevels`, only those levels are shown. An unsupported choice moves up to the next supported level, or to the highest one if none is higher. `off` appears only when listed.

## Fast mode

- `/fast on` requests priority processing for `gpt-` models using OpenAI Responses, Codex Responses, or Chat Completions, including IDs with a prefix such as `pool/gpt-example`. The provider determines model and account eligibility.
- `/fast off` requests standard processing. `/fast` reports the session's choice.
- The model line shows `fast` beside the thinking level, for example `gpt-6.1-sol (high · fast)`. Thinking level is a separate choice.
- The choice is saved in the session and restored on resume and branch navigation. New sessions start with Fast mode off. Switching to another API or a non-GPT model suspends Fast mode until a matching model is selected.
- Fast mode applies to the session's conversation requests, including tool continuations. Compaction, automatic labels, and child sessions use their own request settings.
- You can change the setting while the agent is working. The next eligible request uses the saved choice. Requests already sent keep their processing tier.
- If the provider explicitly rejects priority processing before generating output, Jouzu retries once without Fast mode. If that retry succeeds, Jouzu reports the fallback and leaves Fast mode off for that model and provider on the session branch. To try priority again on that route, run `/fast on`.

Fast mode uses higher rates. With ChatGPT sign-in, included subscription limits are consumed at 2.5× the standard rate, and purchased credits at 2×. API keys and gateways use their provider's rates. See [Codex speed](https://developers.openai.com/codex/speed/) and [API Fast mode](https://developers.openai.com/api/docs/guides/priority-processing/).

## Recents, favorites, and saved state

- A model joins the recently used models after it sends its first request.
- Clearing recents keeps your thinking-level choices.
- Project defaults, favorites, recents, thinking levels, and the last-used model are stored in local Jouzu state. They contain no prompts, tool results, credentials, or raw project paths.

## Switching to a model with a smaller context window

- Jouzu blocks a switch when the current context plus a 4,096-token margin exceeds the target model's window.
- When the Models view marks a model `context-small`, Jouzu asks first:
  - `Enter` compacts the conversation into a brief, rechecks the size, and switches.
  - `Esc` cancels.
- Jouzu does not judge cache compatibility, cost, routing, privacy, data retention, or region. Those depend on the provider you select.

## Context ceiling

A global ceiling caps every model's usable context window. Set it in Settings / Catalogs (`/catalogs`): press `↑` from the first source row, then `←` / `→`.

- Values: 128K, 192K, 256K, 384K, 512K, 768K, 1M, or off.
- Compaction, the footer percentage, and the Models view fit check use the smaller of the model's window and the ceiling. Example: a 1M-token model under a 384K ceiling compacts as if its window were 384K.
- For local provider models, a `models.json` `modelOverrides.contextWindow` value overrides the ceiling.
- Authenticated gateway catalog models use their catalog windows, capped by the ceiling. A local provider `modelOverrides.contextWindow` value does not change them.
- Turning the ceiling off restores the declared windows in the current session.
- Stored in `context-policy.json` next to `catalogs.json`.

## Images a provider rejects

A provider can reject a request because of an image in the conversation, for example one below its minimum size. Every later request would carry the same image and fail the same way, so Jouzu reports the rejection and suggests `/images omit`. Jouzu never removes content on its own.

- `/images omit` leaves the images of the rejected request out of later requests, except those the model had already accepted. If it had accepted them all, all are left out. The model sees `[image omitted: the provider rejected a request that included it]` in their place; the session file keeps the images. The choice is saved in the session, applies to the branch it was made on, and survives a restart.
- Sending an omitted image again includes it in later requests. When a tool reads it again, it stays out.
- `/images restore` sends omitted images again.
- In print mode the messages go to standard error. `jz --continue -p "/images omit" "continue"` omits the images and continues. `/images omit` alone also works, but the run still reports the earlier failure and exits with status 1.
- Jouzu recognizes a rejection from the provider's error: text that names an image, with status 400, 413, 415, or 422, a Bedrock validation error, or an OpenAI image error code. Other errors give no notice, and `/images omit` reports that nothing was rejected.
- Child agents do not have this command.
- RPC clients receive the state as a `setStatus` request with key `jouzu-images` whose text is JSON: `version`, `rejected` (present from an image rejection until a request succeeds: `code` `image_rejected` and `images`, how many `/images omit` would leave out), and `omitted` (how many images are left out). A client can offer the same choice by sending `/images omit` as a prompt. ACP hosts that opt in receive it as a [`_jouzu/status` notification](acp.md#jouzu-status).
