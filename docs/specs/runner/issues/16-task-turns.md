# A background shell across turns: the task turn and its stop

Status: built in PR 600. The picks of the build are below.

Wave 7. Spec: [the runner](../spec.md), sections 5.13 and 5.15, and the owner's pick of question 7.6 (section 6, the picks of the second round).

## What

1. The protocol additions of spec section 5.15 that this issue needs, in `chat/protocol/`:
   - `run.start` gets optional `origin`, with the value `task`. A reader treats a value that it does not know as no origin.
   - The summary gets optional `tasks`: for each task, its id, its kind (`shell` or `agent`), its description and its start time.
   - A new command `task.stop`, with `thread` and `task`.
2. A task turn is a turn of the thread:
   - At the first message of a turn that Claude Code starts by itself (a `task_notification` with a model call), the driver calls a new sink call `begin(turn)` (`DriverSink` in `runner/queue/types.ts`). The interrupt of issue 15, item 5, goes.
   - The thread host gives it a turn id through the lane of the queue. The queue gets an entry point for a turn that the driver starts, as `resume` of issue 06 does. It sets the turn that runs, and gives back a `run.start` with `origin: "task"`.
   - The turn runs in the mode of the thread. Its approvals ask the owner as in any turn.
   - A message of the owner that comes during it waits in the queue, as during any turn.
   - A notice turn that Claude Code runs before the read-back of a message of the owner belongs to the turn of that message. Its steps show in that turn, and its result does not end the turn (the read-back rule of spec section 5.3).
   - If this issue turns `perTaskStopAffordance` on (issue 15 leaves it off), a cancel of a turn must stop each background subagent and workflow of that turn with `Query.stopTask`. Else the subagent runs on with no turn of the thread, in the mode that it started in (the review of PR 561).
3. The list in the summary. The thread host gives the last list of the driver (issue 15, item 3) to the summary as `tasks`.
4. `task.stop` calls `Query.stopTask` of the live query. A task that the list no longer holds gets a receipt with no effect.
5. A new recording in `tests/fixtures/sdk`, made as its `README.md` says, on Haiku: a shell that ends after a few seconds, and the task turn that follows.

## The picks of the build

Each pick is reversible.

- The task turn starts at the first model call, not at the `init`. A turn with no model call then shows no empty turn.
- The driver makes the turn id, and `begin` answers whether the queue took the turn. The messages of the turn wait in the driver until then, so no step comes before the `run.start`.
- A message of the owner that the queue started first takes the messages of a task turn that waits (the read-back rule). The other choice, a refusal of the message, would lose it.
- The kind map: `local_agent` and `local_workflow` are `agent`, each other type is `shell`. The driver records the start time when it first sees a task: the SDK gives none.
- `perTaskStopAffordance` stays off, so a cancel still ends a background subagent.
- An option change (`option.set`) reaches the live query at once, also during a turn of the owner. Claude Code takes a mode change during a turn too. A change that needs a new process, or that Claude Code refuses, ends the live query only when no turn of the owner runs. Else the next message of the owner starts the new process.
- A task turn checks the options and the folder of the copies before it begins, as a message of the owner does. When the live query cannot take them, the task turn ends the live query with its tasks, and never shows.
- `task.stop` runs outside the lane of the thread, because it changes no state of the thread. So a slow stop does not hold the commands after it.
- `task.stop` writes no log entry. The choice of a small entry is open in [thread screens issue 13](../../thread-screens/issues/13-task-turns-and-task-list.md).

## Why

With issue 15, a shell lives across turns, but the agent does not react to its end. Claude Code reacts to the end of a shell. With this issue, the agent sees the end of a long build, because the task turn is a turn of the thread. The owner also gets a list of the live tasks and a stop for each one.

## Acceptance check

- The new recording shows a task turn with `origin: "task"` (spec section 9, item 14).
- The summary lists a live task with its kind, description and start time, and drops it when the task ends.
- `task.stop` ends the task, and the summary drops it.
- A message that comes during a task turn waits in the queue, and starts after the task turn ends.
- A task turn with an approval waits for the owner's answer.
- `bun preflight` passes.

## Tests

1. "the end of a shell starts a turn that the log does not show"
2. "a message during a task turn runs at the same time as it"
3. "a task turn runs a tool with no approval in a guarded mode"
4. "a stop of one task stops the whole thread"
5. "a task turn runs in the mode that the owner left"
6. "a task turn runs with a link in place of the copies folder"
7. "a task turn during a turn of the owner runs beside it"
8. "a link in place of the copies folder during an option change joins the live query"

## Files

Changed: `runner/drivers/claude/driver.ts`, `runner/drivers/contract.ts`, `runner/drivers/fake.ts`, `runner/queue/types.ts`, `runner/queue/queue.ts`, `runner/thread/host.ts`, `runner/core/core.ts`, `runner/core/list.ts`, `chat/protocol/commands.ts`, `chat/protocol/schema.ts`, `chat/protocol/thread.ts`. New: one recording in `tests/fixtures/sdk/`.

## Dependencies

Inside this spec: issue 15 (the live query and the list of tasks). If issue 17 lands first, "Pause new runs" does not hold a task turn (spec section 5.14).

Across specs: none. The task list and its stop button belong to [thread screens issue 13](../../thread-screens/issues/13-task-turns-and-task-list.md).

## What it does not do

- A time limit for a task (spec section 2).
- A shell tool of the runner outside Claude Code. The owner did not pick it (section 6, question 7.6).
