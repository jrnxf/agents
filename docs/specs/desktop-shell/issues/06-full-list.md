# The full list

Status: built in PR 481.

The list still lacks pull request checks and a count of commits to push.

Wave 5. Spec: [the desktop shell](../spec.md), sections 5.8 and 5.9.

## What

1. "Show the full list" and ⌘⇧L grow the sidebar over the window in 280ms with `cubic-bezier(0.32, 0.72, 0, 1)`. The thread stays under it. This issue binds ⌘⇧L itself. Issue 11 takes it into the key table.
2. Each row keeps its place. Its band opens below its two lines: `grid-template-rows` from `0fr` to `1fr` in 300ms, and the text fades in over 220ms after 140ms.
3. The count line on the title line of the top row, after "Threads": "4 open · 2 new · 1 need you · 3 working", from the counts of issue 04. A count of 0 does not show. The count of threads that need you always reads "N need you". It shows only in the full list (spec section 5.8).
4. The status at the right of line 1 of a row fades out in 120ms, and fades back in when the list shrinks.
5. In the full list a row is a card: a 1px border, a 6px radius, the card background, no shadow, padding 12px 12px 12px 14px, 4px between cards, 88px to 104px tall from its content. The selected card has a 1.5px outline at 60% of the text color, on the card background.
6. The three parts of section 5.9, from the band model of issue 04. Part 3 draws the output of `ownerOf`. The main column holds part 1. The side column is 55% of the card, in two columns of 1.75fr and 1fr with a 24px gap.
7. Part 3 of a row with no tail stream draws the fallback for "a row with no stream" of the thread screens spec (its section 5.8). Issue 07 opens the tail streams. Then a thread that needs you shows its buttons in place in the full list too.
8. Part 2: one line with 1 pull request, a summary line and one chip for each pull request with 2 or more.
9. Part 2 and the gap cases of part 3 draw from the fake source of the thread screens (its issues 01 and 05) in tests. With a real source they show the fallback of section 5.24.
10. ↑ and ↓ (or j and k) move the keyboard mark, a 1.5px outline at 28% of the text color. Enter opens. Esc shrinks the list.
11. A click on a card shrinks the list first, then opens the thread.
12. With reduced motion, no transition.
13. The grow can be stopped in the middle: a second press shrinks from where it is.

## Why

The full list is where the owner reads what each thread did and what it waits for, with no click into it. The motion keeps each row in its place, so the eye does not lose it.

## Acceptance check

- A recording through `chrome-devtools-axi` at 60 frames per second, in real time, shows the grow in 280ms, each row at the same list position in each frame, and the bands opening below.
- A press of ⌘⇧L in the middle of the grow shrinks the list from where it was, with no jump.
- With `prefers-reduced-motion: reduce`, the list changes in one frame.
- A screenshot at 1512 × 945 in light and in dark matches the full list of the owner's mocks with the fake source of the thread screens.
- The count line shows on the title line in the full list, and not in the thin sidebar. With no working thread, it shows no "0 working".
- A failed fixture thread with entries past its seen mark, and no stream, shows "The run failed" with "Retry" in part 3. The fixture sets the state `failed`, which the real runner does not set yet (spec section 5.24).
- `bun preflight` passes.

## Tests

1. "the rows jump to new places when the list grows"
2. "a second press in the middle of the grow restarts it"
3. "a click on a card opens the thread under the full list"

## Dependencies

Issue 05, and the thread screens issues `04-owner-label.md` and 05 (the list paths of the fake source).
