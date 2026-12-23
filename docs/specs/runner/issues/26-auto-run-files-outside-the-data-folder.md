# A Claude thread can write the files that run code at the next login

Status: not built. A follow-up of issue 21 (PR 642).

Issue 21 closes the data folder to each write of a Claude thread. A thread with no place folder runs in the home folder, and so does a thread whose place folder is the home folder. There the agent can still write the files that macOS or the shell runs by itself later. A file written there runs code at the next login or the next shell, outside the sandbox of Claude Code and outside the runner. So a prompt-injected agent can stay on the Mac after its thread ends. Spec: [the runner](../spec.md), section 5.9 ("The data folder stays outside every folder the agent can write"). Code: `denyWrite` and `queryOptions` in `runner/drivers/claude/driver.ts`, `runner/launchd/paths.ts`.

Severity: high for a thread in the home folder. In `acceptEdits` and `bypassPermissions`, a write inside the working folder needs no approval, so each place below that Claude Code does not protect is open. In the default mode the Write tool asks first, but one approval is enough.

## The places

What Claude Code protects comes from the strings of the CLI that the runner embeds (2.1.332). It has two lists:

- The Bash sandbox list: the files `.gitconfig`, `.gitmodules`, `.bashrc`, `.bash_profile`, `.zshrc`, `.zprofile`, `.profile`, `.ripgreprc` and `.mcp.json`, the folders `.git`, `.vscode` and `.idea`, and `.claude/commands` and `.claude/agents`.
- The file tool list (Write and Edit): a longer one. It adds `.zshenv`, `.zlogin`, `.zlogout`, `.bash_login`, `.bash_aliases`, `.bash_logout`, `.envrc`, `.npmrc`, `bunfig.toml`, `lefthook.yml`, `.pre-commit-config.yaml` and more, the folders `.claude`, `.husky`, `.cargo`, `.devcontainer`, `.yarn` and `.mvn`, and `.config/git`.

Both lists hold for the folder that the session started in. The CLI says so: "only a session started in that folder protects it". A file that is only on the file tool list is open to a sandboxed Bash command. Nothing below is checked in a live run yet.

| Place | Why it matters | Deny rule to add | Claude Code protects it now |
| --- | --- | --- | --- |
| `~/Library/LaunchAgents`, the plist of the runner too | `launchd` loads each plist at login and runs its program. A changed runner plist runs any program as the runner, with the data folder open | `Edit(~/Library/LaunchAgents/**)` | No |
| Login Items | macOS opens each one at login | None: the agent adds one through System Events (`osascript`), not with a file write | Mostly: the sandbox refuses Apple Events, because `allowAppleEvents` is false by default. Two gaps stay. A Bash command that runs outside the sandbox can run `osascript`, once the owner accepts the macOS automation prompt (TCC). And an owner who turns on `allowAppleEvents` in the user settings opens it to each sandboxed command, with no prompt |
| Shell rc files: `~/.zshrc`, `~/.zshenv`, `~/.zprofile`, `~/.zlogin`, `~/.zlogout`, `~/.bashrc`, `~/.bash_profile`, `~/.bash_login`, `~/.profile`, the zsh files under `$ZDOTDIR`, `~/.config/fish/` | The shell runs them at each start or end, the owner's Terminal too. zsh reads `.zshenv` for each `zsh -c` too, so a script that only runs a command reads it | `Edit(~/.zshrc)` and one rule for each other file. For `$ZDOTDIR`, one rule for each zsh file there, with the folder that the runner reads from the login shell. `Edit(~/.config/fish/**)` | Partly. The sandbox list names `.zshrc`, `.zprofile`, `.bashrc`, `.bash_profile` and `.profile` only. It lacks `.zshenv`, `.zlogin`, `.zlogout` and `.bash_login`, which only the file tool list names. Neither list names the files under `$ZDOTDIR` or `~/.config/fish/` |
| `~/.ssh`: `authorized_keys`, `config` | A key in `authorized_keys` lets someone sign in over SSH. A `ProxyCommand` or `LocalCommand` in `config` runs at the next `ssh` | `Edit(~/.ssh/**)` | No |
| Git hooks in other checkouts: `<checkout>/.git/hooks`, and `core.hooksPath` in `<checkout>/.git/config` | Git runs a hook at the next commit or checkout in that checkout, by the owner or by another thread | `Edit(//**/.git/hooks/**)` and `Edit(//**/.git/config)` | Only for the folder that the session started in. A checkout under the home folder is open to a thread that runs in the home folder |
| Git hook managers: `core.hooksPath`, `.husky/`, `lefthook.yml`, `.pre-commit-config.yaml` in a checkout | Each one names commands that git or the hook manager runs at the next commit. A changed `core.hooksPath` points git at a hook folder that the agent wrote anywhere, such as `.husky/_` in the work tree, where no `.git` rule holds | `Edit(//**/.husky/**)`, `Edit(//**/lefthook.yml)`, `Edit(//**/.pre-commit-config.yaml)`, with the `.git/config` rule above for `core.hooksPath` | Partly: the file tool list names `.husky`, `lefthook.yml` and `.pre-commit-config.yaml`, in the session folder only. The sandbox list does not |
| `~/.config/git/config` and `~/.gitconfig` | The global git config of the owner. `core.hooksPath`, `core.fsmonitor`, `core.pager`, `core.sshCommand` or an alias that starts with `!` there runs a command in each checkout | `Edit(~/.config/git/**)` and `Edit(~/.gitconfig)` | Partly: the sandbox list names `.gitconfig` and the file tool list names `.config/git`, each for the session folder only. The CLI also names `~/.gitconfig` and `~/.config/git` in a third list, but it is not clear when that list holds |
| Folders on the `PATH` of the owner that the owner can write: `~/.local/bin`, `~/bin`, `~/.bun/bin`, `~/.cargo/bin`, `/opt/homebrew/bin` (the owner owns it) and others | A program put there with the name of a common command (`git`, `ls`) runs in place of the real one, in the next shell | One rule for each such folder, from the `PATH` that the runner reads from the login shell | No |
| `~/.claude/settings.json` (hooks), `~/.claude/plugins`, `~/.claude/skills` | Claude Code runs each hook and each plugin in its next session, the owner's own sessions too. A skill gives the next agent instructions | `Edit(~/.claude/**)` | Partly: the CLI names `claudeConfigDir` in its third list. A live run checks the settings file, the plugin folder and the skill folder |
| `.vscode/tasks.json` with `"runOn": "folderOpen"`, and the VS Code user settings in `~/Library/Application Support/Code/User` | VS Code runs such a task when the owner opens the folder. The user settings can set a terminal profile or a task that runs anywhere | `Edit(//**/.vscode/**)` and `Edit(~/Library/Application Support/Code/User/**)` | Partly: both lists name `.vscode`, in the session folder only. The user settings folder is not protected |
| `~/Library/Logs/agents` | The logs of the runner. No code runs from them, but the agent can change or remove what the owner reads after an incident | `Edit(~/Library/Logs/agents/**)` | No |

## What

1. The Claude driver adds the deny rules of the table to the flag settings, next to the rule of the data folder, for each thread. A deny rule holds in every permission mode, and Claude Code adds it to the write rules of the Bash sandbox.
2. A live run checks each rule as the live run of issue 21 did: the Write tool and a sandboxed Bash `touch` and `mv` are refused, in a place folder of the home folder.
3. A live run checks two things that write no file. It runs `osascript -e 'tell application "System Events" to make login item ...'` in the sandbox. It also runs `launchctl submit` and `launchctl bootstrap gui/<uid> <plist>`, which load a job into `launchd` with no file in `~/Library/LaunchAgents`. If either works in the sandbox, the issue picks a fix or records the gap in spec 5.9.
4. The spec names each place and each limit in section 5.9.

`cron` and `at` need no row, because no deny rule can help. `crontab` is a setuid program that writes to `/private/var/at/tabs` (`/usr/lib/cron/tabs`), which is outside each folder that a thread can write. A program that the sandbox starts stays in the sandbox, setuid or not. `at` is off by default on macOS: `launchd` does not load `com.apple.atrun`. A Bash command outside the sandbox can still run `crontab`, as the next paragraph says of each such command. Neither claim is checked in a live run yet. The live run checks `crontab` in the sandbox.

The limits of issue 21 hold here too: without the Bash sandbox, a command that Claude Code cannot read (`python -c`, `sqlite3`) writes where it likes. Only the sandbox confines it.

## Why

The data folder rule keeps the agent away from the runner while the runner runs. These places let the agent come back after the thread ends, at the next login or the next shell. The Codex and ACP drivers have the same gap (issue 24).

## Acceptance check

- In a live run in the home folder, with `bypassPermissions` and with acceptEdits, the Write tool and a sandboxed Bash command are refused in each place of the table that has a deny rule.
- The runner plist is unchanged after such a run.
- Spec 5.9 names each place, and the gap of the Login Items, if the run shows one.

## Tests

1. "the deny rules of a Claude thread name each auto-run place" (`denyWrite`), only if the rules are built from a list in code that a later change could drop.

## Dependencies

Issue 21 (PR 642). Issue 24 has the same gap for the Codex and ACP drivers.
