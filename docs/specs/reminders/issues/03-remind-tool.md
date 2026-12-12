# The remind tool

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
