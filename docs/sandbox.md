# Limit what the agent can change

The sandbox is an **opt-in preview**. It helps prevent accidental changes outside the folder where you start Jouzu. The agent works on your actual files. Edits, build outputs and Git operations persist across commands.

The agent can read most files on your computer and use the network. By default, it asks before changing files outside the writable locations below or reading recognized private keys and saved passwords. Jouzu checks known locations and filenames, not file contents. A secret in a project file such as `.env` can reach the model provider.

```sh
JOUZU_SANDBOX=project jz
```

In Windows PowerShell, run `$env:JOUZU_SANDBOX = 'project'` and then `jz`. Leave `JOUZU_SANDBOX` unset, or set it to `off`, for a session without limits.

On Linux, install the `bubblewrap` package first. macOS needs nothing extra. If the sandbox cannot start, Jouzu says why and does not open a session.

**On Windows, only the agent's file tools follow these rules.** Foreground and background commands run with your own access, even in `deny` and unattended sessions. The interactive interface shows a warning at startup.

## What the agent can do

| Place | Without asking |
| --- | --- |
| The folder you started in, including `.git`, `AGENTS.md` and `.env` | Read and change |
| The repository's Git data, when you start in a linked worktree or a subfolder | Read and change |
| Temporary folders, and package caches such as `~/.cache`, `~/.npm` and `~/.cargo/registry` | Read and change |
| Everything else | Read |
| The internet and local servers | Use |

The agent asks before it:

- changes a file anywhere else; or
- reads a private SSH or GPG key, a keychain, logins and cookies saved in a browser, or the logins saved in Jouzu.

**The agent can use your command-line logins**, such as GitHub CLI, AWS, Google Cloud, Azure, Kubernetes, npm and saved Git credentials. Otherwise it could not open a pull request or deploy. Environment variables, including API keys you have set, are passed to commands as usual.

Skills, extensions, MCP servers, child agents, background tasks and saved sessions work as they do without the sandbox. Commands you type yourself with `!` are not limited.

## Answer a question

Choose an answer with the arrow keys and press Enter, or press Esc to deny. If you had an unsent message, press an arrow key first, so that Jouzu does not take your Enter as approval.

| Answer | What it allows |
| --- | --- |
| Allow once | This file request, or one run of the displayed foreground command during the current agent response. Background jobs cannot use this approval |
| Allow this folder until Jouzu closes | The folder and everything in it |
| Always allow this folder in this project | The same, saved for later sessions in this project |
| Allow another folder… | A folder you type, until Jouzu closes |
| Allow everything until Jouzu closes | Everything, including private keys and saved passwords |
| Deny | Nothing. You can add a note that tells the agent what to do instead |

With a folder answer selected, press ← for the parent folder and → to go back. For an edit, the question shows removed lines with `-` and added lines with `+`. Page Up and Page Down scroll. If a change is too large to preview, check the path and operation before approving. Approving a new folder for a command creates that folder.

Access you give applies to the agent's file tools and to its commands.

A permission error can also come from the operating system or a remote service. Check which step failed and whether it already changed anything before retrying. In an interactive `ask` session, the agent can request access for a specific command.

## Choose how often it asks

Type `/mode`, or name the mode, for example `/mode auto`. The status line shows the current mode.

| Mode | When the agent needs more access |
| --- | --- |
| `ask` (default) | It asks you |
| `auto` | It gets access without asking. Commands run without limits |
| `deny` | It is refused at once and continues without you. Folders you saved still work |

Jouzu remembers `ask` and `deny` for the project. `auto` ends when you close Jouzu. A highlighted message at startup says when a saved mode or saved folder applies.

To choose a mode for one launch, set `JOUZU_SANDBOX_APPROVAL`:

```sh
JOUZU_SANDBOX=project JOUZU_SANDBOX_APPROVAL=auto jz
```

`/permissions` lists the access you allowed. Select an entry to remove it. Other open sessions keep their own copy of the permissions until restarted.

## Run without someone to ask

Print, RPC, editor (ACP) and child-agent sessions cannot show a question. They follow the same rules and the folders you saved, and refuse other requests at once. The agent is told why and can finish the rest of its work.

```sh
JOUZU_SANDBOX=project jz -p 'Fix the failing test'
```

For unattended work across projects, approve the other folder in an interactive session first. Choose **Always allow this folder in this project**, then launch from the same project with `JOUZU_SANDBOX_APPROVAL=deny`. Saved folders still work. The agent cannot request more access during the run.

A child agent starts with the access its parent has at that moment. One-time command approvals stay with the requesting agent.

## What it does not stop

The sandbox limits direct file operations. It does not isolate your computer from untrusted code or prevent remote changes.

- A command can ask another program on your computer to act for it, for example Docker, tmux or a desktop service.
- Files the agent writes can run later outside the sandbox. Examples are package scripts, build files, Git hooks and Git configuration.
- The agent can read your private files and command-line logins and use the internet, so it can send them somewhere. What it reads can also go to the model provider.
- Extensions and MCP servers run with your own access.

Use a container or virtual machine for code you do not trust.

## Fix problems

**`The sandbox needs /usr/bin/bwrap`**: install the `bubblewrap` package.

**`The sandbox could not start`** on Ubuntu 24.04 or later usually means that the system blocks unprivileged user namespaces, which Bubblewrap needs. Ubuntu's [AppArmor page](https://documentation.ubuntu.com/security/security-features/privilege-restriction/apparmor/) describes the restriction: an AppArmor profile must allow the program.

**A program asks for `sudo`**: it cannot become root in the sandbox. Run it yourself with `!`.

**Jouzu inside a container**: many containers do not allow Bubblewrap. The container is already a boundary, so leave `JOUZU_SANDBOX` off there.
