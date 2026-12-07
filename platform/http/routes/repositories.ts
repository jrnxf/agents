// The repositories of the start form and their network levels (M4 6.15).
// The picker lists the repositories that the GitHub App reaches. Only the
// owner sets a level, here. No tool and no run reaches these routes.

import { z } from "zod"

import {
  getRepositoryNetworks,
  setRepositoryNetwork,
} from "../../db/repository-networks"
import { repositoryPattern } from "../../define"
import { remember } from "../../remember"
import { networkLevels, type NetworkLevel } from "../../sandbox/network"
import { HttpError, json, type Route } from "../router"
import { parseBody, readBody } from "./runs"

import type { Db } from "../../db/pool"
import type { GitHubClient, GitHubRepository } from "../../github/app"
import type { ApiRepository, RepositoriesResponse } from "../api-types"

// No data supports 1m: it trades a new repository that shows late against
// one GitHub call for each open of the form. A failure is not kept, so
// "Try again" in the form asks GitHub again.
const LIST_MS = 60_000

const networkBody = z.strictObject({
  level: z.enum(networkLevels as [NetworkLevel, ...NetworkLevel[]]),
})

export function repositoryRoutes(deps: {
  db: Db
  /** With none, the GitHub App is not set up, and the list gets 503. */
  github?: Pick<GitHubClient, "repositories">
}): Route[] {
  const { github } = deps
  const list = remember(
    async () => {
      if (github === undefined) throw notSetUp()
      return github.repositories()
    },
    LIST_MS,
    { failMs: 0 },
  )

  return [
    {
      method: "GET",
      path: "/api/repositories",
      async handler() {
        let found: GitHubRepository[]
        try {
          found = await list("")
        } catch (error) {
          if (error instanceof HttpError) throw error
          throw new HttpError(
            503,
            "unavailable",
            "GitHub did not give the repository list. Try again soon.",
          )
        }
        const levels = await getRepositoryNetworks(
          deps.db,
          found.map((repository) => repository.fullName),
        )
        const repositories = found.map((repository): ApiRepository => ({
          name: repository.fullName,
          private: repository.private,
          description: repository.description,
          pushedAt: repository.pushedAt,
          network: levels.get(repository.fullName) ?? "limited",
        }))
        const body: RepositoriesResponse = { repositories }
        return json(body)
      },
    },
    {
      method: "PUT",
      path: "/api/repositories/:owner/:name/network",
      async handler({ params, request }) {
        const repository = `${params.owner ?? ""}/${params.name ?? ""}`
        if (!repositoryPattern.test(repository)) {
          throw new HttpError(
            400,
            "bad_request",
            `"${repository}" is not a repository name (owner/name).`,
          )
        }
        const { level } = parseBody(networkBody, await readBody(request))
        await setRepositoryNetwork(deps.db, repository, level)
        return json({ repository, network: level })
      },
    },
  ]
}

function notSetUp(): HttpError {
  return new HttpError(
    503,
    "unavailable",
    "The GitHub App is not set up, so the service cannot list repositories.",
  )
}
