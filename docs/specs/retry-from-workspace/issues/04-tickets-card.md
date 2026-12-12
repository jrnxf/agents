# The Tickets card

Wave 3. Spec: [retry a ticket from its workspace](../spec.md).

## What

1. Build a mock of the retry row on a rally page, from the components of the app, with real states: a continue that can run, a continue that cannot (workspace gone), a memory kill, a spend limit. The owner picks one design before the build.
2. In `web/src/components/tickets-card.tsx`, the split button of a ticket that needs the owner:
   - The main button is "Continue attempt N" when a continue can run, else "Retry fresh" with the reason in its tooltip.
   - The menu: "Continue" and "Fresh" first, then the models of model pick 7 (the step-up mark on fresh only), then "Spend cap…".
3. One grey line of facts for the failed attempt: the reason, the cost, the step, the keep time of the workspace, and after a memory kill the peak and the limit.
4. The attempts line shows "attempt 2, continues attempt 1".
5. No "Loading..." text. A pending retry keeps the size of the button.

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
