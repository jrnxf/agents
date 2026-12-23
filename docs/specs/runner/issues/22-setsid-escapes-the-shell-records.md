# A process that calls setsid() escapes the shell records

Status: built in PR 665. A follow-up of issue 20 (PR 582).

The live check of issue 20 found a background process that outlives its turn, a cancel and a thread delete. Spec: [the runner](../spec.md), sections 5.3 ("Its background shells") and 5.5. Code: the shell script of `CLAUDE_CODE_SHELL` in the Claude driver, and the end of a process group in the thread host (issue 06).

Severity: medium. The process stays in the sandbox: its write in the thread folder after the turn gave "Operation not permitted". It can still read what the sandbox lets it read, use the network that the sandbox lets it use, and keep a CPU busy.

## What

1. In sandboxed Bash, `perl -MPOSIX -e 'POSIX::setsid(); exec ...'` started a process that wrote a line each second for about 50s after the turn ended and Claude Code exited. Its parent was pid 1, in a session and a group of its own. A plain `nohup ... &` left no trace.
2. The shell records find the group of each shell and the processes under it. A process in a new session whose parent is pid 1 is in neither, so the end of a turn, a cancel and a thread delete miss it.
3. Linux: a PID namespace contains it. Check whether the Claude Code sandbox (bubblewrap) starts the agent in a PID namespace of its own. If not, the runner can start Claude Code in one, and the end of the namespace ends every process in it.
4. macOS: no simple fix is known. Options to weigh: a mark that the process keeps across `setsid()` (the kernel hides the environment of an Apple binary, see issue 06), a walk of every process of the owner that started inside the span of the agent, or an audit of each exec through Endpoint Security (needs an entitlement). Write down the pick and its cost before any code.

## Why

The cleanup of issue 06 promises that no process of the agent runs after its turn ends, a cancel or a delete. This process breaks that promise.

## Acceptance check

- On Linux, a process that calls `setsid()` in sandboxed Bash is gone at the end of the turn.
- On macOS, the pull request holds the pick of item 4, or says that the owner accepted the gap.

## Tests

1. "a background process that calls setsid ends with its turn" (Linux, at the level of the driver with a real shell).

## Dependencies

Issue 06 (the shell records). Issue 20 (PR 582) found it.
