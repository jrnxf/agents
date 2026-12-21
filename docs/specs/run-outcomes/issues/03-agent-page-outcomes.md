# The agent page outcomes

Status: not built.
The host serves `GET /api/outcomes` and `GET /api/agents/:id/outcomes` (PR 308), but no web code reads them: `web/src/routes/agent.tsx` has no strip.

Wave 2. Spec: [run outcomes](../spec.md), section 5.6.

## What

1. A strip of numbers at the top of the Runs tab in `web/src/routes/agent.tsx`, above the runs toolbar (decision 4): runs, cost with dollars per merged pull request, pull requests merged, closed and open, time waited on the owner with time worked and queued, and handoffs. TanStack Query on `GET /api/agents/:id/outcomes`.
2. The window control at the end of the strip: 7d, 30d, all, with 7d as the default (decision 3).
3. The strip wraps at phone width, with no horizontal scroll.
4. A skeleton in the shape of the final layout while the numbers load. No "Loading..." text, and no layout shift.
5. Times as days, hours and minutes, with no space before a unit (`2d 5h`, `10h 47m`, `18m`), `—` for dollars per merged pull request with 0 merged, handoffs as `offered / taken`.

## Why

The owner did not see the merge rate, the wait on approvals or the handoffs of an agent (spec facts 4, 11, 8).

## Acceptance check

- The builder page and the ci-triage page show the numbers of spec section 8, on a local build with a copy of the live data.
- One or two screenshots in the pull request, at phone and desktop width.
- `bun preflight` passes.

## Tests

None. A browser test of the numbers scores under 60: the numbers are tested at the query level in the outcome numbers task.

## Dependencies

The outcome numbers and the API.
