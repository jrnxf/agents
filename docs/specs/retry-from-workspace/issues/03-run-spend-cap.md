# The spend cap of a run

Status: built in PR 306.

Wave 1. Spec: [retry a ticket from its workspace](../spec.md).

## What

1. A migration, numbered after the last one on `main`, adds `runs.max_usd`, numeric, nullable. Null means the cap of the agent. It is 0067: the open credential health pull request (#298) already takes 0066. The one of the two that merges second must take a number after the other.
2. `POST /api/ticket-claims/retry` takes `maxUsd`. It must be at least `limits.maxUsd` of the agent and at most 4 times that value. Else the route answers 400.
3. `modelProxyRun` (`platform/model-proxy/proxy.ts`), the spend limit message (`modelSpendLimitMessage` in `platform/runs/executor.ts`) and the `run_spend` failure cause read the cap of the run first.
4. The `run_spend` failure cause names both settings: the cap of the retry (`maxUsd`, a setting with `where: "retry"`) and `limits.maxUsd` of the agent.
5. The API of a run shows its cap.

## Why

Run 19 failed at its spend limit of 10 USD. To retry it with more, the owner had to edit the agent file and deploy (the builder has 25 USD now). The owner asked to raise the cap in the retry itself.

## Acceptance check

- A retry with `maxUsd: 30` on an agent with a cap of 25 runs with 30, and the next fresh retry with no `maxUsd` runs with 25.
- `bun preflight` passes.

## Tests

Each test carries its bug name:

1. "the raised cap of a retry does not apply"

## Dependencies

None. The continue also changes the retry body. Expect a small conflict in `platform/http/routes/tickets.ts`.
