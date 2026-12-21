# Pause the pool and hold its runs

Status: built in PR 299.

Wave 2. Spec: [credential health](../spec.md), sections 4.3 and 4.4.

## What

1. In the `failed` case of the executor, after the plan rejection and before `fail`: make the cause, and if `isCredentialRefusal(cause)`, call `credentialHealth.pause`.
2. A run with a session id: open the credential pause approval of spec section 4.4 (`budget:credential`, `resumeAt` null), move the run to `waiting`, and pause its workspace. Reuse the path of the plan rejection.
3. A run with no session id: fail it as today.
4. In `claim`, before the budget check: hold a new run of a paused pool (spec section 4.3). Release its room and set no recheck timer.
5. In `claim`, for a resume: hold the resume of a run of a paused pool.
6. `Executor.hold` and `holdReason` give the credential hold of spec section 4.3.
7. The executor sends a `credential` notice to its listeners when `pause` opened a new row. The push task reads it.

## Why

This is the core of the build. Without it, a dead token fails each run of the pool, one by one, as on Dec 4 and 5.

## Acceptance check

- The tests below pass, with the fake runner and a real Postgres.
- A run of the `api` pool starts while the `plan` pool is paused.
- `bun preflight` passes.

## Tests

1. "ten runs fail one by one on one revoked token": after the first 401, the next queued runs of the pool stay `queued`.
2. "a run live at the first 401 loses its work": the run is `waiting` with a `budget:credential` approval, not `failed`.
3. "a 401 of the plan pool stops the api pool".
4. "a paused pool sends a budget push for its held runs": the credential hold comes first.

## Dependencies

01 the pause store.

## Changes to the plan

- The hold of a run has no `requestId`. The pause row does not store it, and the `upstreamRequestId` names the refused request.
- A steer that the model never read stays as a note for the resume, as for a plan rejection. The spec did not name it.
- A deny of the credential approval stops the run also when the service has no budget config. Before, only the budget enforcer read a deny.
- A database error while the claim reads the pool of a run holds the run, and checks it again after 5s. The run must not start on a paused pool, and must not be lost.
