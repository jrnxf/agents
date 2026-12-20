# The Needs you filter

Wave 6. Spec: [the desktop shell](../spec.md), sections 5.10 and 5.23.

## What

1. A click on "Needs you" (or ⌘⌥A) filters the thin sidebar and the full list to the threads that need you (the set of issue 04). A second click, or Esc, clears it. The empty view says "Nothing needs you." This issue binds ⌘⌥A itself. Issue 11 takes it into the key table.
2. For each thread in the state `waiting`, the shared core opens `GET /v1/threads/:thread/events?tail=0`, which reads the last turn. It reads the open approval, its id and its options. The filter and the full list both use these streams.
3. At most 5 tail streams are open at once: the 5 threads with the newest last entry. Another row opens its stream when it scrolls into view, and the oldest stream out of view closes. A stream closes when its thread leaves the state `waiting`. A failed thread gets no tail stream.
4. Until a source has the tail read (protocol question 7.3), the core reads the log of that thread with no cursor.
5. Part 3 shows the case of `ownerOf` that section 5.9 marks as shown. An approval shows Approve and Deny. A click sends `approval.answer` with a new command id, and shows the receipt. A refusal shows its reason in the row.
6. A failed turn shows "The run failed" with "Ask to fix". A click sends `message.send` to the thread.
7. A question from the agent is a gap. Its card and buttons are hidden, and the row shows the next case that holds.
8. The buttons that need a gap ("Ask to fix #n", "Merge #n", "Merge when green") stay hidden.
9. The count of the row and the count line of the full list come from the one count of issue 04. Issue 12 draws the Dock badge from the same count.

## Why

The owner's main job in the app is to answer what blocks an agent. The filter puts those threads in one place, with the answer one click away. A stream for each of many rows would use up the 6 connections that a browser opens to one origin over HTTP/1.1, so the streams have a cap (spec section 2).

## Acceptance check

- With the fake runner of issue 02, a thread with an approval shows Approve and Deny in the filter. A click sends one `approval.answer` with the approval id. The fake runner logs one command.
- With the filter off, the same thread shows Approve and Deny in its band of the full list.
- A second click on Approve before the receipt sends no second command.
- After the answer, the thread leaves the state `waiting`, the row leaves the filter, and the fake runner logs the close of its stream.
- With 8 threads in the state `waiting`, the fake runner logs 5 open tail streams. A scroll to the oldest row opens its stream and closes one out of view.
- A fake runner with no tail read gets one read with no cursor for each thread in the state `waiting`.
- A failed thread that needs you opens no tail stream.
- A failed thread shows "Ask to fix". A click sends one `message.send`.
- No row shows "Merge" or "Ask to fix #n" with a real source.
- With no thread that needs you, the filter says "Nothing needs you."
- `bun preflight` passes.

## Tests

1. "an approval is answered twice from a double click"
2. "the filter count differs from the count line"
3. "a stream stays open for a thread that no longer waits"
4. "more than 5 tail streams open at once"

## Dependencies

Issues 02, 05 and 06, and the thread screens issues `04-owner-label.md` and 05 (the list paths of the fake source).
