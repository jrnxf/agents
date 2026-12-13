# The findings tools

Wave 2. Spec: [findings](../spec.md), section 5.7.

## What

1. `findings.report`, `findings.list` and `findings.update` in `platform/tools/findings.ts`, exported from `platform/tools/index.ts` as `findings`, with the input and the effect of spec section 5.7.
2. A new `findings` field of the tool context in `platform/define/tool.ts`. The executor binds it to the run and its agent, as it binds `reminders`. The input of no tool names a run or an agent.
3. `findings.report` has a `reconcile`: a sighting of this run and this key means the call took effect.
4. Each refusal is a `ToolError` that tells the model what to change.
5. The descriptions carry the two sentences of spec section 5.7 on the signature and the detail.
6. `docs/agents.md`: add the three tools to "Built-in tools", with an example of `ci-triage` and its `policy`.

## Why

This is how an agent reports what it found and reads what other runs found.

## Acceptance check

- The bug test below passes.
- A new tool needs its MCP tool name in the `system:init` line of each recording of an agent that has it. Add the tools to no recorded fixture agent unless a test needs them.
- `bun preflight` passes.

## Tests

1. "an agent reports a finding for another agent's run"

## Dependencies

The findings store.
