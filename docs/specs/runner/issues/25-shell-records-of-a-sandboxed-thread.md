# The shell records of a sandboxed thread

Status: not built. A follow-up of issue 21 (PR 642).

The deny rule of issue 21 closes the data folder to each write of the agent, and the Bash sandbox applies it to the shell too. The script of `CLAUDE_CODE_SHELL` runs inside that sandboxed shell and writes the record of the shell into `<data folder>/shells`. So no sandboxed thread has shell records. Spec: [the runner](../spec.md), sections 5.3 ("Its background shells"), 5.5 and 5.9 ("The data folder stays outside every folder the agent can write"). Code: `shellWrapper` and `trustRecords` in `runner/drivers/claude/process.ts`, and the end of a group in the thread host (issue 06).

Severity: medium. A background job that outlives its shell, such as `sleep 300 &`, runs on after a stop, a cancel, a thread delete or a restart. It stays in the sandbox, so it can only read, use the network and use a CPU as the sandbox lets it. Before PR 642, a thread with a normal place folder already had no records. PR 642 adds the threads in the home folder and in a folder above the data folder.

## What

1. The runner listens on a unix socket of its own for the records, for example `<data folder>/shells/records.sock`, made by the runner with mode 0600.
2. The script of `CLAUDE_CODE_SHELL` connects to the socket and sends the record. It writes no file.
3. The runner takes the pid of the caller from the kernel, not from the message: `getsockopt` with `LOCAL_PEERPID` on macOS, `SO_PEERCRED` on Linux. It reads the session, the group and the start time of that pid itself. So the agent cannot forge a record for a process that is not its own shell.
4. The driver passes that one path in `sandbox.network.allowUnixSockets` of the flag settings, next to the deny rule. No other path.
5. Check in a live sandboxed run that the deny rule on the data folder does not block the connect, and that the record lands.

Do not carve `shells/` out of the deny rule:

- A deny rule wins over an allow rule in Claude Code, so an allow for `shells/` does not open it.
- A writable `shells/` lets the agent write any record it likes, so the runner would end the processes that the agent names.
- `shells/bin/` holds the script itself, which runs outside the sandbox as the shell of Claude Code. A writable `shells/` lets the agent change it.

## Why

The cleanup of issue 06 promises that no process of the agent runs after its turn ends, a cancel or a delete. A sandboxed thread breaks that promise today.

Why not now: the socket adds one allow rule to the sandbox, which widens what the agent can reach. The coordinator kept PR 642 to the deny rule and left this for the owner to plan.

## Acceptance check

- In a live sandboxed run, a background job of a thread in the home folder ends with the group of the thread.
- A record that names a pid other than the caller is refused.
- The sandbox settings name only the socket path in `allowUnixSockets`.

## Tests

1. "a record names the pid that the kernel gives, not the pid in the message" (the record server, with a real socket).

## Dependencies

Issue 06 (the shell records). Issue 21 (PR 642) opened the gap for the home folder.
