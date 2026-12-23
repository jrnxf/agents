# A Claude thread can write the files that run code at the next login

Status: not built. A follow-up of issue 21 (PR 642).

Issue 21 closes the data folder to each write of a Claude thread. A thread with no place folder runs in the home folder, and so does a thread whose place folder is the home folder. There the agent can still write the files that macOS or the shell runs by itself later. A file written there runs code at the next login or the next shell, outside the sandbox of Claude Code and outside the runner. So a prompt-injected agent can stay on the Mac after its thread ends. Spec: [the runner](../spec.md), section 5.9 ("The data folder stays outside every folder the agent can write"). Code: `denyWrite` and `queryOptions` in `runner/drivers/claude/driver.ts`, `runner/launchd/paths.ts`.

Severity: high for a thread in the home folder. In `acceptEdits` and `bypassPermissions`, a write inside the working folder needs no approval, so each place below that Claude Code does not protect is open. In the default mode the Write tool asks first, but one approval is enough.

## The places

What Claude Code protects comes from the strings of the CLI that the runner embeds (2.1.332): a list of protected file names (`.bashrc`, `.bash_profile`, `.zshrc`, `.zprofile`, `.profile`, `.gitconfig`, `.gitmodules`, `.mcp.json` and more) and the `.git/hooks` and `.git/config` of the folder that the session started in. Nothing below is checked in a live run yet.

| Place | Why it matters | Deny rule to add | Claude Code protects it now |
| --- | --- | --- | --- |
| `~/Library/LaunchAgents`, the plist of the runner too | `launchd` loads each plist at login and runs its program. A changed runner plist runs any program as the runner, with the data folder open | `Edit(~/Library/LaunchAgents/**)` | No |
| Login Items | macOS opens each one at login | None: the agent adds one through System Events (`osascript`), not with a file write. The fix is to refuse Apple Events to `System Events` in the sandbox, or to accept the gap and say so | No |
| Shell rc files: `~/.zshrc`, `~/.zshenv`, `~/.zprofile`, `~/.zlogin`, `~/.bashrc`, `~/.bash_profile`, `~/.profile`, `~/.config/fish/` | The shell runs them at each start, the owner's Terminal too | `Edit(~/.zshrc)` and one rule for each other file, and `Edit(~/.config/fish/**)` | Partly: the zsh and bash files are in the list. `~/.config/fish/` is not |
| `~/.ssh`: `authorized_keys`, `config` | A key in `authorized_keys` lets someone sign in over SSH. A `ProxyCommand` or `LocalCommand` in `config` runs at the next `ssh` | `Edit(~/.ssh/**)` | No |
| Git hooks in other checkouts: `<checkout>/.git/hooks`, and `core.hooksPath` in `<checkout>/.git/config` | Git runs a hook at the next commit or checkout in that checkout, by the owner or by another thread | `Edit(//**/.git/hooks/**)` and `Edit(//**/.git/config)` | Only for the folder that the session started in. A checkout under the home folder is open to a thread that runs in the home folder |
| `~/Library/Logs/agents` | The logs of the runner. No code runs from them, but the agent can change or remove what the owner reads after an incident | `Edit(~/Library/Logs/agents/**)` | No |

## What

1. The Claude driver adds the deny rules of the table to the flag settings, next to the rule of the data folder, for each thread. A deny rule holds in every permission mode, and Claude Code adds it to the write rules of the Bash sandbox.
2. A live run checks each rule as the live run of issue 21 did: the Write tool and a sandboxed Bash `touch` and `mv` are refused, in a place folder of the home folder.
3. A live run checks what the sandbox does with `osascript -e 'tell application "System Events" to make login item ...'`. If it works, the issue picks a fix or records the gap in spec 5.9.
4. The spec names each place and each limit in section 5.9.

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
