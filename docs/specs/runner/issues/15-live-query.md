# A background shell across turns: the live query

Status: built in PR 561. The measure is below.

Wave 6. Spec: [the runner](../spec.md), sections 5.3, 5.5, 5.6 and 5.13, the owner's pick of question 7.6 (section 6, the picks of the second round), and the reversible picks of the second round (items 9 and 10).

## What

1. The measure, first. On the pinned Claude Code, record what each of these does to a shell that the agent started with `run_in_background`. Record it with `perTaskStopAffordance` on and with it off, and write the result in this file:
   - `Query.interrupt()` during a turn (`turn.cancel`).
   - `Query.stopTask(taskId)`.
   - The close of the input while a task lives.
   - The order of the messages when a message of the owner and the end of a shell come at the same time.
   The SDK types say that the option spares background agents and workflows at an interrupt, and that an interrupt kills them without it (spec section 2). The types do not name a shell, so the measure stays. If an interrupt kills a shell even with the option on, a cancel ends the tasks too. The pull request then records that as a gap in spec section 5.13.
2. The option. The Claude driver does not pass `perTaskStopAffordance`, so the option is off. The measure shows that `turn.cancel` leaves a shell alive with the option off, as the reversible pick of the second round (item 9) asks. With the option on, a cancel spares a background subagent, which then runs on with no turn of the thread. So a cancel ends a background subagent until issue 16 (the review of PR 561).
3. The live query, in `runner/drivers/claude/driver.ts`. The driver reads `background_tasks_changed`. Each message holds the whole list, which replaces the last one. The driver keeps the last list in memory. After the final result of a turn, it keeps the input open while the list holds a task. It closes the input when the list is empty and no turn runs.
4. The next message goes into the live query. `start` of the driver, with a live query, pushes the message as a new user message. No new process starts. The read-back rule of spec section 5.3 still finds the start of the turn of the message.
5. A turn that Claude Code starts by itself. Until issue 16 lands, the driver stops such a turn before its model call, as today (spec section 5.3). It calls `interrupt()` at the `init` of a turn that the thread host did not start. With the option off (item 2), the interrupt leaves the shells alive, as the measure shows.
6. The end of the tasks. A task ends by itself, at an archive, at a delete and at a stop of the runner. A new `Driver` call `endTasks()` closes the input and ends the process group by the rule of spec section 5.5. It resolves when the process exits. The thread host calls it at a delete and at a runner stop, and issue 14 calls it at an archive. At a restart, the check of spec section 5.5 ends each group that a crash left, as today.
7. What goes. Remove three things of spec section 5.3: the abort at the first message after the final result, the 5s wait of the next turn, and the item "The cost of this pick to the owner". The process group, the shell records and the restart check stay. The pull request of this issue updates spec section 5.3 to match.
8. Keep-awake. A live task does not hold the Mac awake (the reversible pick of the second round, item 10).
9. A new recording in `tests/fixtures/sdk`, made as its `README.md` says, on Haiku: "start a small HTTP server in the background", then "fetch the page".

## The measure

Measured on 2026-12-22 with the claude 2.1.332 of the pinned SDK (0.3.332), on Haiku, in a scratch folder. Each case ran with `perTaskStopAffordance` on and off. The option changed nothing for a shell.

| Case | On | Off |
| --- | --- | --- |
| `interrupt()` during a turn, with a shell of an earlier turn | The shell lives. The turn ends with `error_during_execution` (`aborted_tools`). The process stays, and the next message runs in it. | The same. |
| `interrupt()` during the turn that started the shell | The shell lives. | The same. |
| `stopTask(id)` | The shell ends: `task_updated` (killed), `task_notification` (stopped), then an empty `background_tasks_changed`. No turn of its own follows. | The same. |
| The close of the input while a shell lives | The process stays open until the shell ends. Then Claude Code gives a turn of its own for the notice, with a model call, and exits about 0.5s after it. | The same. |
| A message of the owner sent at the `task_notification` | The turn of the notice runs first, with a model call. Then a new `init`, the read-back of the message, and its turn. | The same. |

More facts from the same measure:

- A shell that ends during a turn of the owner folds its notice into that turn, as a read-back with a uuid of Claude Code's own. One result comes.
- An interrupt at the `task_notification` does nothing: the turn of the notice still makes its model call. An interrupt at the `init` of that turn stops it with `aborted_streaming` and no model call, and the other tasks live on.
- `background_tasks_changed` comes only on a change, never at the start. A shell in the foreground gives `task_started`, but it never joins the list.
- Each turn of one process starts with a new `init` of the same session. `total_cost_usd` adds up across the turns of one process.
- `setModel`, `applyFlagSettings` (effort) and `setPermissionMode` work on a live query. `setPermissionMode("bypassPermissions")` fails on a process that started without `allowDangerouslySkipPermissions`.

So a cancel leaves a shell alive, and no gap goes in spec section 5.13. The driver does not pass the option (the review of PR 561). By the SDK types, the option spares background agents and workflows at an interrupt. Such a subagent then runs on with no turn of the thread, in the mode that it started in. Without the option, a cancel ends a background subagent, as a stop did before this issue. Issue 16 may turn the option on, with a stop of each subagent.

## Why

The owner picked that a background shell lives across turns, as in Claude Code. Today a dev server dies at the next message (spec section 5.3, "The cost of this pick to the owner"). So "start the server", then "open the page" fails. Spec section 1, success item 7 needs this to work.

## Acceptance check

- This file holds the measure of item 1, with the option on and off.
- The new recording shows the second message in the same Claude Code process (spec section 9, item 14).
- "Start the dev server", then "open the page" works in two turns of one thread.
- `turn.cancel` during a turn leaves a live task running, if the measure allows it.
- A delete and a runner stop end each task. After a crash, the restart check ends the group.
- A turn that Claude Code starts by itself stops before its model call.
- `bun preflight` passes.

## Tests

1. "the dev server dies at the next message"
2. "a cancel of a turn kills the dev server"
3. "a message while a task lives starts a second Claude Code on the session"
4. "a task lives on after the thread is deleted"

## Files

Changed: `runner/drivers/claude/driver.ts`, `runner/drivers/claude/input.ts`, `runner/drivers/claude/fake-query.ts`, `runner/drivers/contract.ts`, `runner/drivers/fake.ts`, `runner/queue/types.ts` (`endTasks`), `runner/thread/host.ts`, `runner/core/core.ts`. New: one recording in `tests/fixtures/sdk/`.

## Dependencies

Inside this spec: issue 06 (the thread host). Issue 16 builds the task turn on this issue. Issue 14 calls `endTasks` at an archive.

Across specs: none.

## What it does not do

- The task turn, the list of tasks in the summary and `task.stop`: issue 16.
- A time limit for a task. A background command of Claude Code in a local session has none (spec section 2).
- A keep-awake for a live task (item 8).
- A shell tool of the runner outside Claude Code. The owner did not pick it (section 6, question 7.6).
