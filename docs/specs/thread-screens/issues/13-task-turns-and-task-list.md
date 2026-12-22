# The task turn, the task list and its stop

Status: open. The runner side is built in PR 600 (runner issue 16).

Later wave. Spec: [the screens of a thread](../spec.md), sections 5.3, 5.7 and 5.14. Runner spec sections 5.13 and 5.15.

## What

1. **The task turn marker.** A turn whose `run.start` has `origin: "task"` has no message of the owner. In place of the bubble, the turn starts with one quiet line, such as "A background task ended." The fold, the steps and the answer show as in any turn. A value of `origin` that the app does not know shows as a turn with no origin.
2. **The live task list.** The thread panel (section 5.7) gets a "Background tasks (n)" section from `tasks` of the summary. One row for each task: the kind (`shell` or `agent`), the description and the age from its start time. A kind that the app does not know shows as a task with no kind. With no live task, the section does not show. The section updates when the summary drops a task.
3. **A stop control.** Each row has a stop button that sends `task.stop` with the id of the task. The row shows as pending until the summary drops the task. A task that the list no longer holds gets a receipt with no effect, so a second click does no harm.
4. **The owner label.** A thread with live tasks and no turn is idle. A small mark, such as "1 task", can show beside the label. Pick its place in the mock of this issue.
5. **The fake source** gets one thread with two live tasks (one `shell`, one `agent`) and one thread whose last turn has `origin: "task"`. It answers `task.stop` as the runner does: it drops the task from the summary.

## The open choice: a log entry for a stop

`task.stop` writes no log entry now (the review of PR 600 accepted this for that PR). So the log cannot tell a stop of the owner from a task that ended by itself. Two options:

- **No new entry.** The end of a stopped task can start a task turn, and its notice from Claude Code can say that the task stopped. Then the turn of item 1 tells the story.
- **A small entry**, such as `task.stop` with the task id and its description, written by the thread host after `Query.stopTask` returns. The conversation shows "You stopped `bun run dev`." as a system line (section 5.3).

Recommendation: record a stop on Haiku first, as `tests/fixtures/sdk/README.md` says. If the `task_notification` of a stopped task says that it stopped, take "no new entry". Else take the small entry. No recording of a stop exists yet, so no data picks the option now.

## Why

With PR 600, the agent reacts to the end of a long build in a turn of the thread. But the app shows that turn as a turn with no message, and the owner cannot see or stop a task in the background. Claude Code shows its background tasks with a count in its footer, lists them in a dialog, and lets the owner stop one there.

## Acceptance check

- The fake-source thread with a task turn shows the marker line in place of a bubble.
- The fake-source thread with two tasks lists both in the thread panel, with kind, description and age.
- A click on stop drops the row, and a second click before the drop does no harm.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. "a task turn shows as a turn with no message of the owner"
2. "a stopped task stays in the list"

Both are unit tests of the view model. Score a browser test before you add one (`AGENTS.md`).

## Dependencies

Runner issue 16 (PR 600): `origin` on `run.start`, `tasks` on the summary and the `task.stop` command.
