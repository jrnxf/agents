# The outcome numbers and the API

Wave 1. Spec: [run outcomes](../spec.md), sections 5.2 to 5.5.

## What

1. `platform/db/outcomes.ts`: one function that gives the numbers of spec 5.4 for one agent or for all agents in a window `[from, to)`, with Drizzle.
2. The time rules of spec 5.2. A wait counts once, from the first `created_at` to the last `answered_at` of its approvals. Leave out the approval that the service gives by itself (ticket loop spec 5.5): find its marker in `platform/db/approvals.ts`.
3. The handoff rules of spec 5.3: count source runs, not started runs.
4. The pull requests are distinct by (`repository`, `pull_request`) of the workspace rows.
5. `platform/http/routes/outcomes.ts` with `GET /api/outcomes` and `GET /api/agents/:id/outcomes`, both with `acceptsRunsToken: true`, added to `defaultRoutes`. The default window is the 7d up to now. A window over 366d answers 400. An unknown agent with no run answers 404.
6. The types in `platform/http/api-types.ts`.
7. Return `handoffFrom` in `ApiRun`.

## Why

The numbers exist in the stored rows, but no route gives them (spec section 3). A later weekly report agent reads the same function.

## Acceptance check

- The three bug tests below pass.
- Against a copy of the live data, builder for all time gives 31 runs or more, $56.18 or more, 14 merged, and about 53h waited on the owner (spec facts 2, 4, 11).
- `bun preflight` passes.

## Tests

1. "two approvals of one wait count the wait twice"
2. "a pull request that 4 runs of one thread touched counts as 4 pull requests"
3. "a retried handoff counts as 2 taken handoffs"

## Dependencies

The pull request outcomes (the `merged_at` column). Without it on `main`, rebase on its branch.

With option B of decision 2, this task also adds the state table and writes it in `moveRunIn`, and the time rules read that table.
