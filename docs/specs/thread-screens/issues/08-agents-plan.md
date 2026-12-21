# The agent's plan

Status: built in PR 468.

The plan comes from Claude tool calls. Other drivers still need a shared plan event.

Wave 3. Spec: [the screens of a thread](../spec.md), section 5.5. Its place follows question 7.5, settled in the owner's answers of 2026-12-20: pinned above the composer, one line.

## What

1. A view model in `chat/client/` that reads the last plan of a thread and gives the items with their state, the count done, and the item that runs now. The plan comes from the last `TodoWrite` call (`tool.input` with its `todos`), or from the task list of the `TaskCreate` and `TaskUpdate` calls, which newer Claude Code uses. Reuse `taskList` of `chat/client/outline.ts` for the task list. Do not write a second reader.
2. The plan pinned above the composer as one folded line: "Agent's plan · 3 of 7", with the item that runs now. A click opens the list in place.
3. The plan hides when the thread has no plan, and when each item is done and the turn ended.

## Why

Round 12 keeps the plan of the agent in the thread, with no column of its own. The owner sees how far the agent is without a scroll.

## Acceptance check

- A thread with two `TodoWrite` calls shows the items of the last one.
- A thread with `TaskCreate` and `TaskUpdate` calls shows their task list.
- The plan hides after the last item is done and the turn ended. A later turn does not bring it back.
- A task with the status `deleted` leaves the plan.
- `bun preflight` passes.

## Tests

1. "the plan shows the last list after the agent changed it" (a unit test of the view model)
2. "a finished plan does not come back in the next turn" (a unit test of the view model)

## Dependencies

Issues 01 and 02.
