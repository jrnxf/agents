// The repositories of the start form and their network levels (M4 6.15).
// The picker lists the repositories that the GitHub App reaches. Only the
// owner sets a level, here. No tool and no run reaches these routes.

import { z } from "zod"

import {
  getRepositoryNetworks,
  setRepositoryNetwork,
} from "../../db/repository-networks"
import { repositoryPattern } from "../../define"
import { createWorkflowScanner } from "../../github/workflows"
import { remember } from "../../remember"
import { networkLevels, type NetworkLevel } from "../../sandbox/network"
import { HttpError, json, type Route } from "../router"
import { parseBody, readBody } from "./runs"

import type { Db } from "../../db/pool"
import type { GitHubClient, GitHubRepository } from "../../github/app"
import type {
  ApiRepository,
  RepositoriesResponse,
  RepositoryWorkflowsResponse,
} from "../api-types"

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
  github?: Pick<GitHubClient, "repositories" | "request">
}): Route[] {
  const { github } = deps
  const scan = github === undefined ? undefined : createWorkflowScanner(github)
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
      // The workflow warning of the start form (S12). The form shows no
      // warning on a failure, and says that the check failed.
      method: "GET",
      path: "/api/repositories/:owner/:name/workflows",
      async handler({ params }) {
        const repository = repositoryParam(params)
        if (scan === undefined) throw notSetUp()
        try {
          const { commit, files } = await scan(repository)
          const body: RepositoryWorkflowsResponse = {
            repository,
            commit,
            secretWorkflows: files,
          }
          return json(body)
        } catch (error) {
          // The form gives no cause, so the log of the host keeps it.
          console.warn(`The workflow scan of ${repository} failed:`, error)
          throw new HttpError(
            503,
            "unavailable",
            "GitHub did not give the workflows of the repository. Try again soon.",
          )
        }
      },
    },
    {
      method: "PUT",
      path: "/api/repositories/:owner/:name/network",
      async handler({ params, request }) {
        const repository = repositoryParam(params)
        const { level } = parseBody(networkBody, await readBody(request))
        await setRepositoryNetwork(deps.db, repository, level)
        return json({ repository, network: level })
      },
    },
  ]
}

export function repositoryParam(
  params: Record<string, string | undefined>,
): string {
  const repository = `${params.owner ?? ""}/${params.name ?? ""}`
  if (!repositoryPattern.test(repository)) {
    throw new HttpError(
      400,
      "bad_request",
      `"${repository}" is not a repository name (owner/name).`,
    )
  }
  return repository
}

function notSetUp(): HttpError {
  return new HttpError(
    503,
    "unavailable",
    "The GitHub App is not set up, so the service cannot list repositories.",
  )
}
