# The findings tools

Status: built in PR 329.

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

## Changes to the plan

1. The executor binds the field with `createRunFindings` in `platform/findings/run-findings.ts`, as it binds `reminders` with `createRunReminders`. That file turns a `FindingError` of the check into a `ToolError`.
2. The reconcile reads the sighting with a new query, `findReported` in `platform/db/findings.ts`. It locks nothing.
3. `findings.list` takes one `state`, or none for `open` and `known`.
4. A second test guards "a refused report fails the run instead of telling the model": a refusal of the check must reach the model as a `ToolError`.
