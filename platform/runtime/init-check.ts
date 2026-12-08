// The check of the tools that the child reports in system:init (spec 5.11).
// The child must see exactly the tools of the definition. A tool that the
// definition does not hold could run with no policy of the agent, and a
// missing tool means that the child does not run the agent we defined.

import { toSdkName, type Agent } from "../define"
import { pluginName, type SkillPlugin } from "../runs/agent-skills"
import { structuredOutputTool } from "./policy"
import { builtinInitNames } from "./sandboxed"

import type { NetworkLevel } from "../sandbox/network"

export type InitCheck =
  | { ok: true }
  | { ok: false; missing: string[]; extra: string[]; message: string }

/**
 * With `builtins`, the network level of the run, the child runs in the
 * sandbox, and the built-in tools of that level are on too (M4 6.3).
 */
export function expectedSdkTools(
  agent: Agent,
  builtins?: NetworkLevel,
): string[] {
  const names = agent.tools.map((tool) => toSdkName(tool.name))
  if (builtins !== undefined) names.push(...builtinInitNames(builtins))
  if (agent.result) names.push(structuredOutputTool)
  return [...new Set(names)].toSorted()
}

export function checkInitTools(
  agent: Agent,
  tools: readonly string[],
  builtins?: NetworkLevel,
): InitCheck {
  const expected = new Set(expectedSdkTools(agent, builtins))
  const actual = new Set(tools)
  // A child that leaves out WebSearch at `full` only loses search. Its
  // other tools are still those of the agent (M4 6.11).
  const missing = [...expected]
    .filter((name) => !actual.has(name) && name !== "WebSearch")
    .toSorted()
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

/**
 * The check of the skills of the agent project in `system:init` (decision
 * 0004). The plugin `shared` must be there at the folder of the run, and each
 * skill of it that the frame lists must be there as `shared:<name>`. The
 * plugin check holds also for a set with only `user-invocable: false` skills,
 * which the frame does not list. A `claude` that did not load the plugin
 * would run on with no skill and no signal, so the run fails at its start
 * instead.
 */
export function checkInitSkills(
  agent: Agent,
  plugin: SkillPlugin | undefined,
  init: Readonly<{
    skills?: readonly string[]
    plugins?: readonly Readonly<{ name: string; path: string }>[]
  }>,
): InitCheck {
  if (plugin === undefined) return { ok: true }
  const loaded = new Set(init.skills ?? [])
  const missing = plugin.listed.filter((name) => !loaded.has(name))
  const found = (init.plugins ?? []).some(
    (entry) => entry.name === pluginName && entry.path === plugin.path,
  )
  if (!found) missing.unshift(`the plugin ${pluginName} at ${plugin.path}`)
  if (missing.length === 0) return { ok: true }
  return {
    ok: false,
    missing,
    extra: [],
    message: `The skills of the agent ${agent.id} did not load in the child (missing: ${missing.join(", ")}).`,
  }
}
