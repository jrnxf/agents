# The shell records of a sandboxed thread

Status: built. The end of a group finds the jobs from outside the sandbox: a scope of systemd on Linux, and the mark on macOS. A follow-up of issue 21 (PR 642).

The deny rule of issue 21 closes the data folder to each write of the agent, and the Bash sandbox applies it to the shell too. The script of `CLAUDE_CODE_SHELL` runs inside that sandboxed shell and writes the record of the shell into `<data folder>/shells`. So no sandboxed thread has shell records. Spec: [the runner](../spec.md), sections 5.3 ("Its background shells"), 5.5 and 5.9 ("The data folder stays outside every folder the agent can write"). Code: `shellWrapper` and `trustRecords` in `runner/drivers/claude/process.ts`, and the end of a group in the thread host (issue 06).

Severity: medium. A background job that outlives its shell, such as `sleep 300 &`, runs on after a stop, a cancel, a thread delete or a restart. It stays in the sandbox, so it can only read, use the network and use a CPU as the sandbox lets it. Before PR 642, a thread with a normal place folder already had no records. PR 642 adds the threads in the home folder and in a folder above the data folder.

## What

The fix ends the jobs from outside the sandbox, and the agent writes nothing:

1. On Linux, the driver starts each Claude Code process in a scope of the user manager of systemd (`runner/system/scope.ts`). It writes the name of the unit to the file `scope` of the record folder, as the runner, before Claude Code runs. The kernel keeps each process of the agent in the cgroup of the scope. The end of a group writes `1` to its `cgroup.kill` first, then ends the group as before. With no cgroup v2 or no user manager, the driver starts Claude Code as before (spec section 5.3, "The cgroup of a thread on Linux").
2. On macOS, the mark of issue 22 already reaches a sandboxed shell. The runner makes the mark, and the script opens it read-only, so the deny rule does not block it. The record write fails, but the end finds the jobs by the mark.
3. The spec names the gap that stays on macOS, word for word: "On macOS no boundary holds every process of a thread: the end finds a job by its group, by the mark on descriptor 9 and by the process tree. So a job that closes its descriptors and also leaves its group, such as a double fork that calls `setsid()` and then `closefrom()`, runs on."

The measure, with a shell that exits at once (the case of issue 06), and three jobs: a plain `&`, a job that calls `setsid()`, and a double fork that calls `setsid()`:

| Way to end the jobs | macOS | Linux |
|---|---|---|
| Walk of the process tree | none of 3 | none of 3 |
| End of the group or the session | none of 3 | none of 3 |
| The mark on descriptor 9, with the data folder closed to writes | 3 of 3 | 3 of 3 |
| `systemd-run --user --scope` and `cgroup.kill` | no such tool | 3 of 3, also with descriptors closed |
| A PID namespace (`bwrap --unshare-pid --die-with-parent`) | no such tool | 3 of 3 |

macOS used `sandbox-exec` with a profile that closes the data folder to writes and allows each read, as the profile of Claude Code does. Linux used kernel 7.0 with cgroup v2. A live run of Claude Code 2.1.322 on macOS, with its Bash sandbox on and the deny rule of the driver, ran the 3 jobs from a script: the write in the record folder got "Operation not permitted", each job had the parent 1 and the mark on descriptor 9, and a stop of the turn ended all 3.

The socket design that this file held before is not built. It added one allow rule to the sandbox, it needed `LOCAL_PEERTOKEN` and a walk of the parents, and it did not work on Linux, where Claude Code ignores `allowUnixSockets`.

Do not carve `shells/` out of the deny rule:

- A deny rule wins over an allow rule in Claude Code, so an allow for `shells/` does not open it.
- A writable `shells/` lets the agent write any record it likes, so the runner would end the processes that the agent names.
- `shells/bin/` holds the script itself, which runs outside the sandbox as the shell of Claude Code. A writable `shells/` lets the agent change it.

## Why

The cleanup of issue 06 promises that no process of the agent runs after its turn ends, a cancel or a delete. Before this fix, a sandboxed thread broke that promise on Linux for a job that closed descriptor 9. Comparable products end a session from outside it: systemd ends a login session by its cgroup, and the host of this repository already runs the intake of a bundle in a scope (`platform/repo/mirror.ts`).

## Acceptance check

- On Linux, a job that closes its descriptors and leaves in a double fork ends with its turn, when a scope can start.
- With no user manager, the driver starts Claude Code with no scope, and the turn runs.
- The runner ends only a cgroup under its own user manager whose last part is the unit, and reads the unit only in the form that the driver writes.
- A live sandboxed run of Claude Code on macOS: a turn that starts the three jobs, then a stop, leaves none of them running. Done with Claude Code 2.1.322.

## Tests

1. "on Linux, a job that closes its descriptors and leaves in a double fork ends with its turn" (`runner/drivers/claude/process.test.ts`). It runs where a scope can start, which CI can: the scope check of `platform/repo/mirror.test.ts` passes there. It fails with the driver of main.

## Follow-ups

1. `runner/system/scope.test.ts` skips unless `$XDG_RUNTIME_DIR/bus` exists, so it skips on the host it describes: a host with no session bus. Only the `bus`-only check needs `bus`. Split the skip, so the `systemd/private` check also runs on a host with no `bus`. Also consider a real `systemd-run --user --scope --quiet --collect true` with the linked folder as `XDG_RUNTIME_DIR`. `probe()` keeps its first answer for the whole process, so today the test checks only the path, not that systemd answers on that socket.

## Dependencies

Issue 06 (the shell records). Issue 22 (the mark). Issue 21 (PR 642) opened the gap for the home folder.

## Owner steps

- A headless Linux host needs linger, so the user manager runs with no login. Step 3 of "The sandbox" in `docs/host.md` already turns it on.
