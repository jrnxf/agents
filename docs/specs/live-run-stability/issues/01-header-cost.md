# The header cost only goes up

Status: built in PR 312.

Wave 1. Spec: [a live run page that does not flicker or jump](../spec.md), 4.5 and decision 1.

## What

1. While a run is live, the header shows the settled spend: the replies that ended. It does not add the worst-case reserve of open model requests.
2. The reserve shows as a second figure in a tooltip on the cost ("up to $3.55 while a request is open").
3. The service sends the two figures apart. Today `model.spend` sends one `usd` (`spendOf`: spent + held, `platform/model-proxy/proxy.ts`). Add `spentUsd` and `heldUsd`, and keep `usd` for the budget check and old clients.
4. `liveTotals` (`web/src/api/transcript.ts`) takes the settled figure. The figure the page shows never goes down while the run is live: keep the highest settled value seen.
5. The cost updates at most twice a second, with tabular figures.

## Why

The header showed $3.51 → $0.75 → $3.55 in 42ms, and $0.78 for 850ms (spec 2.1). The low value is the real spend. The high value adds a reserve for `max_tokens: 128000` on each open request, and the reserve drops to 0 in the gap between two requests. Microsoft: "Always increase progress monotonically." Stripe keeps `available` and `pending` apart.

## Acceptance check

- In the fake service, a run with two model requests and a tool call between them shows a header cost that never goes down.
- The tooltip shows the reserve while a request is open, and no reserve between requests.
- The budget check refuses at the same point as before.
- `bun preflight` passes.

## Tests

1. "the header cost drops between two model requests"

## Dependencies

None. The owner picked option (b) of decision 1: spend, with the reserve in a tooltip.
