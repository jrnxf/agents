# The schemas and the version

Status: built in PR 427.

The runner now serves `/v1/info`. The hub still needs sign-in and pairing.

Wave 1. Spec: [thread protocol](../spec.md), sections 5.10 and 9.

## What

1. One whole number, `PROTOCOL_VERSION = 1`, in `chat/protocol`.
2. The type of the answer of `GET /v1/info`: the kind of the source (`runner` or `hub`), its id, its name, and the lowest and the highest version that it speaks. A type and its schema only. No route.
3. A zod 4 schema for each stored event, each delta and each frame of the session stream and the run stream that exists today (`chat/protocol/events.ts`, `session.ts`, `stream.ts`).
4. The type checker proves that each schema and its hand-written type are equal, in both directions. A change to one without the other fails `bun run typecheck`.
5. One function that checks an incoming stored event. An event of a type that the schema does not know passes as unknown and keeps its data (spec rule 7). It is not an error.
6. The schemas live in `chat/protocol`, beside the types, with no import from outside `chat/` other than zod.

## Why

The owner's pick for the wire says: "Add runtime schemas and a version number." Today nothing checks a message at run time. Each later issue adds its schemas in the same style.

## Acceptance check

- Each event of each recording under `tests/fixtures/sdk`, after the fake runner maps it, passes the schemas (spec section 9, item 1).
- `bun preflight` passes. The run page and the browser tests do not change.

## Tests

1. "a recorded run has an event that the schema refuses" (each recording maps to events that pass).
2. "a new event type from a newer runner breaks an older reader" (an unknown type passes as unknown, with its data).

## Dependencies

None.
