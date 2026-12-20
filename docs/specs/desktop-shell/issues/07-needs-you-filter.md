# The Needs you filter

Wave 3. Spec: [the desktop shell](../spec.md), sections 5.10 and 5.23.

## What

1. A click on "Needs you" (or ⌘⇧N) filters the thin sidebar and the full list to the threads with the "needs you" mark. A second click, or Esc, clears it. The empty view says "Nothing needs you."
2. For each row in the filter, the shared core opens `GET /v1/threads/:thread/events?tail=1` to read the state of the thread: the approval, its id and its options. It closes the stream when the row leaves the filter.
3. Part 3 shows the buttons of the approval or the question. A click sends `approval.answer` with a new command id, and shows the receipt. A refusal shows its reason in the row.
4. The buttons that need a gap (Merge, "Ask to fix") stay hidden.
5. The count of the row, the count of the top line and the Dock badge come from the same number.

## Why

The owner's main job in the app is to answer what blocks an agent. The filter puts those threads in one place, with the answer one click away.

## Acceptance check

- With the fake runner of issue 02, a thread with an approval shows Approve and Deny in the filter. A click sends one `approval.answer` with the approval id. The fake runner logs one command.
- A second click on Approve before the receipt sends no second command.
- After the answer, the mark goes off and the row leaves the filter.
- With no thread marked, the filter says "Nothing needs you."
- `bun preflight` passes.

## Tests

1. "an approval is answered twice from a double click"
2. "the filter count differs from the badge"
3. "a stream stays open for a row that left the filter"

## Dependencies

Issues 02 and 05.
