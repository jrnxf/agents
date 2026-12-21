# The Tickets card

Status: built in PR 339.

Wave 3. Spec: [retry a ticket from its workspace](../spec.md).

## What

1. Build a mock of the retry row on a rally page, from the components of the app, with real states: a continue that can run, a continue that cannot (workspace gone), a memory kill, a spend limit. The owner picks one design before the build. Done: the owner picked it on 2026-12-14.
2. The service sends the facts of the failed attempt with each claim at `needs_human`: the cost, the cap and its retry range, the cause, the memory limit, the keep time, and why a continue cannot run.
3. In the "Needs you" dialog of the home screen, build the design of spec 5: the run link, the branch, the Model, Spent and Workspace tiles, the red cause box, and the buttons Drop, Cap, Retry fresh and Continue attempt N.
4. The word on screen for a release is "Drop", in the button, the confirm and the status. The claim state, the route and the blocker card keep "release".
5. No "Loading..." text. A pending retry keeps the size of its button.

## Why

The owner retries from the Tickets card. The card must show when a continue is possible and why not (spec 5).

## Acceptance check

- The owner picked the mock.
- On a local build, drive the card with `chrome-devtools-axi`: continue a failed ticket, retry one fresh, and raise the spend cap. Take one or two screenshots.
- `bun preflight` passes.

## Tests

No browser test unless one scores 60 or more (`docs/testing.md`). The service tests of the continue and the cap cover the risk.

## Dependencies

[The continue](01-continue-retry.md), [the spend cap of a run](03-run-spend-cap.md), and the owner's pick of the mock.
