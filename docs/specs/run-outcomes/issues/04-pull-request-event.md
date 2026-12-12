# The pull request event

Only with option B of decision 1. Spec: [run outcomes](../spec.md), section 5.7.

## What

1. In the receive steps (`platform/triggers/webhook.ts`), add a platform step for the `pull_request` event of the `github` source, as the `sub_issues` step does.
2. For the actions `closed` and `reopened`, store the state, `merged_at` and `closed_at` of the pull request. `closed` with `merged: true` is merged.
3. Store only a pull request that a workspace row names. Write nothing for any other.
4. Write one log line per delivery: `Delivery: outcomes, id <id>, outcome stored.` or `outcome ignored.`
5. `docs/host.md` step 5: add "Pull request" to the events, and say what it is for.

## Why

The state reaches the page in seconds, not in up to 15m.

## Acceptance check

- The bug test below passes.
- `bun preflight` passes.
- The owner step: subscribe the App to "Pull request". Then merge a test pull request of a run and see its state on the agent page within 1m.

## Tests

1. "a pull request that a run did not open is stored"

## Dependencies

The pull request outcomes.
