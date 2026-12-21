# The child steps in a turn

Status: open.

Wave 3. Spec: [tools for threads](../spec.md), sections 5.6 and 5.8.

## What

1. A `thread.start` step shows as a child card: the title, a live state mark from the summary of the child, and "Open".
2. A `thread.wait` step shows as one line with a live mark for each child.
3. The fold of a finished turn counts the `thread.start` steps: "· 1 child thread", "· 2 child threads". The child id comes from the JSON of the `tool.result`.
4. A `user.message` with `from` shows as a notice row: "From <thread title>" with a link, or "From the watch of #421". It never shows as a message of the owner.
5. The turn after a stopped fix says "You stopped the fix of #214." from the `from` of the fix notice.

## Why

Without this, a child thread shows as a raw MCP call, and a notice reads as the owner's words. The thread screens list both as gaps of this spec (thread screens 5.14).

## Acceptance check

- The replay of the recorded run of issue 03 shows two child cards, one wait line and "· 2 child threads" in the fold.
- A notice from a child shows as a notice row, not as a message of the owner.
- `bun preflight` passes.

## Tests

1. "a notice from a child shows as a message of the owner"
2. "a turn with two thread.start steps counts one child thread"

## Files

Changed: `chat/client/thread-turns.ts`, `web/src/components/thread/thread-turn.tsx`, `web/src/components/thread/thread-cards.tsx`.

The other build of the Mac app does not touch these files now.

## Dependencies

Issue 01 (`from`). Issue 03 (the child tools and the recorded run).
