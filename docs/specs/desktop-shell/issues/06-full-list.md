# The full list

Wave 4. Spec: [the desktop shell](../spec.md), sections 5.8 and 5.9.

## What

1. "Show the full list" and ⌘⇧L grow the sidebar over the window in 280ms with `cubic-bezier(0.32, 0.72, 0, 1)`. The thread stays under it.
2. Each row keeps its place. Its band opens below its two lines: `grid-template-rows` from `0fr` to `1fr` in 300ms, and the text fades in over 220ms after 140ms.
3. In the full list a row is a card: a 1px border, a 6px radius, the card background, no shadow, padding 12px 12px 12px 14px, 4px between cards, 88px to 104px tall from its content.
4. The three parts of section 5.9, from the band model of issue 04. Part 3 draws the output of `ownerOf`. The main column holds part 1. The side column is 55% of the card, in two columns of 1.75fr and 1fr with a 24px gap.
5. Part 3 of a row with no tail stream draws the fallback for "a row with no stream" of the thread screens spec (its section 5.8). Issue 07 opens the tail streams. Then a thread that needs you shows its buttons in place in the full list too.
6. Part 2: one line with 1 pull request, a summary line and one chip for each pull request with 2 or more.
7. Part 2 and the gap cases of part 3 draw from the fake source in tests. With a real source they show the fallback of section 5.24.
8. ↑ and ↓ (or j and k) move the keyboard mark, a 1.5px outline at 28% of the text color. Enter opens. Esc shrinks the list.
9. A click on a card shrinks the list first, then opens the thread.
10. With reduced motion, no transition.
11. The grow can be stopped in the middle: a second press shrinks from where it is.

## Why

The full list is where the owner reads what each thread did and what it waits for, with no click into it. The motion keeps each row in its place, so the eye does not lose it.

## Acceptance check

- A recording through `chrome-devtools-axi` at 60 frames per second, in real time, shows the grow in 280ms, each row at the same list position in each frame, and the bands opening below.
- A press of ⌘⇧L in the middle of the grow shrinks the list from where it was, with no jump.
- With `prefers-reduced-motion: reduce`, the list changes in one frame.
- A screenshot at 1512 × 945 in light and in dark matches the full list of the owner's mocks with the fake source.
- A failed fixture thread with no stream shows "The run failed" with "Ask to fix" in part 3.
- `bun preflight` passes.

## Tests

1. "the rows jump to new places when the list grows"
2. "a second press in the middle of the grow restarts it"
3. "a click on a card opens the thread under the full list"

## Dependencies

Issue 05, and the thread screens issue `04-owner-label.md`.
