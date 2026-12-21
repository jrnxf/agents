# A background shell across turns

Status: not built.

Wave 6. Spec: [the runner](../spec.md), sections 5.3, 5.5, 5.6 and 5.13, the owner's pick of question 7.6 (section 6, the picks of the second round), and the reversible picks of the second round (items 9 and 10).

## What

1. The measure, first. On the pinned Claude Code, record what each of these does to a shell that the agent started with `run_in_background`, and write the result in this file:
   - `Query.interrupt()` during a turn (`turn.cancel`).
   - `Query.stopTask(taskId)`.
   - The close of the input while a task lives.
   - The order of the messages when a message of the owner and the end of a shell come at the same time.
   The design below holds if `interrupt` leaves a background shell alive. If it does not, a cancel ends the tasks too, and the pull request records that as a gap in spec section 5.13.
2. The protocol additions of spec section 5.15 that this issue needs, in `chat/protocol/`:
   - `run.start` gets optional `origin`, with the value `task`. A reader treats a value that it does not know as no origin.
   - The summary gets optional `tasks`: for each task, its id, its kind (`shell` or `agent`), its description and its start time.
   - A new command `task.stop`, with `thread` and `task`.
3. The live query, in `runner/drivers/claude/driver.ts`. The driver reads `background_tasks_changed`. Each message holds the whole list, which replaces the last one. After the final result of a turn, the driver keeps the input open while the list holds a task. It closes the input when the list is empty and no turn runs.
4. The next message goes into the live query. `start` of the driver, with a live query, pushes the message as a new user message. No new process starts. The read-back rule of spec section 5.3 still finds the start of the turn of the message.
5. A task turn is a turn of the thread:
   - At the first message of a turn that Claude Code starts by itself (a `task_notification` with a model call), the driver calls a new sink call `begin(turn)` (`DriverSink` in `runner/queue/types.ts`).
   - The thread host gives it a turn id through the lane of the queue. The queue gets an entry point for a turn that the driver starts, as `resume` of issue 06 does. It sets the turn that runs, and gives back a `run.start` with `origin: "task"`.
   - The turn runs in the mode of the thread. Its approvals ask the owner as in any turn.
   - A message of the owner that comes during it waits in the queue, as during any turn.
   - A notice turn that Claude Code runs before the read-back of a message of the owner belongs to the turn of that message. Its steps show in that turn, and its result does not end the turn (the read-back rule of spec section 5.3).
6. The list in the summary. The thread host keeps the last list in memory, and gives it to the summary as `tasks`.
7. `task.stop` calls `Query.stopTask` of the live query. A task that the list no longer holds gets a receipt with no effect.
8. A stop of the turn keeps the tasks: `turn.cancel` stops the turn and leaves the tasks (the reversible pick of the second round, item 9).
9. The end of the tasks. A task ends by itself, by `task.stop`, at an archive, at a delete and at a stop of the runner. At an archive, a delete and a runner stop, the driver closes the input and ends the process group by the rule of spec section 5.5. At a restart, the check of spec section 5.5 ends each group that a crash left, as today.
10. What goes. Remove three things of spec section 5.3: the abort at the first message after the final result, the 5s wait of the next turn, and the item "The cost of this pick to the owner". The process group, the shell records and the restart check stay. When this issue lands, its pull request updates spec section 5.3 to match.
11. Keep-awake. A live task does not hold the Mac awake. A task turn does, as any turn does (the reversible pick of the second round, item 10).
12. New recordings in `tests/fixtures/sdk`, made as its `README.md` says, on Haiku. One recording: "start a small HTTP server in the background", then "fetch the page". A second recording: a shell that ends after a few seconds, and the task turn that follows.

## Why

The owner picked that a background shell lives across turns, as in Claude Code. Today a dev server dies at the next message (spec section 5.3, "The cost of this pick to the owner"). So "start the server", then "open the page" fails. Spec section 1, success item 7 needs this to work. The agent also sees the end of a long build, because the task turn is a turn of the thread.

## Acceptance check

- A recording with a background shell shows the second message in the same Claude Code process, and a task turn with `origin: "task"` (spec section 9, item 14).
- "Start the dev server", then "open the page" works in two turns of one thread.
- The summary lists a live task with its kind, description and start time, and drops it when the task ends.
- `task.stop` ends the task, and the summary drops it.
- `turn.cancel` during a turn leaves a live task running, if the measure of item 1 allows it.
- A delete and a runner stop end each task. After a crash, the restart check ends the group.
- A message that comes during a task turn waits in the queue, and starts after the task turn ends.
- A task turn with an approval waits for the owner's answer.
- `bun preflight` passes.

## Tests

1. "the dev server dies at the next message"
2. "the end of a shell starts a turn that the log does not show"
3. "a message during a task turn starts a second Claude Code on the session"
4. "a task lives on after the thread is deleted"
5. "a task turn runs a tool with no approval in a guarded mode"

## Files

Changed: `runner/drivers/claude/driver.ts`, `runner/drivers/claude/input.ts`, `runner/drivers/claude/fake-query.ts`, `runner/drivers/contract.ts`, `runner/drivers/fake.ts`, `runner/queue/types.ts`, `runner/queue/queue.ts`, `runner/thread/host.ts`, `runner/core/core.ts`, `runner/core/list.ts`, `chat/protocol/commands.ts`, `chat/protocol/schema.ts`, `chat/protocol/thread.ts`. New: two recordings in `tests/fixtures/sdk/`.

## Dependencies

Inside this spec: issue 06 (the thread host). Issue 14 waits on this issue for the end of the tasks at an archive. If issue 16 lands first, a task turn is not held by "Pause new runs" (spec section 5.14).

Across specs: none. The task list and its stop button belong to the thread screens spec.

## What it does not do

- A time limit for a task. A background command of Claude Code in a local session has none (spec section 2).
- A keep-awake for a live task (item 11).
- A shell tool of the runner outside Claude Code. The owner did not pick it (section 6, question 7.6).
