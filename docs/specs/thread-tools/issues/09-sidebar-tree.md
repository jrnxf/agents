# The children in the sidebar

Status: built in PR 506.

Wave 1. Spec: [tools for threads](../spec.md), section 5.7, and section 6, item 10. The owner's pick: section 7.6.

## What

1. In the left thread list, each child row shows under its parent row, with tree lines: one vertical line from the parent down the left edge of its children, and an elbow from that line to each child row.
2. The child count with the fork icon on the parent row opens and closes the fold. The fold is open by default. The app keeps the fold state for each parent in local storage, in a try and catch.
3. A child whose parent is not in the list shows at the top level.
4. The children are in start time order, oldest first.
5. The thread panel lists the children with their state mark, their time, "Open" and "Stop". "Stop" sends `turn.cancel` to the child.

## Changes from the build

- "Stop" of a child row (item 5) moved to the child steps task ([08](08-child-steps.md)). `turn.cancel` names a turn, and the summary of a child holds none yet (owner pick 10 of the build plan). This issue built the state mark, the time and "Open" (the row is the link).
- The order of the children was the last time, newest first, in the panel. Both places now use the start time (`firstAt`), oldest first.
- The child count moved to the start of the title line of the parent row, so the tree lines can sit at the center of its fork icon. At the end of a title, its place changed with the length of the title.
- The "Needs you" filter shows a flat list: each thread that needs the owner is its own row, and the child count shows only the children that the fold opens, so no fold hides a row that needs the owner and a flat row shows no count. The search of the palette and the Archived view stay flat lists, as before.
- A child in another group than its parent, or whose parent is archived, ended or deleted, shows at the top level of its group.
- The child count is the number of children in the tree under the row (the ones the fold opens), not all the threads with that parent. With none in view, no count shows.
- A fold that hides the marked row of the full list moves the keyboard mark to the folded parent. A folded parent that holds the open thread gets a quiet fill.
- The fake source has a second child of the panel thread, which runs, for the screens.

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
