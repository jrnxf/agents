# The work line moves down when the owner answers a card

Status: open. Found in the review of PR 1016. Not built.

Spec: [the screens of a thread](../spec.md), section 5.3, the conversation, and section 5.4, the steps.

## What happens

While an approval or a question card waits, the work line of the turn sits above the card and says "Waiting for you" ([issue 25](25-work-line-shimmers-while-an-approval-waits.md)). When the owner answers, the card leaves.

Then the work line moves down, and settles over about 170ms:

- 95px at a 1280px width.
- 185px at a 195px width.

Two people measured the same numbers, each by sampling every frame: the writer and the reviewer of PR 1016.

## Why

The most likely cause is the end-pinned scroller of the conversation. It keeps the end of the thread in view. When the card leaves, the content gets shorter, so the scroller moves everything above the end down by the height of the card, and the work line moves with it. Nobody measured this part by part yet: step 2 of "What to do" does that. PR 1016 does not cause the move. It was there before.

## What to do

1. Measure first, with every frame sampled: answer a card at 1280px and at 195px, and record the top of the work line in each frame.
2. Find out which part of the move comes from the scroller, and which part from the answer line that takes the place of the card.
3. Make the work line stay in place, or move once with no settle. Follow what comparable products do. Write down what Claude Code, Codex and T3 Code do when an approval card leaves.

## Acceptance check

- When the owner answers a card at 1280px and at 195px, the work line moves 0px, or once with no settle. Measure every frame.
- `bun preflight` passes.

## Tests

Score a browser test after the fix, by `docs/testing.md`. A layout move is a size, so it most likely scores under 60.

## Dependencies

None.

<!--
Sources of each fact:
- 95px at 1280px and 185px at 195px, settling over about 170ms: the review of PR 1016 on 2026-12-26 (every rAF frame, Chromium, an approval thread from a fake source). The writer of PR 1016 measured the same numbers.
- The cause, the end-pinned scroller: the reviewer's reading of the move. Not measured part by part.
-->
