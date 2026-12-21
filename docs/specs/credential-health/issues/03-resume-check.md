# The resume check

Status: built in PR 300.

Wave 2. Spec: [credential health](../spec.md), section 4.5.

## What

1. A live check first, before the code relies on it: does `POST /v1/messages/count_tokens` with the OAuth headers answer 401 for a bad plan token, and 2xx for a good one? Add it to `bun run test:live`. Use the plan token that the live tests already read for the 2xx, and a made-up token for the 401. Never print a token. Write the result in this file under "Changes to the plan". If the answer is no, use `POST /v1/messages` with `max_tokens` 1 on the cheapest model.
2. Move the code that sets the credential headers of a request out of `platform/model-proxy/proxy.ts` to a shared module. The proxy and the check both call it.
3. `credentialHealth.check(pool, by)` of spec section 4.5: one call, a 10s time limit, and only a 2xx resumes.
4. The resume, in the order of spec section 4.5: close the row, approve each open `budget:credential` approval of the pool as `service`, call `wake()`, and send a `credential` resume notice.
5. `recover` runs the check for each open pause at the start of the service.
6. A 30m timer runs the check while a pool is paused.
7. `POST /api/credentials/:pool/check` and `GET /api/credentials`, with `ApiCredentialPause` in `platform/http/api-types.ts`. Add both to the route table of `SPEC.md` 5.14.

## Why

A restart alone must not resume the pool: a restart with the same dead token would fail the queue again. A network error must not resume it either.

## Acceptance check

- The live check result is in this file.
- The tests below pass, with a fake model API.
- `bun preflight` passes.

## Tests

1. "a pool stays paused after a new token": a start with a check that answers 200 resumes the pool, and the held runs start in order.
2. "a restart with the same dead token resumes the pool": a check that answers 401 keeps the pause.
3. "a pool resumes on a check that never reached the API": a time-out or a 500 keeps the pause.
4. "a paused run stays waiting after the resume": its `budget:credential` approval is approved, and the run resumes on its session.

## Dependencies

01 the pause store. 02 pause and hold for test 4.

## Changes to the plan

- The live check, on 2026-12-12: `count_tokens` with a made-up token answered 401 `authentication_error`, with the OAuth headers and with `x-api-key`. So the check uses `count_tokens`. `tests/live/credential-check.live.ts` holds the check. Its 2xx half needs `CLAUDE_CODE_OAUTH_TOKEN` and was not run in this build: the shell of the build had no token. Not checked: the answer for a revoked token, as opposed to a made-up one.
- `recover` reads the open pauses only. The start of the service calls `checkAll` after the recovery of the runs, and does not wait for it. So a check that waits 10s does not hold up the start, and the resume finds the recovered runs.
- A pool with no credential stores `"missing"` as the check result. It changes nothing else, as the owner decided.
- The approvals have no "answered by" column. The resume approves them through `answerApproval` with no note, as the budget timer does.
- The resume notice carries `at` and the counts of the waiting runs, which the resume push of issue 04 needs. The counts are read before the resume, so the runs that it starts are in them.
- A check while one runs for the same pool gets the answer of that one, so "Check now" and the timer make one call.
