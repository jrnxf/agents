# The shell records of a sandboxed thread

Status: not built. A follow-up of issue 21 (PR 642).

The deny rule of issue 21 closes the data folder to each write of the agent, and the Bash sandbox applies it to the shell too. The script of `CLAUDE_CODE_SHELL` runs inside that sandboxed shell and writes the record of the shell into `<data folder>/shells`. So no sandboxed thread has shell records. Spec: [the runner](../spec.md), sections 5.3 ("Its background shells"), 5.5 and 5.9 ("The data folder stays outside every folder the agent can write"). Code: `shellWrapper` and `trustRecords` in `runner/drivers/claude/process.ts`, and the end of a group in the thread host (issue 06).

Severity: medium. A background job that outlives its shell, such as `sleep 300 &`, runs on after a stop, a cancel, a thread delete or a restart. It stays in the sandbox, so it can only read, use the network and use a CPU as the sandbox lets it. Before PR 642, a thread with a normal place folder already had no records. PR 642 adds the threads in the home folder and in a folder above the data folder.

## What

1. The runner listens on a unix socket of its own for the records, for example `<data folder>/shells/records.sock`, made by the runner with mode 0600.
2. The script of `CLAUDE_CODE_SHELL` connects to the socket and sends the record. It writes no file.
3. The runner takes who the caller is from the kernel, never from the message:
   - It reads `LOCAL_PEERTOKEN` on macOS: an audit token, which holds the pid and a pid version of the caller. A pid alone is not enough, because the kernel can give the same pid to a new process after the caller ends.
   - No public call gives the pid version of a pid that the runner reads later, such as a parent. So the runner notes the time of the accept, reads the start time of each pid that it uses, and refuses the record when that pid started after the accept: the pid then belongs to a new process.
   - It finds the Claude Code process, which is the key of the record folder, from the kernel too. The caller is not the shell: it is the client that the script starts (for example `nc -U`), and its parent is the shell. So the runner walks up the parents from the caller to the nearest Claude Code process of this thread. Never from the message and never from `$PPID`, which the agent can set.
   - It reads the session and the group of the shell, and the start time of the session leader, itself.
   - It accepts the record only if the caller descends from the Claude Code process of this thread and started after it. So the agent cannot forge a record for a process that is not its own shell, or for the shell of another thread.
4. The driver passes the socket file in `sandbox.network.allowUnixSockets` of the flag settings, next to the deny rule. On macOS this entry becomes a `(subpath ...)` rule for both `network-bind` and `network-outbound`. So the entry must name the socket file, never a folder: a folder opens each socket under it, the control socket of the runner too. The sandbox closes the unix sockets only while it restricts the network. A thread whose network is open (an `(allow network*)` rule) or whose settings turn on `allowAllUnixSockets` reaches the control socket today, with or without this entry.
5. On Linux, Claude Code ignores `allowUnixSockets` (the SDK types: "Ignored on Linux (seccomp cannot filter by path)"), so this design does not work there. Linux needs another design (for example a socket that the runner passes into the sandbox as an open file). Until then, a sandboxed thread on Linux has no shell records.
6. The record server is new attack surface, because any sandboxed shell can reach it. It caps the size of a message, sets a read timeout and caps the open connections. Each limit is in the acceptance check.
7. Check in a live sandboxed run that the deny rule on the data folder does not block the connect, and that the record lands.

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
- A record from a process that does not descend from the Claude Code process of this thread, or that started before it, is refused.
- A record is refused when a pid that the runner reads started after the accept.
- A record sent through a client process (`nc -U`) names the shell above it, and the record folder of the nearest Claude Code process of the thread.
- The sandbox settings name only the socket file in `allowUnixSockets`, never a folder. The control socket of the runner stays closed to a sandboxed shell.
- A message over the size cap is refused, a connection that sends nothing ends at the read timeout, and a connection over the cap is refused. None of these stops the server.

## Tests

1. "a record names the pid that the kernel gives, not the pid in the message" (the record server, with a real socket).
2. "the record server refuses a message over the cap and ends an idle connection" (the record server, with a real socket).

## Dependencies

Issue 06 (the shell records). Issue 21 (PR 642) opened the gap for the home folder.
