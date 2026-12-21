# The one test cluster

Status: built in PR 239.

Wave 1. Spec: [sandbox memory](../spec.md).

## What

1. One test run starts one Postgres cluster.
2. Each test file gets its own database in that cluster.
3. The test file drops its database when it ends.
4. Tests stay isolated from each other.

## Why

The test helper starts one throwaway cluster for each test file (`platform/testing/postgres.ts`). On a Mac, 3 clusters were alive at once, with 878 MiB of files (spec section 2). In a sandbox, that is memory or disk of the run. Postgres stays (an owner decision, spec section 3).

## Acceptance check

- During `bun run test`, one cluster is alive.
- The pull request shows the evidence, before and after:
  1. The live cluster count.
  2. The file size of the cluster.
  3. The wall time of `bun run test`.
- `bun preflight` passes.

## Tests

No new test. The existing suite proves the isolation.

## Dependencies

None.
