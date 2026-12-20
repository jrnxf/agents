// The model, the effort and the skill that the composer picks (interactive
// session spec 5.4, 5.6). Pure, so the menus only draw what these return.
import type { ApiAgent, ApiSkill, Effort } from "@platform/http/api-types"

/** What the model menu returns. No effort sends none, and claude then uses medium. */
export type RunPick = { model: string; effort: Effort | null }

/** The effort that claude uses when a run names none (spec 5.6). */
export const DEFAULT_EFFORT: Effort = "medium"

/** The first pick of a new run: the default model of the agent and no effort. */
export function defaultPick(agent: ApiAgent): RunPick {
  return { model: agent.models[0] ?? agent.model, effort: null }
}

/**
 * The skills whose name holds the query, the names that start with it first.
 * A name of a plugin, `shared:tdd`, also starts with `tdd`. The query is the
 * text after the slash, so it never holds a space.
 */
export function filterSkills(skills: ApiSkill[], query: string): ApiSkill[] {
  const q = query.toLowerCase()
  if (q === "") return skills
  const startsWith = (s: ApiSkill) =>
    s.name.startsWith(q) || s.name.slice(s.name.indexOf(":") + 1).startsWith(q)
  const starts = skills.filter(startsWith)
  const holds = skills.filter((s) => !startsWith(s) && s.name.includes(q))
  return [...starts, ...holds]
}
