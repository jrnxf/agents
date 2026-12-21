# The plan event

Status: built in PR 526.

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

## Changes while building

- `threadPlan(turns, entries)` takes the entries of the thread log as a second argument. The last `plan` event wins over the Claude tools.
- A cancelled item counts as finished, but not as done: "1 of 4" counts only `completed` items. A plan with no open item hides when its turn ended, as a Claude plan does. A finished plan event shows while the turn that wrote it runs.
- The note shows at the top of the opened list, not on the folded line, so the folded line stays one line (thread screens spec 5.5).
- `PlanItemState` is a named type of `chat/protocol/events.ts`. The run reducer of `chat/client/run-stream.ts` ignores the `plan` event, and the plan line reads it from the entries.
- The fixture is `planEvent` in `web/src/api/fake-source/fixtures/plan.ts`: a Codex thread with two `plan` events.

## Tests

1. "the agent's plan shows an old plan after a newer plan event"

## Dependencies

None.
