# The mode of a subagent's call

Status: not built. It waits for a Claude Agent SDK that ties a hook to the tool call that the tool server gets.

Follow-up of PR 653. Spec: [tools for threads](../spec.md), section 5.4 (the paragraph on `allowedTools`) and rule 14.

## What

1. Tie each call of a thread tool to the agent that made it. The PreToolUse hook carries `tool_use_id` and, for a subagent, `agent_id`. The tool server gets the call without either. When the SDK passes the `tool_use_id` (or the agent) to the MCP call, the runner keeps the mode of each hook by that id and checks the call against the mode of its own agent.
2. Remove the rule "the hook of a subagent only narrows" from the Claude driver (`modeHook` in `runner/drivers/claude/driver.ts`) once item 1 holds. Each agent then has its own mode, and no hook changes the mode of another agent.
3. Update the spec paragraph on `allowedTools` to say that the mode of a call is the mode of the agent that made it.

## Why

PR 653 keeps one mode for the turn. A hook of the main agent sets it. A hook of a subagent only narrows it, so a wider subagent cannot open a call of a main agent in plan.

The reverse race stays open. A subagent runs in `plan` (its `AgentDefinition.permissionMode`), and the main agent runs in `default`. A hook of the main agent lands between the hook of the subagent and its call. Then the call of the subagent runs in `default`.

The re-check of PR 653 ruled this low priority:

- The call gets nothing that the main agent cannot already do.
- The owner's mode still caps every call.
- The tool server cannot tell which agent called, so no fix exists with the SDK of today.

## Acceptance check

- A subagent in `plan` whose call follows a hook of the main agent in `default` gets the refusal of plan mode.
- A main agent in `plan` with a subagent in `default` still gets the refusal.
- `bun preflight` passes.

## Tests

1. "a call of a plan subagent after a hook of the main agent is refused" (fake query, as the PR 653 test in `runner/mcp/server.test.ts`).
