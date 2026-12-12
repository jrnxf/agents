# The pull request outcomes

Wave 1. Spec: [run outcomes](../spec.md), section 5.1.

## What

1. Migration `0066_pull_request_times.sql`: add `merged_at` and `closed_at` (`timestamptz`, null) to `pull_request_states`. Take the next free number on `main` and the open branches.
2. Add `mergedAt` and `closedAt` to the GraphQL pull request read in `platform/tickets/github.ts`, and store them in `writePullStates` (`platform/db/pull-states.ts`). The thread feed path stores them too.
3. Add the graphile-worker cron task `outcomes:pull-states`, every 15m, in `platform/triggers/queue.ts`. It reads each pull request that a workspace row names and that is not final: no stored row, `open`, or `closed` with `closed_at` in the last 7d. One read per repository per tick.
4. A failed read writes one log line with the repository and the error, and stores nothing.
5. With no GitHub App, the task is not in the task list.

## Why

A run keeps the URL of its pull request, but not whether it merged (spec fact 18). The owner had to ask GitHub for each one.

## Acceptance check

- The bug test below passes.
- On a local service with the App keys, one tick stores the state, `merged_at` and `closed_at` of each pull request of the history.
- `bun preflight` passes.

## Tests

1. "a merged pull request of an agent shows as open"

## Dependencies

None.

With option B of decision 1, this task does not change: the sweep is the repair for a lost event.
