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
- An option change (`option.set`) reaches the live query at once, also during a turn of the owner, as Claude Code applies `/model` and a mode change in its process. It never ends the live query, so the background tasks of the owner live on. A change that needs a new process waits for the next message of the owner. Until then the live query keeps the stricter mode, and keeps a model or an effort that went back to none (runner spec 5.13).
- A task turn applies the options that the live process can take before it begins. It ends the live query, with its tasks, only when it cannot run safely: a mode that Claude Code refused or did not take in time, or a link in place of the folder of the copies. The turn then never shows.
- An option change between the start of a turn and the start of its query reaches the query before its stream.
- A new query reads the options of the thread when it starts, with no wait between the read and the start. A change between the message and the start then needs no live call, so a live call that Claude Code refuses cannot leave the turn in a looser mode.
- Each change of the options of a live query goes through one chain, in the order of its calls. Each link reads the options of the thread when it runs, not when it was queued. So two changes that overlap cannot leave an older, looser mode, also when a link outlives the grace time.
- The `run.start` of a task turn names the model of the live query, which `begin` passes. The model of the last `run.start` can be older than an option change.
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

Each name says what the test asserts. The bug that it guards follows.

1. "the end of a shell starts a task turn with its own run.start": the log did not show the turn.
2. "a message during a task turn waits in the queue until the task turn ends": the message ran at the same time as the task turn.
3. "a task turn asks the owner for a tool only after the queue takes it": a tool ran with no approval in a guarded mode.
4. "a stop of one task ends that task alone, and the turn runs on" and "a stop of one task stops that task, with no interrupt and no abort": a stop of one task stopped the whole thread.
5. "a task turn takes the mode that the owner set last": the task turn ran in the mode that the owner left.
6. "a link in place of the copies folder ends the live query before a task turn": a task turn ran with the link.
7. "a task that ends during a turn of the owner gives its steps to that turn": the task turn ran beside the turn of the owner.
8. "a turn after an option change starts a new process when a link replaces the copies folder": the turn joined the live query with the link.
9. "an option change keeps the live query and its tasks until the next message": a change that needs a new process ended the tasks of the owner at once.
10. "a mode that Claude Code refuses ends the live query before a task turn": the task turn ran in the mode that the owner left.
11. "a mode change before the query starts runs the turn in the new mode": the turn ran with the options that its start read, and in bypassPermissions after a move to plan when Claude Code refused the live change.
12. "a task turn with a pending change runs in the live query": a pending change that needs a new process, or a model that Claude Code refused, ended the live query and its tasks at a task turn.
13. "option changes that overlap land in the order of the owner": two changes that overlapped left the older, looser mode and model.
14. "the run.start of a task turn names the model of the live query": the log named the model of the last run.start after an option change.
15. "a mode change that hangs lets the next message start a new process": a change that Claude Code never answered held the next message for ever.
16. "a task description that holds the token reaches no client" (in `runner/mcp/redact.test.ts`): the task list of the summary sent the token of the thread.

Test 12 also checks that a mode change lands after a model that Claude Code refused, so a rejected link does not close the chain.

## Files

Changed: `runner/drivers/claude/driver.ts`, `runner/drivers/contract.ts`, `runner/drivers/fake.ts`, `runner/queue/types.ts`, `runner/queue/queue.ts`, `runner/thread/host.ts`, `runner/core/core.ts`, `runner/core/list.ts`, `chat/protocol/commands.ts`, `chat/protocol/schema.ts`, `chat/protocol/thread.ts`. New: one recording in `tests/fixtures/sdk/`.

## Dependencies

Inside this spec: issue 15 (the live query and the list of tasks). If issue 17 lands first, "Pause new runs" does not hold a task turn (spec section 5.14).

Across specs: none. The task list and its stop button belong to [thread screens issue 13](../../thread-screens/issues/13-task-turns-and-task-list.md).

## What it does not do

- A time limit for a task (spec section 2).
- A shell tool of the runner outside Claude Code. The owner did not pick it (section 6, question 7.6).
