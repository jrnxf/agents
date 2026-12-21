# The pause store

Status: built in PR 298.

Wave 1. Spec: [credential health](../spec.md), sections 4.1 and 4.2.

## What

1. The migration `credential_pauses` of spec section 4.2, with its unique partial index. Take a number above every migration on `main`.
2. The Drizzle table in `platform/db/schema.ts`, and query functions in `platform/db/credential-pauses.ts`: open a pause (`ON CONFLICT DO NOTHING`, returns whether it opened one), read the open pauses, store a check, close a pause.
3. `isCredentialRefusal` in `platform/runs/failure-cause.ts`, as spec section 4.1 writes it.
4. The module `platform/runs/credential-health.ts` with `paused`, `pause`, `recover` and `close` (spec section 4.2). `check` comes in the resume check task. The module keeps the open pauses in memory, and writes Postgres first.
5. `main.ts` makes the module and passes it to the executor. Nothing reads it yet.

## Why

Every later task reads the pause. The unique index makes two 401s at the same time open one pause, so only one push goes out.

## Acceptance check

- The tests below pass against a real Postgres.
- `bun preflight` passes.

## Tests

1. "two runs that get a 401 at the same time open two pauses"
2. "a forged 401 in the result of a sandbox counts as a credential refusal": a cause with layer `model_api` and status null is not a refusal.
3. "a 402 refusal of the model proxy counts as a credential refusal": a cause with layer `model_proxy` is not a refusal.
4. "an error event of type authentication_error in a 200 stream is missed": status 200 with error type `authentication_error` is a refusal.

## Dependencies

None.
