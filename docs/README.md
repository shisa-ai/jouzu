# Jouzu documentation

Install and first steps are in the [project README](../README.md).

## Using Jouzu

| Page | Read this to |
| --- | --- |
| [Models](models.md) | Choose a model, save defaults, and set thinking and context limits |
| [Shisa AI account](shisa.md) | Sign in, sign out, or use an API key |
| [Model catalogs](catalogs.md) | Add and refresh model sources, or publish your own catalog |
| [Flow control](flow-control.md) | Inspect, pause, resume, or recover automatic work |
| [Built-in tools](tools.md) | Use tools, goals, loops, and conversation compaction |
| [Session analysis](analysis.md) | Review outcomes, delays and token usage with `/analyze` |
| [Desktop control (experimental)](tools.md#desktop-control-experimental) | Give Jouzu access to an app and check the result |
| [Sandbox (preview)](sandbox.md) | Limit which files the agent can change, and choose when it asks |
| [Web tools](web.md) | Read websites, search the web, and troubleshoot browser setup |
| [ACP hosts](acp.md) | Drive Jouzu from an Agent Client Protocol host |
| [Agents and runs](subagents.md) | Configure child agents and manage their work |
| [Fleet recipes](fleet.md) | Compare patches, review a snapshot, or test and replay a workflow |
| [Side conversations](side-conversations.md) | Ask questions while main work continues and explicitly send information back |
| [TextGuard](textguard.md) | Understand content scanning and review withheld results |
| [Voice input](voice.md) | Set up a microphone and dictate a prompt |
| [Session interface](interface.md) | Read the dashboard and status displays |
| [Session labels](session-labels.md) | Control automatic session and tmux pane names |
| [Prompt-cache warming](cache-warming.md) | Decide whether to turn on cache refresh and understand its costs |
| [GPT-6 Astra](astra.md) | Understand model-specific settings and working guidance |

## Setup and maintenance

| Page | Read this to |
| --- | --- |
| [Profiles](profiles.md) | Choose `core` or `ja` and manage bundled skills |
| [Keybindings](keybindings.md) | Change shortcuts and check terminal support |
| [Key collision map](key-collisions.md) | Find shortcuts intercepted by your terminal, desktop, or tmux |
| [Configuration](configuration.md) | Find settings and state, import Pi credentials, and set environment variables |
| [Updates](updates.md) | Update Jouzu or change its automatic update policy |
| [Diagnostics](diagnostics.md) | Run `jz doctor`, identify your build, and pass arguments to Pi |
| [Windows](windows.md) | Check installation prerequisites and Windows-specific limits |
| [Report a bug](bug-reporting.md) | Prepare a `/bug` report or diagnose a startup failure |
| [Release notes](releases/) | See what changed in each version |
| [Language and locale](language.md) | Combine UI/response languages, artifact policies, profiles, custom prompts and child inheritance |
| [Localization](localization.md) | Interface coverage, English fallback and service-owned screens |
| [Catalog glossary](localization-glossary.md) | Keep commands, identifiers, and other protected values unchanged across catalogs |

## Contributing

| Page | Covers |
| --- | --- |
| [Development](development.md) | Building from source |
| [Architecture](architecture.md) | Module map, state files, update lanes |
| [External user-input adapters](user-input-adapters.md) | Authorized human input from extensions, targets, delivery receipts |
| [Testing](testing.md) | Test suites and how to run them |
| [CI runs](ci.md) | Hosted checks and Windows qualification |
| [Interaction model](ux.md) | Rules for every interactive surface |
| [Palette standards](palette-ux.md) | Rules for the Palette |
| [Pi update review](PI-UPDATES.md) | Checklist and log for Pi upgrades |
