# An owner input that moves nothing stops the follow

Status: fixed. Found in the review of PR 761.

Fix: an owner input stops the follow only when it can move the view. An input on a view that cannot scroll does nothing. A down input stops the follow only when the view is more than the end slack from the end. An up input on a view that can scroll always stops it, as before. The same rule is in the scroller patch (`patches/@shadcn%2Freact@0.3.1.patch`) and in `web/src/components/ai/conversation.tsx`.

Comparable product: the `use-stick-to-bottom` library leaves its lock only on a wheel with `deltaY < 0` while `scrollHeight > clientHeight` (`src/useStickToBottom.ts`, `handleWheel`). A wheel down, or a wheel on a view that cannot scroll, keeps the lock.

Measured in the real UI (Vite dev build, fake thread source, a reply that streams for 2.4s after the input):

| Input | main | fix |
| --- | --- | --- |
| End, ArrowDown, PageDown, Space, wheel down 120, 60 wheels down of 40, each at the end | 0 of 10 | 20 of 20 |
| Wheel up 120, ArrowUp, wheel down 120, each on a short thread before it overflows | 0 of 10 | 10 of 10 |
| No input (control) | 2 of 2 | 10 of 10 |
| Wheel up 120 and PageUp at the end (must stop) | stop | stop in 20 of 20 |

Spec: [the screens of a thread](../spec.md), section 5.3 ("The scroll stays at the end while the owner is there, and stays put when the owner scrolled up").

## What

The conversation stops following the end when the owner gives an input that does not move the view up:

1. A wheel down, End, ArrowDown, PageDown or Space while the view is already at the end.
2. A wheel or ArrowUp on a short thread, before the conversation overflows.

After such an input, a reply that grows stays below the fold, although the owner never left the end.

## Evidence

- Re-check 5 of PR 761 gave each input 10 times at the end while a reply streams, on the head of that PR (1efba144) and on main (2a550303). The view still followed the reply from 0.7s to 2.4s after the input in:

| Input at the end | 1efba144 | main |
| --- | --- | --- |
| End | 2 of 10 | 3 of 10 |
| ArrowDown | 2 of 10 | 2 of 10 |
| PageDown | 2 of 10 | 1 of 10 |
| Space | 1 of 10 | 2 of 10 |
| Wheel down (120px) | 1 of 10 | 2 of 10 |
| 60 wheels down of 40px in a burst | 3 of 10 | 2 of 10 |

- The control run of the first review, with no input, followed in 3 of 3 runs.
- The likely cause: the intent handler of the scroller (`@shadcn/react`, and the copy in `web/src/components/ai/conversation.tsx`) counts any wheel, touch or scroll key as an intent to leave the end. It does not check that the view moved up.

## Proposed fix

Only an input that moves the view up stops the follow. An input that leaves the view at the end, or that cannot scroll, keeps it. This is the rule that PR 761 already uses for a press on the view.

Before the build, check what comparable products do (Claude Code, ChatGPT, the `use-stick-to-bottom` library) and cite it here.

## Acceptance check

- Each input of the list above, on the real Mac build, keeps the follow in 20 of 20 runs.
- A real upward input (a wheel, PageUp, ArrowUp or a thumb drag that moves the view up) still stops the follow on the first try, in 20 of 20 runs, so the fix does not make the follow sticky.
- `bun preflight` passes.

## Tests

None planned. Score a browser test before you add one, as AGENTS.md asks.

## Dependencies

PR 761 (it edits the same patch and the same handler).

Review fixes: an input that a box inside the view takes (a tool output that scrolls by itself) and a ctrl+wheel (a pinch zoom) no longer stop the follow. A box at its edge passes the scroll on to the view, so that input still stops it. Measured the same way:

| Input | main | fix |
| --- | --- | --- |
| Wheel up 120 over a box that scrolls by itself | 0 of 5 | 10 of 10 |
| Ctrl+wheel (pinch zoom) | 0 of 5 | 10 of 10 |
| Wheel up 120 over a box at its top edge (must stop) | stop | stop in 5 of 5 |
