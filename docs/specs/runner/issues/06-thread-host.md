# The thread host

Status: built in PR 442. The thread host is in `runner/thread/`, and the runner core is in `runner/core/`. The measure and the store lock are below. A follow-up ends the background shells of Claude Code: see "The measure".

Wave 3. Spec: [the runner](../spec.md), sections 4 and 5.4. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.3 and 5.5.

## What

1. These changes of `runner/queue/`:
   - `makeQueue` takes the queued messages, the turn from the restart outcome and the kept receipts. So a queue starts again from the store.
   - At start, the turn of the queue comes from the restart outcome, never from the saved state.
   - A `resume(turn, data, note)` entry point. It runs in the serial lane of the queue, calls `resume` of the driver, and sets the turn that runs. So a `message.send` during a resumed turn goes to the queue.
   - `resume` gives back the first entry of the new turn: a `run.start` that the runner writes, with `resumed` true. Its `model` and `tools` come from the last `run.start` of the log, and its `sessionId` from the `driver` table. The note goes to the driver only. No `user.message` holds it (spec section 5.5).
   - `QueueEvent` in `runner/queue/types.ts` takes `RunStartEvent` too, so `Append` can stage the runner's `run.start`.
   - The doc comment of `Append` in `runner/queue/types.ts`: the append stages an entry and writes nothing. It takes the `seq` from the last `seq` of the lane (spec rule 3).
2. A module in `runner/thread/` that holds one thread, with no socket:
   - `thread.create`: write the thread row and `thread.start`, make the driver of the provider, and send the first message.
   - `message.send`, `queue.remove` and `turn.cancel` go to the queue. The entries, the receipt and the queue change go to the store in one write (spec rule 2).
   - `approval.answer`, `option.set`, `thread.update`, `turn.retry` and `thread.delete` as spec section 5.4 says.
   - `thread.delete` stops the turn, ends the kept process group and rejects each wait for an approval. The store keeps the receipt of the delete in the same transaction, so a retry gets it, also after a restart. A delete whose write fails opens the thread again from the store, as a failed commit does, so a retry of the delete can run.
   - Each event of the driver sink goes to the store, through the same serial lane as the commands (spec rule 3). A delta goes only to the readers.
   - `ended` of the sink: stage the `result` first, then call `ended` of the queue. Commit the `result`, the entries of that step and the new queue state in one write.
   - Each write of a `result` also writes `approval.update` in the state `cancelled` for each pending approval of that turn. It also clears the process group of the turn from the `driver` table.
   - A failed commit stops the thread host. It starts again from the store, as after a crash. First it stops the turn of the driver and ends the kept process group, so two agents never run on one session. The stop of a driver resolves only when the turn has ended and the agent process is gone (`Driver.stop` in `runner/queue/types.ts`). The Claude driver waits for the end of its query and the exit of Claude Code, and kills the group of a process that still runs after a grace time. So a process that the host did not keep yet does not run beside the new host. A job that throws after it staged entries counts as a failed commit, and its entries are dropped.
   - `approval` of the sink: append an `approval` event with an id and the state `pending`.
   - `process` of the sink: read the start time of that process (`proc_pidinfo`, or `ps -o lstart=`). Keep the process group id and the start time in the `driver` table.
   - After each change, the whole state goes to the readers (protocol section 5.3).
   - The attachments of a draft reach the driver (protocol section 5.9). Until then both drivers reject a draft with attachments, and the thread host refuses a command with attachments before the queue sees it. A queued draft that the driver rejects stays at the head of the queue and jams the thread.
   - Measure whether Claude Code ends its own background shells at exit. If it does not, kill the process group at the end of the turn, while the group can still exist.
3. A runner core that opens the store and makes a thread host for each thread. It runs the restart rule on each one (spec rule 6). A restart check that fails (a group that cannot end, or a resume that throws) leaves the thread host stopped: the thread takes no command until the next start of the runner. The host writes one `restart.failed` entry with no turn, and none when the newest entry that is not a `thread.update` is one already. Each output is one write, as spec section 5.5 says:
   - Before any resume, read each process group id and start time in the `driver` table. End the group only when a process with that id runs and its start time matches. Wait until it is gone.
   - `end`: write only the `result`.
   - `resume`: first write the count plus 1 in a write of its own, so a crash inside the resume still counts. Then call `resume` of the queue. Then commit the old `result`, the first entry of the new turn and the queue state in one write.
   - A resume that the driver refuses runs no turn. The `result` gets the subtype `runner_restart_no_session`, and the thread waits for the owner.
   - `wait`: commit the `result`, with the `approval.update` of each pending approval of that turn. The subtype of the `result` gives the reason.
   - It counts the restart recoveries in the `threads` table, and sets the count to 0 when a turn ends with its own `result`.
4. A function that gives the entries after a cursor and then the live frames, for one thread, as the source of a stream. The server that serves it is a later issue: spec question 7.2 is answered (a Unix socket of mode 0600, section 5.7).

## Why

The store, the queue and the driver each work alone. The thread host is where they meet, and where rule 2 and rule 6 of the spec hold. It has no socket, so the answers to spec questions 7.1 and 7.2 do not change it.

## Acceptance check

- With the fake driver, send a message, steer, queue two messages and cancel a turn. The store holds the entries in order with no gap (spec section 9, item 1).
- A runner core stopped in the middle of a turn and started again resumes the turn or waits, as the restart rule says.
- A command sent two times gives one effect and the same receipt, also after a restart.
- `bun preflight` passes.

## Tests

1. "a queued message is lost when the runner restarts"
2. "a command retried after a restart runs a second time"
3. "a driver event of a cancelled turn lands after its run.cancel"
4. "a turn starts before the restart rule decides"
5. "a message sent during a resumed turn starts a second turn"
6. "a crash between the result and the queue end leaves the thread stuck"
7. "a resume after a crash runs two agents on one session"
8. "a leftover process group id that a new process reuses gets killed"
9. "a crash inside a resume does not count toward the limit"
10. "a failed commit leaves two agents on one session"
11. "a failed restart check lets a new turn start"
12. "a queued draft with attachments jams the thread"
13. "a wait after a restart leaves its approval pending"
14. "a thread.delete retried after a restart is refused as unknown"
15. "a failed commit during a resume spawn runs two agents on one session"
16. "a refused resume says the turn goes on"
17. "a job that throws after staging leaks its entries into the next commit"
18. "a failed delete resumes the turn of a thread the owner deletes"
19. "a stopped turn ends while its process still runs" (the Claude driver)

## Dependencies

Issue 02 (the store), issue 03 (the sink type and the fake driver) and issue 04 (the restart rule). PR 436, the fixes of the queue.

## The measure

Claude Code 2.1.322 does not end its own background shells at exit. A Bash call ran `perl -e 'sleep 307' &` in `claude -p`. After Claude Code exited, the `perl` process still ran, with the parent process 1.

Claude Code starts each Bash shell as the leader of a new process group. The `perl` process was in the group of its shell, not in the group of Claude Code. The shell exits at once, so a walk of the process tree from Claude Code does not find the `perl` process either.

The thread host ends the process group of the turn when the turn ends, as item 2 says. That kill does not reach a background shell. To reach it, the driver must know the group of each shell, for example from a mark in the environment of each process that it starts. That change is in the driver, outside this issue.

Follow-up: done in the driver. A mark in the environment does not work on macOS: the kernel hides the environment of an Apple binary such as `/bin/sleep` or `perl`. A walk of the tree misses the job, and the shell leads a new session too, not only a new group. So the driver gives Claude Code a shell script through `CLAUDE_CODE_SHELL` that records the session of each shell (spec section 5.3, "Its background shells"). Measured again with Claude Code 2.1.322 and the real driver: `perl -e 'sleep 363' &` ran on after the turn without the script, and was gone at the end of the turn with it. The review of the follow-up found that the end could kill a process of the owner that took a freed id, after a reboot or a wrap of the ids. The end now skips a start from before the last boot, and counts a process only when it started inside the time of the agent (spec section 5.5). The re-check found that a shell of a Bash call exits at once and frees its id, so an owner process could take that id in the same turn. The script now records the start time of each shell, and a shell id counts only while it is that shell's (spec section 5.5). On Linux, `ps` can give a start 1 second before the wall clock, and two reads of one process can differ by 1 second, so each check of a start allows 1 second (spec section 5.5).

## The store lock

The store opens its file with `PRAGMA locking_mode = EXCLUSIVE` and takes the lock with a write at open. A second runner on the same folder fails at open with `StoreLocked`. The operating system lets the lock go when the process dies, so a crash leaves no stale lock. WAL mode stays on.

The cost: no other process can read the file while the runner runs, also not a `sqlite3` shell for a debug read. The runner reads only through its own connection. A lock file is the other way, and it can go stale after a crash.
