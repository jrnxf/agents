// The check of the tools that the child reports in system:init (spec 5.11).
// The child must see exactly the tools of the definition. A tool that the
// definition does not hold could run with no policy of the agent, and a
// missing tool means that the child does not run the agent we defined.

import { toSdkName, type Agent } from "../define"
import { structuredOutputTool } from "./policy"
import { BUILTIN_INIT_NAMES } from "./sandboxed"

export type InitCheck =
  | { ok: true }
  | { ok: false; missing: string[]; extra: string[]; message: string }

/**
 * With `builtins`, the child runs in the sandbox, and its built-in tools
 * are on too (M4 6.3).
 */
export function expectedSdkTools(agent: Agent, builtins = false): string[] {
  const names = agent.tools.map((tool) => toSdkName(tool.name))
  if (builtins) names.push(...BUILTIN_INIT_NAMES)
  if (agent.result) names.push(structuredOutputTool)
  return [...new Set(names)].toSorted()
}

export function checkInitTools(
  agent: Agent,
  tools: readonly string[],
  builtins = false,
): InitCheck {
  const expected = new Set(expectedSdkTools(agent, builtins))
  const actual = new Set(tools)
  const missing = [...expected].filter((name) => !actual.has(name)).toSorted()
  const extra = [...actual].filter((name) => !expected.has(name)).toSorted()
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
