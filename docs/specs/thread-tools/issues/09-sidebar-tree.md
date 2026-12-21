# The children in the sidebar

Status: open.

Wave 1. Spec: [tools for threads](../spec.md), section 5.7, and section 6, item 10. The owner's pick: section 7.6.

## What

1. In the left thread list, each child row shows under its parent row, with tree lines: one vertical line from the parent down the left edge of its children, and an elbow from that line to each child row.
2. The child count with the fork icon on the parent row opens and closes the fold. The fold is open by default. The app keeps the fold state for each parent in local storage, in a try and catch.
3. A child whose parent is not in the list shows at the top level.
4. The children are in start time order, oldest first.
5. The thread panel lists the children with their state mark, their time, "Open" and "Stop". "Stop" sends `turn.cancel` to the child.

## Why

The owner picked a nested list with tree lines (spec section 7.6). The data is already there: the summary has `parent`, and `childCounts` counts the children. This issue needs no runner change, so it can land before the child tools.

## Acceptance check

- With the fixture source, a parent with two children shows them under it with tree lines, and the fork count folds them.
- A screenshot of the sidebar in light and dark mode, at the normal width, with one row selected. The tree lines line up with the center of the fork icon.
- `bun preflight` passes. `bun run test:desktop` passes.

## Tests

1. "a child whose parent is gone does not show in the list"

## Files

Changed: `web/src/components/thin-sidebar.tsx`, `chat/client/threads/join.ts`, `chat/client/thread-panel.ts`, `web/src/components/thread/thread-panel.tsx` (the child list).

The other build of the Mac app works on the sidebar and the thread panel now. Start this issue after that work lands, or give both to one worker.

## Dependencies

None. The fixture source of the screens already holds child threads.
