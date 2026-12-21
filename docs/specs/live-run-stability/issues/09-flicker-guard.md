# A guard against short-lived states, and the tuning of the timing values

Status: built in PR 315.
The test is `e2e/live-states.spec.ts`. PR 324 tuned the timing values.

Wave 3. Spec: [a live run page that does not flicker or jump](../spec.md), 4.1 and "done when" 1.

## What

1. Add a browser test that plays a recorded live run in the fake service, watches the live part of the run page with a `MutationObserver`, and records the life of each text node and each row, with timestamps.
2. The test fails when a row or a text node lives for less than the minimum display time, except append-only text that grows in place and a row that is replaced by its own final state.
3. The test also fails when the header cost goes down, or a call timer goes down.
4. Record the page at 120fps after waves 1 and 2, and compare the frames with the recording of spec 2.1. Tune the values of the timing module (issue 04) from that recording. Write the chosen values and the reason in the module.

## Value score

Score the browser test before you add it, as AGENTS.md asks. A proposed score: 75. It guards the whole class of bugs in this spec, which a unit test of one component cannot see, and each of them came back as a new symptom before. If the score in review is under 60, keep only step 4 as a manual check.

## Why

Every bug in spec 2.1 lived for 17–42ms. A person sees it as a flicker, and a screenshot test almost never catches it. Claude Code's changelog shows many fixes of this same class, which suggests it comes back without a guard.

## Acceptance check

- The test fails on `main` before waves 1 and 2, on at least the cost dip and the fast failed call.
- The test passes after waves 1 and 2.
- `bun preflight` passes, and the test adds less than 10s to it.

## Tests

1. "a live state shows for less than one fixation"
2. "a live number goes down"

## Dependencies

Issues 01 to 06 for the test to pass. The test can land first, marked as an expected failure, to prove it catches the bugs.
