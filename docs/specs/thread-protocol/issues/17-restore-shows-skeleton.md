# Show only the skeleton while the view opens at an older turn

Status: not built.

Follow-up of issue 07 (the tail read and the history pages) and issue 14 (the log search). Spec: [thread protocol](../spec.md), sections 5.14 and 5.22. Decision 0013 (the scroll position of a long thread).

## What

1. While the thread view opens at a kept message or at a hit of the log search that is in a turn before the tail, it shows only the skeleton of the turns, in the shape of the view. It does not show the tail turns.
2. The turns show at the jump, in the frame that puts the kept turn at the top.
3. A wheel, touch, scrollbar drag or scroll key of the owner during the restore still cancels the jump. The turns then show at the place of the owner, as now.

## Why

A restore into an older turn loads the pages until that turn shows. Each page lands above the turns, and the view shows the tail, then the landed pages, then the kept turn. The view moves twice before the jump, and the owner sees turns that are not the place they left. The review of issue 07 found that main moves the view in the same way before its jump, so issue 07 leaves it as it is. The review also saw two flashes of one frame each, which the skeleton hides too: a frame at the place before the jump (c0, then c1), and a frame of the old view on a switch to another thread during a restore.

## Acceptance check

- A thread kept at turn 8 of 20, with a tail of 2 turns and pages that take 1s each, shows no turn until turn 8 shows at the top. No frame shows turn 18 or turn 13.
- A thread kept at a turn in the tail opens in the first frame, with no skeleton.
- A wheel during the restore shows the turns at once, and the jump does not come.

## Tests

1. "a restore into an older turn shows no tail turn before the jump" (hidden Electron check, frames of the view; score it first, as `docs/testing.md` says).

## What it does not do

- A change to the page size or to the tail size.
