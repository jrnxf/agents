// The skill lists (interactive session spec 5.4, 6.1). The start dialog reads
// the list of an agent, at the head of the default branch. The composer of a
// run reads the list of the run, at the base commit of its chat.

import {
  SkillListError,
  type SkillList,
  type SkillLists,
} from "../../runs/skills"
import { HttpError, json, type Route } from "../router"

import type { SkillsResponse } from "../api-types"

const statusOf = {
  not_found: [404, "not_found"],
  no_repository: [404, "not_found"],
  no_commit: [409, "conflict"],
  gone: [404, "not_found"],
  unavailable: [503, "unavailable"],
} as const

async function answer(read: Promise<SkillList>): Promise<Response> {
  try {
    const { commit, repositorySkills, skills } = await read
    const body: SkillsResponse = {
      commit,
      repositorySkills,
      skills: skills.map(({ name, description, source }) => ({
        name,
        description,
        source,
      })),
    }
    return json(body)
  } catch (error) {
    if (!(error instanceof SkillListError)) throw error
    const [status, code] = statusOf[error.reason]
    throw new HttpError(status, code, error.message)
  }
}

export function skillRoutes(deps: { skills: SkillLists }): Route[] {
  return [
    {
      method: "GET",
      path: "/api/agents/:id/skills",
      handler: ({ params }) => answer(deps.skills.ofAgent(params.id ?? "")),
    },
    {
      method: "GET",
      path: "/api/runs/:id/skills",
      handler: ({ params }) => answer(deps.skills.ofRun(params.id ?? "")),
    },
  ]
}
