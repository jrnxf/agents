# The live row only while the agent works

Status: built in this issue's pull request.

Spec: [the screens of a thread](../spec.md), section 5.3, the live step items. The owner picked each rule in round 11 of the live row review.

## What

1. "Thinking" shows only while a thinking step streams. It never shows from the send, and it never fills a gap.
2. A text takes the place of the row in one frame, at its first word, with no hold.
3. A gap after a call or a thought fades the row out and keeps its slot. The next word, call or thought takes the slot with no move. A gap under 300ms keeps the row. A gap after a text, or before the first step, has no row. The row opens in 220ms at the first thought or call, as in the picked mock `m-think-real`, and after a text or a card. In a thread that opens while a label is up, the row shows at once.
4. A turn that ends with no text after its last call or thought closes the row in 220ms. A card does the same. A cut line, a system line that comes with the end, or a failed line takes the place of the row in one frame. A system line from earlier in the turn stays, and the row closes in 220ms. The slot and the close keep the time of the last live frame. With reduced motion, the row opens and closes at once.
5. A call with no input yet shows no word. It shows when its input comes, with its 300ms reveal counted from its open.

## Why

The row said "Thinking" from the send, in each gap and while a call wrote its input, so it said "Thinking" when the model did not think. It also held a label up to 600ms under a text that started to stream, so the text grew above the row and then the row left: the turn moved +30px, then -30px 510ms to 593ms later, in two runs on a dev build.

The cost of the owner's pick: no live mark for about 1.5-2s after a send, although the 3 verified products with a row word show it from the start. A thought under 300ms never shows "Thinking". After a text, a call with no input yet shows no live mark for 444ms to 6.9s with Claude.

## Acceptance check

- A hello with no work shows no live row, then the text.
- A turn with a call shows the call, then a faded slot in the gap, then the next step in the same place with no move.
- A thinking step shows "Thinking". The first word takes its place in one frame.

## Tests

Each for a named risk:

1. `chat/client/thread-turns.test.ts`: "Thinking" only while a thought streams, and a call shows no word until its input comes (the row says "Thinking" when the model does not think).
2. `web/src/components/thread/live-hold.test.ts`: a text takes the place of the row at once (the +30px, -30px bounce), and a gap keeps only the slot of a label (the turn moves by a line in a gap).
3. `web/src/components/thread/live-row.test.ts`: the sweep of input times and clock phases (a call that lasts its reveal is lost, a label shows under a text, "Thinking" outlives its thought, or the clock of the row goes back).
