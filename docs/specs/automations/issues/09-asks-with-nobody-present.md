# Asks with nobody present

Status: planned.

Wave 2. Spec: [automations](../spec.md), section 5.9.

## What

1. The run tracker sets a run to `waits` when its turn opens an approval or a question, and back when the owner answers, with the time it waited.
2. The list and the detail view read "Waits on you" with the age and the ask.
3. While a run waits, each later due time is `skipped` with the reason "waits on you" (the fire task has the check).
4. One job sends one more push each 24h while the ask is open. It stops when the ask closes.
5. The runner checks the mode of a command of an automation against the owner's default again, and refuses a wider one.

## Why

The owner decided that an ask waits with no limit. The cost of the wait must be visible.

## Acceptance check

- The bug tests below pass with a test clock.
- `bun preflight` passes.

## Tests

1. "an automation starts a second run while its first waits on the owner"
2. "an ask that waits for three days sends one push"
3. "an answered ask keeps the automation at Waits on you"

## Dependencies

The run on a runner.
