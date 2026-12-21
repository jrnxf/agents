# The plan event

Wave 1. Spec: [more drivers](../spec.md), sections 5.9 and 7.5.

## What

1. The `plan` event of spec section 5.9 in `chat/protocol/events.ts` and `chat/protocol/schema.ts`: `items` of `{text, state}`, and an optional `note`. The state is `pending`, `in_progress`, `completed` or `cancelled`. Add it to the stored event union and to the type proofs.
2. `chat/client/plan.ts` reads the last `plan` event of the thread. A thread with no `plan` event reads the Claude task tools, as now.
3. The plan line (`web/src/components/thread/thread-plan-line.tsx`) shows a `cancelled` item struck out, and the `note` under the title.
4. A fixture in the fake source (`web/src/api/fake-source/fixtures/`) with a `plan` event, so the dev build shows it.

## Why

Codex and ACP give the agent's plan as a notification, not as a tool call. One event gives the screen one shape. A new event type keeps the version (protocol rule 7).

## Acceptance check

- A thread log with two `plan` events shows the items of the second one only.
- A Claude thread with no `plan` event shows its `TodoWrite` plan as before.
- `bun preflight` passes.

## Tests

1. "the agent's plan shows an old plan after a newer plan event"

## Dependencies

None.
