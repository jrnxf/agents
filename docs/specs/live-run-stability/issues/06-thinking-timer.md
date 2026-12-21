# The thinking count freezes at the end and shows only after a threshold

Status: built in PR 316.

Wave 2. Spec: [a live run page that does not flicker or jump](../spec.md), decision 2.

## What

1. When thinking ends, freeze the count. The row goes away as one unit, with its count, in one frame. It never shows "Thinking" without its count after it showed one.
2. Find why the count went away one frame before the row (`ThinkingLabel` in `web/src/components/ai/thinking.tsx` and its `since` in `agent-message.tsx`). A likely cause: `since` changes to a new idle time before the row unmounts. Confirm it before the fix.
3. Show the count only after 3s, as decided in decision 2.
4. Optional: when a section ends, show "Thought for Ns" in its fold, as AI Elements and Claude Code do.

## Why

"Thinking 1s" changed to "Thinking" for 17ms before the row went away (spec 2.1). AI Elements computes the duration once at the end. Gemini's `useTimer` resets on start, not on stop. Zed shows a command time only after 10s.

## Acceptance check

- In the fake service, no frame shows "Thinking" without its count between a frame with the count and the removal of the row.
- A thought under the threshold shows no count.
- `bun preflight` passes.

## Tests

1. "the thinking count goes away one frame before its row"

## Dependencies

Issue 03. The owner decided on 3s (decision 2).
