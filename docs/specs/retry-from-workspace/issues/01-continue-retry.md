# The continue

Status: built in PR 305.

Wave 1. Spec: [retry a ticket from its workspace](../spec.md).

## What

1. `POST /api/ticket-claims/retry` takes `from: "continue" | "fresh"`. The default is `"fresh"`.
2. For `continue`, `retryTicket` (`platform/tickets/retry.ts`) runs the checks of today, then checks the failed run: state `failed`, a session id, a saved mapper state, a `kept` workspace row of the repository of the claim. Each failed check refuses with its reason: `not_failed`, `no_session`, `workspace_gone`.
3. Move the "from the failed step" part of `platform/controls/retry.ts` (the reused steps and events, the fork, the hold of the source workspace) into one shared function. The generic retry and the ticket retry both call it. The generic retry still refuses a ticket run.
4. When the failed run has no failed step, go on after the last stored step, with all stored steps reused.
5. The new run keeps the trigger `ticket` with the new attempt, sets `retry_of` to the failed run and takes its `chain`. The claim move stays in the transaction of the submit.
6. `branchOfCopy` (`platform/runs/workspace.ts`) gives a ticket run the branch of its own attempt, and the copy takes no GitHub record of its source.
7. The first message is the sentence of the failure class (spec 4.3), not the retry prompt.
8. Update the retry text of [the ticket loop spec](../../ticket-loop.md) 5.3 and `docs/agents.md`.

## Plan changes in the build

1. The workspace check accepts each row of the repository that is not removed and not in a copy, not only a `kept` row. A run that just ended can still have a live row, because the end notifies before the row is kept. A row in a copy (`copy_pending`) is refused with `workspace_gone`: its copy failed, so it holds no work.
2. The shared function (`platform/controls/step-fork.ts`) builds the fork: the reused steps and events, the saved stream state and the step. The hold of the source workspace stays in the claim transaction (`retryTicketClaim`), which locks and holds the row with the existing `lockWorkspaceIn` and `holdWorkspaceIn`.
3. The trigger detail of the new run has `from: "continue"`, `continuesAttempt`, `step`, `reusedSteps` and `cause`. The cause (`memory`, `run_spend`, `platform`, `other`) picks the first message, so the failure text never reaches the model. A memory kill from before the memory record counts by its exit code 137.
4. The transcript marker says "Continues run #N from step S".
5. When the copy fails, the message of the failed run ends with "Retry it fresh.".

## Why

The three failed builder attempts cost 20.08 USD, and each fresh retry did their work again (spec 2.1). The fork and the copy already work for runs that are not ticket runs.

## Acceptance check

- A continue of a failed ticket attempt in the fake service opens its pull request from `agent/<agent>/issue-<n>-<attempt + 1>`, and the merge moves the claim to `done`.
- A request with no `from` makes a fresh attempt, as today.
- `bun preflight` passes.

## Tests

Each test carries its bug name:

1. "a continued attempt pushes to the branch of the failed attempt, and its merge never closes the claim"
2. "a ticket that failed by a platform bug can only retry fresh"
3. "a continue strands the claim in running"

## Dependencies

None. The spend cap of a run also changes the retry body. Expect a small conflict in `platform/http/routes/tickets.ts`.
