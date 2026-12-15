# Inspect a project on Linux

Run from the project directory. `JOUZU_SANDBOX=inspect` starts a single print request with read-only tools. Check the root before sending a prompt:

```sh
JOUZU_SANDBOX=inspect jz --sandbox-status
JOUZU_SANDBOX=inspect jz --model provider/id -p 'List the top-level files and explain the README.'
```

Replace `provider/id` with a configured provider and model. The host sends the prompt and tool results to that provider. `network: false` applies to the tools, not the provider. Use a project whose contents you can share. Names such as `.env` and `.ssh` are filtered, but ordinary files can contain secrets.

The agent can list up to 500 entries per directory and read text files up to 4 MiB. It cannot follow links, cross filesystem devices, access Git metadata, write files or start commands. The session uses memory, no project startup resources and no extensions. This limits the tools available to the model; it does not isolate the host process. Jouzu still uses host model configuration and credentials.

`SANDBOX_PATH_DENIED` means the path is protected, unavailable or outside these limits. Choose a narrower project directory separate from Jouzu storage. `SANDBOX_BACKEND_UNAVAILABLE` means this system cannot run the profile. Unsupported launch options fail rather than starting an ordinary session.

Leave `JOUZU_SANDBOX` unset for ordinary launches. `JOUZU_SANDBOX=off` explicitly selects ordinary execution without these restrictions.
