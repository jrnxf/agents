// The check of the tools that the child reports in system:init (spec 5.11).
// The child must see exactly the tools of the definition. A tool that the
// definition does not hold could run with no policy of the agent, and a
// missing tool means that the child does not run the agent we defined.

import { toSdkName, type Agent } from "../define"

// The SDK tool that carries the structured result of a run.
const structuredOutputTool = "StructuredOutput"

export type InitCheck =
  | { ok: true }
  | { ok: false; missing: string[]; extra: string[]; message: string }

export function expectedSdkTools(agent: Agent): string[] {
  const names = agent.tools.map((tool) => toSdkName(tool.name))
  if (agent.result) names.push(structuredOutputTool)
  return [...new Set(names)].sort()
}

export function checkInitTools(
  agent: Agent,
  tools: readonly string[]
): InitCheck {
  const expected = new Set(expectedSdkTools(agent))
  const actual = new Set(tools)
  const missing = [...expected].filter((name) => !actual.has(name)).sort()
  const extra = [...actual].filter((name) => !expected.has(name)).sort()
  if (missing.length === 0 && extra.length === 0) return { ok: true }
  const parts = [
    missing.length > 0 ? `missing: ${missing.join(", ")}` : null,
    extra.length > 0 ? `extra: ${extra.join(", ")}` : null,
  ].filter((part) => part !== null)
  return {
    ok: false,
    missing,
    extra,
    message: `The tools of the child do not match the agent ${agent.id} (${parts.join("; ")}).`,
  }
}
