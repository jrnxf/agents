# The Needs you filter

Wave 4. Spec: [the desktop shell](../spec.md), sections 5.10 and 5.23.

## What

1. A click on "Needs you" (or ⌘⌥A) filters the thin sidebar and the full list to the threads with the "needs you" mark. A second click, or Esc, clears it. The empty view says "Nothing needs you."
2. For each row in the filter, the shared core opens `GET /v1/threads/:thread/events?tail=0`, which reads the last turn. It reads the open approval, its id and its options. It closes the stream when the row leaves the filter.
3. Part 3 shows the case of `ownerOf` that section 5.9 marks as shown. An approval shows Approve and Deny. A click sends `approval.answer` with a new command id, and shows the receipt. A refusal shows its reason in the row.
4. A failed turn shows "The run failed" with "Ask to fix". A click sends `message.send` to the thread.
5. A question from the agent is a gap. Its card and buttons are hidden, and the row shows the next case that holds.
6. The buttons that need a gap ("Ask to fix #n", "Merge #n", "Merge when green") stay hidden.
7. The count of the row, the count of the top line and the Dock badge come from the same number.

## Why

The owner's main job in the app is to answer what blocks an agent. The filter puts those threads in one place, with the answer one click away.

## Acceptance check

- With the fake runner of issue 02, a thread with an approval shows Approve and Deny in the filter. A click sends one `approval.answer` with the approval id. The fake runner logs one command.
- A second click on Approve before the receipt sends no second command.
- After the answer, the mark goes off and the row leaves the filter.
- A failed thread shows "Ask to fix". A click sends one `message.send`.
- No row shows "Merge" or "Ask to fix #n" with a real source.
- With no thread marked, the filter says "Nothing needs you."
- `bun preflight` passes.

## Tests

1. "an approval is answered twice from a double click"
2. "the filter count differs from the badge"
3. "a stream stays open for a row that left the filter"

## Dependencies

Issues 02 and 05, and the thread screens issue `04-owner-label.md`.
