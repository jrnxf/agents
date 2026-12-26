# The fire task

Status: planned.

Wave 1. Spec: [automations](../spec.md), sections 5.3, 5.5 and 5.11.

## What

1. A new queue task, `automation`, registered in `platform/triggers/queue.ts`. Its payload holds only the id.
2. The steps of spec section 5.3: read, claim the due time in `automation_runs`, arm the next job in the same transaction, then act.
3. The checks of a run, in order: a run still works or waits, a command still waits in the mailbox (fold), the daily cap. Each gives its history row.
4. The fold: a later due time adds one to the `missed` row of the automation while its command waits.
5. The 12h rule: a job takes back a command that waited longer, joins its due time to the `missed` row and sends one push.
6. Rows that share an outcome and a reason one after the other become one row with a count.
7. Run now: the same task with `by: owner`. It counts for the daily cap.
8. Until the run task is built, the act of a run is one function that a test replaces.

## Why

This is the clock. It holds the three rules that the owner fixed: one catch-up run, no second run beside the first, and the limits.

## Acceptance check

- The bug tests below pass with a test clock.
- `bun preflight` passes.

## Tests

1. "a stop of a day starts one run for each missed time"
2. "a second run starts while the first still works"
3. "an automation fires twice after the service restarts during its fire"
4. "a command for a Mac that stays away waits for ever"
5. "run now does not count for the daily cap"
6. "an automation that fired once fires again"

## Dependencies

The automation store.
