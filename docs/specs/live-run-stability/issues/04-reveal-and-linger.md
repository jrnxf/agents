# A transient row waits before it shows and stays once shown

Status: built in PR 318.
PR 324 retuned the timing values.

Wave 2. Spec: [a live run page that does not flicker or jump](../spec.md), 4.1, 4.3 and rules 2 and 3.

## What

1. Add one module of named timing constants (spec 4.1): reveal delay 300ms, minimum display 600ms, flip-back hold 250ms, header number rate 500ms.
2. Give each call in the live slot the four states of spec 4.3: hidden, visible, lingering, folded or kept. Drive them from the service time, so a reload does not restart them.
3. A call that ends while hidden never draws. The live slot keeps its current content.
4. A finished call stays in its final state until it has been visible for 600ms. Then a quiet success folds into the summary line. A failure that ends the run stays pinned, as today.
5. The summary line counts a call and its failure in the first frame the call ends, not after the linger (rule 3). The fold line already exists from the first call of a section, so a fast call only changes its count.
6. The live slot waits 250ms before it changes back from a call to thinking, or from thinking to a call, so a short gap between two model requests does not flash "Thinking".
7. A history replay or a reload of a finished run skips all delays: it draws the final states at once.

## Why

The command text of a fast failed call showed for 25ms, then folded. A finished row showed for 17ms (spec 2.1). Codex hides a hook row for 300ms and keeps a shown one for 600ms. cargo, Android and `spin-delay` use 500ms, Gemini 500ms minimum. A fixation lasts 200–250ms (spec 2.4).

## Acceptance check

- In the fake service, a call that ends in 50ms never draws a row, and the summary count goes up in the same frame it ends.
- A call that runs 400ms shows for at least 600ms.
- A failed call that ends the run stays.
- `bun preflight` passes.

## Tests

1. "a call that ends in one frame flashes its row"
2. "the summary count waits for the linger of a call"

## Dependencies

Issue 03.
