# Choose a sandbox profile

Sandboxing is an **opt-in preview**. Leave `JOUZU_SANDBOX` unset or set it to `off` for an ordinary launch. If you request a profile on a system that cannot enforce it, Jouzu stops rather than starting an ordinary session.

Choose a profile before starting a session. `inspect` provides read-only project tools. `restricted` adds offline commands on Linux, macOS and Windows. Choose `project` for persistent edits on all three systems and a say in what the agent may use outside the launch directory. `workspace` requires Linux.

| `JOUZU_SANDBOX` | Main agent file access by default | Shell network by default |
| --- | --- | --- |
| `inspect` | Read the project | No shell |
| `restricted` | Read the project; run commands in disposable storage; edit the project on Linux only | Off |
| `project` | Read and edit the launch directory; read other eligible folders; ask before changing files outside the project | Off |
| `workspace` | Read the project and its parent directory tree; edit only the project | Public IPv4 via a port 443 proxy |

## Work in one project and approve outside changes

Start in the directory you want the agent to edit. Jouzu uses that directory, not the enclosing Git repository. On Linux or macOS:

```sh
JOUZU_SANDBOX=project jz --sandbox-status
JOUZU_SANDBOX=project jz
```

In Windows PowerShell, set `$env:JOUZU_SANDBOX = 'project'` and run the same `jz` commands without the prefix. Use `Remove-Item Env:JOUZU_SANDBOX` afterward to return to the default. Check `root` in the status before sending a prompt.

This opens the regular Jouzu interface, with `/model`, themes, saved sessions and `/resume`. The agent gets only the sandbox's file tools and an offline shell. It can read and edit eligible project text files without asking, and those changes persist.

### Choose when Jouzu asks

The approval mode covers files outside the project. The status line shows it, for example `/mode auto-read`.

| Mode | Reading outside the project | Changing files outside the project |
| --- | --- | --- |
| `ask` | Asks | Asks |
| `auto-read` (default) | Allowed | Asks |
| `auto` | Allowed | Allowed |
| `deny` | Refused, including saved access | Refused, including saved access |

Type `/mode` to choose from a list, or `/mode auto` to switch directly. Jouzu saves `ask`, `auto-read` or `deny` for the project and starts there next time. `auto` lasts until you close Jouzu; the next session returns to the saved mode. When a session starts with a saved mode or saved access, a highlighted message says so. Other sessions already open in the project keep their own mode.

To override the saved mode for one launch, set `JOUZU_SANDBOX_APPROVAL`, for example `JOUZU_SANDBOX_APPROVAL=auto`. This does not change the saved mode.

**In `auto`, the agent can change files in other repositories without showing you first.** File contents it reads can reach the model provider in any mode.

### Answer a question

Use the arrow keys and Enter to choose an answer, or Esc to deny. The line below the list says what the selected answer allows and for how long. The question waits until you answer. If you had an unsent message, press an arrow key before Enter, so that Jouzu does not take your Enter as approval.

- **Allow once** applies to this request only.
- **Allow this folder until Jouzu closes** is not saved. Use it for a task that spans two repositories.
- **Always allow this folder** and **this file** are saved for this project until you remove them.
- **Always allow this folder everywhere** saves read access for all projects. Change access is saved for one project at a time.
- **Switch to `auto-read`** or **`auto`** changes the mode and allows the request. `auto-read` is saved for the project; `auto` is not.
- **Deny and tell the agent why** sends your reason to the model provider. The audit log does not record it.

A folder covers its subfolders and files created later. Allowing changes also allows reading. Press ← or → on a folder answer to choose a parent folder instead.

Requests that arrive together wait in line. An answer also settles any waiting request it covers.

For a change, the dialog shows removed lines with `-` and additions with `+`. Page Up and Page Down scroll. `/dev/null` means a new file. A change that needs a question must fit within 64 KiB of source text and 1,000 rows, so split a larger change into smaller edits or allow the file first. If the file changes while the question is open, Jouzu refuses the request and does not save your answer.

`/permissions` shows the mode, where it came from and the access you allowed, and removes the entry you select. It tells you if the mode or another entry still allows the same access. From a shell, `jz --sandbox-status` lists the same entries under `savedAccess`, and `jz --sandbox-revoke ID` removes one. Saved access belongs to the folder that existed when you allowed it. If you delete the folder and create another with the same name, Jouzu asks again, and `/permissions` marks the old entry as inactive.

### What stays blocked

These limits apply in every mode, including `auto`:

- Protected names such as `.env`, `.ssh`, `.git`, `.gemini`, `.terraform.d` and `gradle.properties`. Name checks cannot detect every secret.
- Jouzu's own configuration and state, links, and paths containing `..`.
- Files directly in your home directory, directly in `/tmp` on Linux, or directly in a top-level directory on Windows or macOS. Use a dedicated subdirectory outside system folders.

The shell uses the `restricted` command backend for your system, without extra roots, shared inputs, Git integration or MCP servers. **Saved access does not reach the shell:** commands cannot see files outside the project, and file changes made by commands are discarded. The model can still copy text it has already read into a command or message.

Jouzu turns off features that run outside these limits: `!` commands, child agents, host background tasks, MCP servers, codemode, computer use, skills, and extensions you installed. It refuses `--extension`, `--tools`, `--skill` and `--approve`, ignores the project's `.pi` folder, and closes the session if an unexpected tool appears. `/resume` opens sessions from this project only. On Linux, the agent can still run sandboxed background commands with `workspace_job`; they stop when its turn ends.

Jouzu itself still reads `AGENTS.md` and `CLAUDE.md` from the project and its parent folders at startup, in every mode, and sends them to the model provider. The policy governs the model's tools, not Jouzu's configuration, provider requests or private state.

### Use the project profile without the interface

Print, RPC and editor sessions cannot ask questions. They follow the saved mode and saved access, and refuse a request that would need an answer with `SANDBOX_APPROVAL_REQUIRED`. With the default `auto-read`, they can read eligible files outside the project. Set `JOUZU_SANDBOX_APPROVAL=ask` to limit them to saved access, or `deny` to keep them inside the project:

```sh
JOUZU_SANDBOX=project JOUZU_SANDBOX_APPROVAL=deny jz --model provider/id -p 'Summarize the project'
```

### File changes

These rules apply inside and outside the project. Linux and macOS create files with owner-only permissions and retain ordinary permission bits on replacement. Windows uses directory permissions for new files and copies the existing file’s access list on replacement. Other metadata can change. Outside the project, the parent directory must exist. Avoid concurrent edits: revision checks are not a lock against other processes. Once Jouzu tells the native helper on Windows or macOS to publish a change, it waits for the result. Check the file before retrying an interrupted change.

## Inspect a project on Windows or macOS

On Windows or macOS, `inspect` is limited to the project directory. Start in a local project on an x64 or Arm64 system. Check the reported `root`, `backend` and `tools` before sending a prompt. Use the exact spelling and case of file names.

Windows PowerShell:

```powershell
$previous = $env:JOUZU_SANDBOX
$env:JOUZU_SANDBOX = 'inspect'
try {
    jz --sandbox-status
    if ($LASTEXITCODE -eq 0) { jz --model provider/id -p 'Summarize the project' }
} finally {
    $env:JOUZU_SANDBOX = $previous
}
```

macOS:

```sh
JOUZU_SANDBOX=inspect jz --sandbox-status
JOUZU_SANDBOX=inspect jz --model provider/id -p 'Summarize the project'
```

Replace `provider/id` with a configured model. Print and text RPC sessions use a bundled helper to check file handles before returning text. The backend is `win32-handle` or `darwin-handle`. Choose a project separate from Jouzu storage and outside `AppData` or `Library`. The model cannot write files, run shell commands or request extra file grants. The host still runs the provider client and writes audit receipts. File contents can go to the provider. This limits the model’s tools, not the host process.

## Run offline commands on Windows or macOS

Use `restricted` in place of `inspect` in the examples above. Check `--sandbox-status` first. Jouzu runs a test command without project files and reports `darwin-seatbelt` (Bash) or `win32-appcontainer` (`cmd.exe` batch). If the helper cannot start, Jouzu stops without using a host shell. Windows creates and deletes a temporary per-user AppContainer profile for each command, including the launch check. Use an installed environment where this is acceptable, not a portable setup that must leave no user-profile state.

`workspace_shell` starts in an empty directory. Ask the model to include the project-relative text files it needs. For example, to read `src/note.txt`, supply `files: ["src/note.txt"]` and run `cat src/note.txt` on macOS or `type src\note.txt` on Windows. Use forward slashes in `files`. Jouzu checks each input with the same file permissions as `inspect_read`. Commands can change their copies, but Jouzu discards those changes. The tool returns combined standard output and error, not generated files.

Each command accepts up to 64 files totaling 4 MiB and returns up to 1 MiB of UTF-8 output. The default deadline is 120 seconds. Set `JOUZU_SANDBOX_TIMEOUT` to a whole number from 1 to 300 to change it. Use print or text RPC mode. Shell network access is off; the provider still runs on the host. Extra read roots, Git operations, background jobs, persistent writes and local MCP servers are not part of this profile. System utilities can have different permissions or fail inside the sandbox. This preview does not isolate the entire host or protect against resource exhaustion.

The remaining sections describe Linux profiles.

## Work across related projects

**Use `workspace` only when you can share the parent directory’s contents with the model provider.** For example, launching in `~/code/app` lets the main agent read ordinary files anywhere under `~/code`, including other repositories. Protected names are filtered, but private documents and unknown secrets can leave the machine. Commands can upload data and make remote changes. See [network limits](#allow-public-connections-on-port-443).

```sh
JOUZU_SANDBOX=workspace jz --sandbox-status
JOUZU_SANDBOX=workspace jz --model provider/id -p 'Compare the sibling libraries and update the app.'
```

Check `root`, `readRoots` and `network` before sending a prompt. The default parent must be below your home directory or `/tmp`, owned by you, not writable by group or others, and separate from Jouzu storage. If the parent is unsuitable, launch stops. Set `JOUZU_SANDBOX_READ_ROOTS='[]'` to disable parent reads, or supply [specific directories](#read-related-projects-without-copying-them-into-builds) instead. Set `JOUZU_SANDBOX_NETWORK=off` to run offline. Read and network settings are independent.

`workspace` uses the same Linux backend, command copies, persistent file tools and optional Git operations as `restricted`. Parent reads do not mount the parent for commands or give reviewers direct access. Shell edits are temporary unless you explicitly save generated text. Grants are separate for each profile.

## Inspect a project on Linux

Run from the project directory. `JOUZU_SANDBOX=inspect` starts a single print request with read-only tools. Check the root before sending a prompt:

```sh
JOUZU_SANDBOX=inspect jz --sandbox-status
JOUZU_SANDBOX=inspect jz --model provider/id -p 'List the top-level files and explain the README.'
```

Replace `provider/id` with a configured provider and model. The host sends the prompt and tool results to that provider. `network: false` applies to the tools, not the provider. Use a project whose contents you can share. Jouzu filters known names such as `.env`, `.ssh`, `.mozilla`, `.bash_history` and `credentials.toml` from project files, shared inputs and read grants. This is a name check, not a scan for secrets. Renamed files and ordinary source files can still contain credentials.

The agent can list up to 500 entries per directory and read UTF-8 text files up to 4 MiB. Text reads and read grants reject malformed UTF-8. It cannot follow links, cross filesystem devices, access Git metadata, write files or start commands. The session uses memory, no project startup resources and no extensions. This limits the tools available to the model; it does not isolate the host process. Jouzu still uses host model configuration and credentials.

`--sandbox-status` lists the tools allowed for the main agent in `tools` and for a reviewer in `reviewerTools`. Jouzu checks the registered, active and callable tools against these lists when it starts each session. `SANDBOX_TOOL_MISMATCH` stops the session before the model receives a prompt. Check that you are running a complete Jouzu installation and that its dependencies match the installed version.

`SANDBOX_PATH_DENIED` means the path is protected, unavailable or outside these limits. Choose a narrower project directory separate from Jouzu storage. `SANDBOX_BACKEND_UNAVAILABLE` means this system cannot run the profile. Unsupported launch options fail rather than starting an ordinary session.

## Ask a second agent to review project files

Set `JOUZU_SANDBOX_REVIEWER=read` with any sandbox profile to enable `workspace_review`. The default is `off`. Check `reviewer` in `--sandbox-status`. Changing this setting changes which saved grants apply.

Each review starts a fresh conversation with the same provider and model. The parent supplies the task and receives the final answer. The reviewer can only list and read project files. It gets no parent history or additional file grants, but the parent can include information from either in the task. Reviews incur additional model usage. Only one review can run at a time per session. Cancelling the parent request stops the review.

## Edit and test offline on Linux

`JOUZU_SANDBOX=restricted` adds persistent text edits and offline Bash commands. Check the backend before starting:

```sh
JOUZU_SANDBOX=restricted jz --sandbox-status
JOUZU_SANDBOX=restricted jz --model provider/id -p 'Fix the failing test with workspace_edit, then run the test.'
```

This requires `/usr/bin/bwrap` with user namespaces and `--disable-userns`, Bash, `rm`, `rmdir`, `prlimit`, `stat`, `grep`, `readlink` and a merged `/usr` layout.

At launch, including `--sandbox-status`, Jouzu tests an empty sandbox before copying project files. It checks that mount, user, process, network and interprocess communication namespaces differ from the host. It also checks for read-only inputs, writable temporary storage, no effective Linux capabilities and the `NoNewPrivs` flag. If the check fails, launch stops with `SANDBOX_BACKEND_UNAVAILABLE`.

- `workspace_edit` applies targeted replacements to an existing UTF-8 project file up to 4 MiB. Each replacement must match a unique, non-overlapping part of the original text. Changes persist on the host. If the file changes during an edit, read it again before retrying.
- `workspace_write` replaces or creates a text file up to 4 MiB and creates missing project directories up to 64 levels deep. Changes persist even if the request fails. A failed write can leave empty directories. Starting inside a protected directory such as `.vscode` does not grant write access. If you move the project, restart the session from its new location. Review edits before running them on the host. A build script or dependency can execute code later.
- `workspace_shell` starts each command in a fresh copy. By default, shell edits and build outputs disappear when the command ends. Run dependent build and test steps in one command. The copy omits special files, protected names and links by default. It is limited to 128 MiB, 20,000 entries and 64 directory levels. Jouzu stages it in a private `/tmp/jz-source-*` directory. A separate cleanup process removes the copy when the command finishes or Jouzu exits unexpectedly. If the cleanup process also stops, the directory can remain. Check for leftover copies after a system failure.
- `workspace_job` runs up to two background commands in separate copies under the same shell restrictions. The model can start a job, wait for its result or stop it by ID. Finished jobs count toward the limit until collected. Jouzu stops outstanding jobs and discards uncollected results when the model turn ends. Stopping a command cannot undo network requests it already made.
- Commands see system tools and libraries, a private home and temporary storage, and no host network or inherited credentials from the environment. The default command deadline is 120 seconds and combined output is limited to 1 MiB.

To keep generated text, ask the model to set `stdoutPath` on a foreground `workspace_shell` call. For example, `command: "node generate.js"` with `stdoutPath: "src/generated.ts"` saves standard output to the project instead of returning it to the model. Use an existing parent directory. This can replace an existing text file. Send logs to standard error, which counts toward the combined output limit but is not saved. The command must succeed and produce UTF-8 without NUL bytes. Other shell changes remain temporary. The shell receipt includes `stdoutTarget`, a digest of the requested destination.

For longer builds, set `JOUZU_SANDBOX_TIMEOUT=600` for a ten-minute deadline. Use a whole number of seconds from 1 to 3600. The timer starts when Jouzu launches each sandbox process, after copying files. Other tools can have shorter deadlines. Changing the limits changes which saved grants apply.

Check `limits` in `--sandbox-status`. The sandbox provides 256 MiB for `/tmp` and 512 MiB for `/work`. Each process has a 4 GiB virtual address space limit, a 128 MiB file size limit and a limit of 1,024 open file descriptors. Core dumps are disabled. Linux applies the 256-task limit by real user ID, not separately to each command. These are not aggregate memory or CPU quotas.

To keep large checkouts within the copy limits, the shell skips directories named `node_modules`, `dist`, `target`, `coverage`, `.venv` and `__pycache__`. This applies at any depth, including tracked directories with those names. Set `JOUZU_SANDBOX_INCLUDE=node_modules,dist` to include those two directories, for example. Check `omittedDirectories` with `--sandbox-status`. When you include `node_modules`, Jouzu recreates relative command links in `node_modules/.bin` only if they point directly to an executable file copied under the same `node_modules` directory. This lets npm scripts run installed tools. Other links and protected files stay excluded. If `SANDBOX_COPY_BYTE_LIMIT`, `SANDBOX_COPY_ENTRY_LIMIT` or `SANDBOX_COPY_DEPTH_LIMIT` appears, start in a smaller project directory or remove includes.

## Read related projects without copying them into builds

With `restricted` or `workspace`, set `JOUZU_SANDBOX_READ_ROOTS` to a JSON array of up to 16 canonical absolute directory paths. Check `readRoots` before starting the session:

```sh
JOUZU_SANDBOX=restricted JOUZU_SANDBOX_READ_ROOTS='["/work/library","/work/reference"]' jz --sandbox-status
```

The main agent can use absolute paths with `inspect_read` and `inspect_list` without per-file approval. Choose directories whose names and contents you can share with the provider. The same protected-name and link checks apply. The directories must not overlap each other, the project or the shared build input. Changing the selection or replacing a directory changes which saved grants apply on the next launch.

This setting does not mount those directories for commands or MCP servers, or give reviewers direct access. The main agent can still pass what it reads to other tools. For file-by-file approval instead, leave the variable unset in `restricted` or set it to `[]` in `workspace`.

## Share a read-only directory with a build

Set `JOUZU_SANDBOX_SHARED` to the canonical absolute path of a separate directory with `JOUZU_SANDBOX=restricted`. For example:

```sh
JOUZU_SANDBOX=restricted JOUZU_SANDBOX_SHARED=/work/fixtures jz --sandbox-status
```

Check `shared` in the result. Choose a directory outside the project that does not contain the project. The main agent can list and read files there with `source: "shared"`. Shell commands, background jobs and local MCP servers see a fresh read-only copy at `/shared`. Both directories share the shell's copy limits and exclusions. The reviewer has access only to the project.

This shares a directory, not a fixed revision. New or changed files can be read during the session and sent to the provider or over an enabled network. For one specific file revision, use a read grant instead. To stop sharing the directory, close the session and start again without `JOUZU_SANDBOX_SHARED`.

## Use a local MCP server

Set `JOUZU_SANDBOX_MCP` to a Bash command that starts a Model Context Protocol (MCP) server over standard input and output. For example, if your project contains `tools/server.py` and the sandbox has Python:

```sh
JOUZU_SANDBOX=restricted JOUZU_SANDBOX_MCP='python3 tools/server.py' jz --model provider/id -p 'List the local MCP tools.'
```

`workspace_mcp` starts a fresh server for each tool listing or call. It uses the same filtered copy, network policy, environment and process limits as `workspace_shell`. Files written by the server disappear after the request. Server output is untrusted and may be sent to the model provider. If you allow network access, a server can send project data or make lasting remote changes. Check for side effects before retrying a failed request.

Leave the variable unset to disable this tool. `--sandbox-status` shows the command digest, not the command itself. Changing the command changes which saved grants apply. The digest identifies the command text, not the contents of project scripts. Do not put credentials in the command.

## Review unstaged changes

Set `JOUZU_SANDBOX_GIT=diff` with `JOUZU_SANDBOX=restricted` to enable `workspace_diff`. Run at the root of a standard Git checkout with a `.git` directory, a self-contained index and local objects. In a linked worktree, you can edit project files and run tests, but the sandbox does not follow the `.git` file to another directory. Review and stage those changes yourself on the host.

The tool compares one existing tracked regular file against its index entry. The model can see removed text as well as additions, so use this only when the indexed content can be shared with the provider.

Jouzu runs `/usr/bin/git` offline with read-only access to the file, index and object directory. It uses a temporary Git directory without the repository's configuration or hooks. This does not give `workspace_shell` Git access. The default is `JOUZU_SANDBOX_GIT=off`. Changing this setting makes saved grants inactive.

### Stage a tracked file

`JOUZU_SANDBOX_GIT=stage` enables both `workspace_diff` and `workspace_stage`. This lets the model change the host index without another prompt. The staging tool takes a literal path and the full before and after SHA-1 object IDs shown in the diff. It checks both revisions and uses Git's index lock. If either revision no longer matches, review a fresh diff before trying again.

Staging replaces the entire indexed file, including any partial staging for that path. It preserves the indexed file mode and uses raw file bytes without clean filters or line-ending conversion. Use it only for ordinary SHA-1 repositories where that matches your workflow. Files are limited to 4 MiB and both the input and output index to 768 KiB. An interruption can leave an unreferenced object or an index lock. Check `git status` and `git diff --cached` on the host before continuing.

### Commit one tracked modification

`JOUZU_SANDBOX_GIT=commit` also lets the model advance a specific local branch without another prompt. **Use it only if unsigned commits without Git hooks are appropriate for this project.** Set the branch and the author and committer identity at launch. Check `commitIdentity` in `--sandbox-status` before using the same settings with `--model`.

```sh
JOUZU_SANDBOX=restricted JOUZU_SANDBOX_GIT=commit JOUZU_SANDBOX_BRANCH=main \
  GIT_AUTHOR_NAME='Your Name' GIT_AUTHOR_EMAIL='you@example.org' jz --sandbox-status
```

`workspace_commit` takes the same path and blob IDs as `workspace_stage`, plus a commit message. The staged change must be the only difference from the current branch tip, with no file mode change. The working file must still match the staged content. Other unstaged files are left alone. Jouzu uses the supplied identity for both author and committer and returns the new commit ID.

Use a standard SHA-1 checkout with an existing loose branch ref (a file under `.git/refs/heads`). Branch names such as `main` and `team/feature/v0.3` can be up to 128 characters. Each slash-separated part must start with an ASCII letter, digit or underscore and can also contain hyphens and periods. Avoid consecutive periods and parts ending in `.` or `.lock`. Jouzu refuses symlinks in the branch path. Finish merges and rebases first. Jouzu updates the branch directly without writing reflog entries. After an interruption, inspect `git log -1`, `git status` and any remaining HEAD, branch or index locks before retrying.

## Allow public connections on port 443

For tools that honor `HTTPS_PROXY`, set `JOUZU_SANDBOX_NETWORK=public-443` with `JOUZU_SANDBOX=restricted`. The default is `off` in `restricted` and `public-443` in `workspace`. This option requires `socat` and `/etc/ssl/certs/ca-certificates.crt`. Check the selected mode with `--sandbox-status`.

Commands still run in a separate network namespace. A host proxy accepts HTTP CONNECT for TCP port 443 only. It resolves names on the host and checks every returned IPv4 address before connecting. It rejects private, loopback, link-local and reserved addresses, plus the IPv4 subnets reported by the host’s network interfaces. These checks also apply to explicitly allowed hosts. Clients that ignore the proxy have no direct internet route. The proxy does not inspect encrypted traffic, require TLS inside the tunnel or prevent uploads. Internal services on other publicly numbered networks and public addresses forwarded back to local services can still be reachable. DNS queries and readable project data can leave the machine. Keep networking off for sensitive work.

For an offline step in a connected session, ask the model to set `network: "off"` on `workspace_shell` or when starting a `workspace_job`. Jouzu omits the proxy for that command and records the effective network mode in its shell receipt. This does not change running jobs or later commands. To require offline execution for the entire session, set `JOUZU_SANDBOX_NETWORK=off` at launch.

### Limit the proxy to specific hosts

Set `JOUZU_SANDBOX_HOSTS` alongside `JOUZU_SANDBOX_NETWORK=public-443` to restrict the host names or public IPv4 addresses the proxy accepts. Use a comma-separated list without spaces, ports or wildcards. For example:

```sh
JOUZU_SANDBOX=restricted JOUZU_SANDBOX_NETWORK=public-443 \
  JOUZU_SANDBOX_HOSTS=registry.npmjs.org jz --sandbox-status
```

Check `hosts` in the result. Names match exactly, ignoring case. Subdomains and redirect destinations need their own entries. The proxy rejects other names before DNS lookup and still checks resolved addresses. This limits tunnel destinations, not the requests sent through them. A shared server can serve other sites at the same address. Changing the list changes which saved grants apply.

## Work in a terminal

Run `JOUZU_SANDBOX=inspect jz --model provider/id --interactive` for a line-oriented conversation, or choose `restricted` or `workspace` for edits and commands. Use a terminal for both input and output. The session shows the profile and shell network setting. Enter one prompt per line. Model replies start with `|`.

- `/read once /work/shared/notes.md` requests a read grant. Choose `once`, `session`, `project` or `global` as described below. Jouzu reads the file locally and shows its revision digest. Check the path and scope, then type the displayed code to confirm. If the text no longer matches that revision, Jouzu refuses the grant. Review the file and run `/read` again. Leave the line blank to cancel. The command does not send the path to the model or retry an earlier request. Name the file in your next prompt.
- `/grants` lists grants. `/revoke ID` removes a grant. Revocation cannot remove information already in the conversation.
- `/exit` closes the session. Ctrl+C interrupts the request and closes the session. Review persistent edits before retrying.

## Send text prompts over RPC

Start `JOUZU_SANDBOX=inspect jz --model provider/id --mode rpc` or use `restricted` or `workspace` with the same arguments. Send one JSON object per line on standard input. For example:

```json
{"type":"prompt","id":"one","message":"Explain the README."}
```

The sandbox accepts `prompt` with a text `message`, `get_state`, `get_messages` and `abort`. Each accepts an optional string `id`. Other commands and extra fields are rejected. Choose permissions at launch. The process keeps one in-memory conversation and the same tools and permissions across prompts. Wait for `agent_settled` before the next prompt. Closing input finishes the current request and exits.

Standard output contains JSON responses, agent start, end and settled events, completed messages and tool start and end events. A successful prompt response reports acceptance, not completion. Treat output as sensitive: messages and tool results can include file contents.

## Connect an ACP editor

Launch `JOUZU_SANDBOX=inspect jz --model provider/id acp` from the project root. Use `restricted` or `workspace` to allow project edits and sandboxed commands. Set the editor's `session/new` working directory to that same absolute, canonical path. Each session starts a fresh in-memory RPC process that checks the project identity and sandbox settings against the launch policy.

The editor can send text prompts, cancel a turn and close a session. The model is fixed at launch. Sessions cannot list or load saved history, add working directories or MCP servers, or approve additional permissions. Use saved file grants for extra reads. Only connect a trusted editor: it receives messages and tool results and can request any operation allowed by the selected profile.

## Grant one additional file

Use an absolute path without links. The parent must qualify as an inspection root: use a separate project or shared directory, not your home directory or a directory containing Jouzu state. A grant covers the exact text revision for `inspect_read` in the selected profile. It does not add the file to the shell copy. Name the path in your prompt. Protected paths remain blocked.

```sh
JOUZU_SANDBOX=inspect jz --sandbox-read once /work/shared/notes.md --model provider/id -p 'Compare /work/shared/notes.md with README.md.'
JOUZU_SANDBOX=inspect jz --sandbox-grant-read project /work/shared/notes.md
JOUZU_SANDBOX=inspect jz --sandbox-status
JOUZU_SANDBOX=inspect jz --sandbox-revoke GRANT_ID
```

`once` permits one read within ten minutes. `session` permits repeated reads in the same launch for up to a day. Saved `project` grants bind to this directory identity. `global` grants apply across projects. Both saved scopes expire after 30 days. Changing the network mode or directory exclusions makes saved grants inactive. `--sandbox-status` shows `active: false` for these grants. Restore the original settings or grant access under the new settings. The file contents must still match the approved revision. Use the returned `id` to revoke a saved grant. Select the profile that issued it and, for a project grant, run the command in the original project directory. `--sandbox-revoke` works even if the restricted command backend or shared directory is unavailable. Changes apply to subsequent reads; they cannot undo a result already sent. Grant records contain the full file path and content digest in Jouzu's private state directory.

`stateDir/sandbox/audit` stores local receipts for mediated tools, read grants and revocations, retaining approximately 500 records by count. Pending receipts can exceed that count for up to 24 hours after the operation starts. Cleanup runs when a new operation starts. Receipts contain timestamps, session and policy identifiers, action name, decision source, outcome and digests. A grant ID links creation, use and revocation, including reads used to prepare replacements and edits. An `operationId` links a tool call to its approval requests. `interactive: true` means the operation requested a local decision. Check the outcome to see whether it succeeded. Revocation still removes access if Jouzu cannot write its receipt. Some failures include a reason code or command exit status. Receipts omit raw paths, prompts, commands and outputs. Digests can reveal guesses about short inputs. A pending receipt means the outcome is unknown. Inspect the workspace before retrying. These records do not track individual system calls or provider traffic.

Leave `JOUZU_SANDBOX` unset for ordinary launches. `JOUZU_SANDBOX=off` explicitly selects ordinary execution without these restrictions.
