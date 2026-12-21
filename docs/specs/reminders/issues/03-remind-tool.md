# The remind tool

Status: built in PR 278.

Wave 2. Spec: [reminders](../spec.md), sections 4.3, 4.6 and 4.7.

## What

1. `remind` in `platform/tools/remind.ts`, exported from `platform/tools/index.ts`, with `effect: "write"` and the input of spec section 4.7.
2. The `at` parser: ISO 8601 with an offset, or a duration such as `20m`, `2d`, `1d6h`. Put it in a file with no npm imports, so the CLI can use it too.
3. A wake from the tool targets only `ctx.agent.id`.
4. The dedupe key: `ctx.toolCall.id`, or the model's `key`. A second call with the same key returns the first row.
5. The caps: 20 pending per agent, and chain depth 3. The depth of run A comes from the reminder that started it.
6. Each refusal is a `ToolError` that tells the model what to change.
7. The tool description tells the model to write pointers in the note, not tool output.
8. `docs/agents.md`: add `remind` to the built-in tools, with an example and the `policy` note.

## Why

This is how an agent sets a follow-up without a live process.

## Acceptance check

- The bug tests below pass.
- A new tool needs its MCP tool name in the `system:init` line of each recording of an agent that has it. Add the tool to no recorded fixture agent unless a test needs it.
- `bun preflight` passes.

## Tests

1. "a replayed tool call sets two reminders"
2. "an agent that reminds itself wakes forever"
3. "a wake with a bad input fails days later and not at once"
4. "an agent wakes another agent"

## Dependencies

The reminder store.

## Changes to the plan

1. The tool name is `reminders.set`, and the export stays `remind`. A tool name must have the form `server.tool` with one dot, so `remind` alone is refused. The `policy` key is `"reminders.set"`.
2. The tool reaches the service through a new `reminders` field of the tool context, which the executor binds to run A and its agent, as it binds `store`. The input has no agent field and is strict, so a call cannot name another agent.
3. A replay is found by its key before any check, so a replay after the cap was reached still returns its first row. The result has a `status`, so the model sees when that row was cancelled or has fired.
4. A push reminder also stores a chain depth (run A's depth plus 1), but only a wake is refused at the cap. A push cannot start a run, so it cannot make a loop.
5. A time with no offset is refused, since the run has no clock of the owner to read it in. An offset is written with a colon (`+01:00`).
6. The table keeps a key unique per run, so the tool looks for a key in run A and in the runs that run A retries or follows up. The chain depth walks the same line back to the run that a reminder started. Without the walk, a retry of a run at depth 3 would start at depth 0, and the cap would not hold.
7. A duration counts from when the call runs. A `write` tool asks the owner first, so "20m" counts from the approval, not from the request. The tool description says so. An agent that needs an exact time without approval sets `policy: { "reminders.set": "auto" }`.
