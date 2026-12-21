# The repeat push rule

Status: built in PR 328.

Wave 2. Spec: [findings](../spec.md), section 5.5.

## What

1. The executor reads the outcomes of the sightings of a run when the run ends, and puts them in its end notice.
2. The notifier sends no push for a passed run with `notify: true` when the run has one or more sightings and each one is a `repeat`.
3. The push of a run with a `reopened` sighting starts its body with "Back after a fix: ".
4. A run with no sighting keeps the rule of today.
5. SPEC.md 5.12 gets the rule.

## Why

The two flaky tests of spec section 2 sent 7 pushes. With this rule they send 2. The platform holds the rule, so a model cannot break it.

## Acceptance check

- The two bug tests below pass.
- `bun preflight` passes.

## Tests

1. "a repeat of a flake sends a push each time"
2. "a fixed failure that comes back sends no push"

## Dependencies

The findings store. It touches `platform/notify/notifier.ts`, as the handoff task does.

## Changes to the plan

1. "Back after a fix: " goes before the result sentence, on the first line. The handoff line stays the second line, as it is. So a push with both reads "Back after a fix: <sentence>" and then "<label>: tap to hand it to <agent>." A reopened run with no sentence starts with "Back after a fix.".
2. The executor reads the outcomes only for a passed run that asks for a push. When the read fails, it logs the failure and the push goes out as for a run with no finding. A lost push is worse than one more push.
3. The two bug tests run in `platform/runs/executor.test.ts`, through the store, the executor and the notifier. The store gets `sightingOutcomesOfRun`.
