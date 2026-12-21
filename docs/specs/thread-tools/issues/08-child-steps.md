# The child steps in a turn

Status: built in PR 532.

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

## Built

1. Child card: `ChildCard` in `thread-cards.tsx`. The mark and the state words come from the summary of the child in the thread list. A child that the list does not hold yet gets the live ring.
2. Wait line: `WaitLine` in `thread-turn.tsx`, in the row rhythm of the tool steps. It says "Waits for" while the step runs and "Waited for" after.
3. Child count: `fold.children` in `thread-turns.ts`. The child id comes from the JSON of the `tool.result`, and a failed start keeps no id.
4. Notice row: a turn now has `notices` apart from `messages`. A row from a child links to the child thread. A row from the watch names the PR. A `from` of another kind still shows as a notice ("From another sender, not you"), never as the owner's words. The row shows the stored text as is.
5. "You stopped the fix of #N." comes from the watch notice of the stopped turn.

From the plan (wave 3), also built:

- "Opened #421" or "Linked #421": a row for each `pr.link` entry of the turn. A `pr.link` with no turn joins the turn before it.
- "Stop" in the child list of the panel. It sends `turn.cancel` with the `turn` of the child summary, which the runner fills. So a late click cannot stop the next turn.

## Changes from the issue

- The child cards and the wait line show outside the fold, so a running turn shows them too. The fold rows still list the steps as "Start" and "Wait".
- The fake source has a `child-steps` fixture (a parent and two children) for the look checks. Its summary now names the running turn, as the runner does.
- The two tests carry the bug names of this issue. The recorded run `child-threads` feeds the count test. A third test covers the Stop turn rule.
- More files changed than the issue named: `web/src/components/thread/child-mark.tsx` (the mark, shared by the panel, the card and the wait line), `web/src/components/thread/thread-panel.tsx` and `chat/client/thread-panel.ts` (Stop), and the fake source.
