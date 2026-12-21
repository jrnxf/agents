# Live numbers keep their width and tick at a readable rate

Status: built in PR 320.

Wave 3. Spec: [a live run page that does not flicker or jump](../spec.md), rule 6 and decision 3.

## What

1. Check every live number on the run page for the `num` utility (tabular figures): the run time, the call count ("21 calls"), the cost, each call timer and the thinking count. Add it where it is missing.
2. A live call timer ticks in whole seconds under a minute, as decided in decision 3. A final duration under 10s keeps tenths. Change `formatStepDuration` (`chat/client/transcript.ts`) or add a live variant.
3. Header numbers update at most twice a second (Rich: "Only refresh twice a second to prevent jitter").
4. Reserve the width of a number that grows, so a new digit does not move what follows it. For example, "9 calls" to "10 calls" must not move the chevron after it, or the chevron must not follow the number.

## Why

Small changes of width and fast ticks add to the movement that the recording showed. Gemini ticks its timer each 1000ms. Codex formats "0s … 59s, 1m 00s". Microsoft says estimates that "bounce around significantly aren't helpful".

## Acceptance check

- No live number on the run page changes the position of the text after it, except when it gains a digit.
- A live call timer changes at most once a second under a minute.
- `bun preflight` passes.

## Tests

None. This is a style pass with a low risk of regression.

## Dependencies

None. The owner decided on whole seconds (decision 3).
