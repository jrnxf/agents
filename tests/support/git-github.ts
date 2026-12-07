// A local bare repository in the place of GitHub. The mirror fetches from it
// as a file path, and the fake GitHub API (fake-github.ts) writes the blobs,
// trees, commits, branches and pull requests of pr.open into it with git, and
// moves a branch with `updateRefs`. So a test reads the pull request back as
// real commits.

import { spawnSync } from "node:child_process"

import type { FakeGitHub } from "./fake-github"

export type GitPullRequest = {
  title: string
  body: string
  head: string
  base: string
  /** A test sets it to close or merge the pull request. */
  state: "open" | "closed" | "merged"
}

export type GitGitHub = {
  /** The pull requests that pr.open opened, in order. Number n is n - 1. */
  pulls: GitPullRequest[]
  /** git in the bare repository. Throws when git fails. */
  git: (
    args: string[],
    input?: string | Uint8Array,
    env?: Record<string, string>,
  ) => string
}

// The node id of the repository, as the REST answer and `updateRefs` name it.
const NODE_ID = "R_fake_repository"

const created = (sha: string) => Response.json({ sha }, { status: 201 })

/**
 * Adds the git routes of pr.open to `github` for one repository, on the bare
 * repository `bare`. The default branch is `main`. A pull request URL names
 * `repository`.
 */
// The answer of GitHub to an updateRefs that it refuses.
function refused(message: string): Response {
  return Response.json({ data: { updateRefs: null }, errors: [{ message }] })
}

export function addGitRoutes(
  github: FakeGitHub,
  bare: string,
  repository: string,
): GitGitHub {
  const pulls: GitPullRequest[] = []

  function git(
    args: string[],
    input?: string | Uint8Array,
    env: Record<string, string> = {},
  ): string {
    const result = spawnSync("git", [`--git-dir=${bare}`, ...args], {
      input,
      env: { ...process.env, ...env },
    })
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")}: ${String(result.stderr)}`)
    }
    return String(result.stdout).trim()
  }

  github.route(
    "git/blobs",
    ({ body }) => {
      const { content } = body as { content: string }
      return created(
        git(["hash-object", "-w", "--stdin"], Buffer.from(content, "base64")),
      )
    },
    "POST",
  )

  github.route(
    "git/trees",
    ({ body }) => {
      const { base_tree: baseTree, tree } = body as {
        base_tree: string
        tree: {
          path: string
          mode: string
          sha: string | null
        }[]
      }
      const index = { GIT_INDEX_FILE: `${bare}/pr-open-index` }
      git(["read-tree", baseTree], undefined, index)
      for (const entry of tree) {
        if (entry.sha === null) {
          git(["update-index", "--force-remove", entry.path], undefined, index)
        } else {
          git(
            [
              "update-index",
              "--add",
              "--cacheinfo",
              `${entry.mode},${entry.sha},${entry.path}`,
            ],
            undefined,
            index,
          )
        }
      }
      return created(git(["write-tree"], undefined, index))
    },
    "POST",
  )

  github.route(
    "git/commits",
    ({ body }) => {
      const { message, tree, parents } = body as {
        message: string
        tree: string
        parents: string[]
      }
      const author = {
        GIT_AUTHOR_NAME: "app[bot]",
        GIT_AUTHOR_EMAIL: "app@example.com",
        GIT_COMMITTER_NAME: "app[bot]",
        GIT_COMMITTER_EMAIL: "app@example.com",
      }
      const args = ["commit-tree", tree, "-m", message]
      for (const parent of parents) args.push("-p", parent)
      return created(git(args, undefined, author))
    },
    "POST",
  )

  github.route(
    "git/refs",
    ({ body }) => {
      const { ref, sha } = body as { ref: string; sha: string }
      try {
        git(["rev-parse", "--verify", "--quiet", ref])
        return Response.json(
          { message: "Reference already exists" },
          { status: 422 },
        )
      } catch {
        git(["update-ref", ref, sha])
        return Response.json({ ref, object: { sha } }, { status: 201 })
      }
    },
    "POST",
  )

  // A branch of a run has two or three parts after `heads/`.
  for (const path of [
    "git/ref/heads/:a/:b",
    "git/ref/heads/:a/:b/:c",
    "git/ref/heads/:a/:b/:c/:d",
  ]) {
    github.route(path, ({ params }) => {
      const ref = `refs/heads/${Object.values(params).join("/")}`
      try {
        const sha = git(["rev-parse", "--verify", "--quiet", ref])
        return Response.json({ ref, object: { sha } })
      } catch {
        return Response.json({ message: "Not Found" }, { status: 404 })
      }
    })
  }

  github.route("git/commits/:sha", ({ params }) => {
    const sha = params.sha ?? ""
    const lines = git(["cat-file", "commit", sha]).split("\n")
    const tree = lines.find((line) => line.startsWith("tree "))?.slice(5)
    const parents = lines
      .filter((line) => line.startsWith("parent "))
      .map((line) => ({ sha: line.slice(7) }))
    return Response.json({ sha, tree: { sha: tree }, parents })
  })

  github.route("", () =>
    Response.json({ default_branch: "main", node_id: NODE_ID }),
  )

  const pullOf = (pull: GitPullRequest, index: number) => ({
    number: index + 1,
    html_url: `https://github.com/${repository}/pull/${index + 1}`,
    state: pull.state === "open" ? "open" : "closed",
    merged: pull.state === "merged",
    head: { ref: pull.head },
  })

  github.route("pulls", ({ query }) => {
    const head = query.get("head")?.split(":")[1]
    const open = query.get("state") !== "all"
    const found = pulls
      .map(pullOf)
      .filter(
        (pull) =>
          (head === undefined || pull.head.ref === head) &&
          (!open || pull.state === "open"),
      )
      .toReversed()
    return Response.json(found)
  })

  github.route("pulls/:number", ({ params }) => {
    const index = Number(params.number) - 1
    const pull = pulls[index]
    return pull === undefined
      ? Response.json({ message: "Not Found" }, { status: 404 })
      : Response.json(pullOf(pull, index))
  })

  github.route(
    "pulls",
    ({ body }) => {
      const pull = { ...(body as GitPullRequest), state: "open" as const }
      // GitHub opens one pull request of a branch at a time.
      if (pulls.some((p) => p.head === pull.head && p.state === "open")) {
        return Response.json(
          { message: "Validation Failed", errors: ["A pull request exists"] },
          { status: 422 },
        )
      }
      pulls.push(pull)
      return Response.json(pullOf(pull, pulls.length - 1), { status: 201 })
    },
    "POST",
  )

  // `updateRefs` as GitHub runs it: each ref moves only from its `beforeOid`,
  // and with `force: false` only as a fast-forward.
  github.graphql(({ body, permissions }) => {
    const { query, variables } = body as {
      query: string
      variables: {
        input: {
          repositoryId: string
          refUpdates: {
            name: string
            beforeOid: string
            afterOid: string
            force: boolean
          }[]
        }
      }
    }
    if (!query.includes("updateRefs")) return refused("Not a fake query.")
    if (permissions.contents !== "write") {
      return refused("Resource not accessible by integration")
    }
    const { repositoryId, refUpdates } = variables.input
    if (repositoryId !== NODE_ID) return refused("Could not resolve to a node.")
    for (const update of refUpdates) {
      let head: string | null
      try {
        head = git(["rev-parse", "--verify", "--quiet", update.name])
      } catch {
        head = null
      }
      if (head !== update.beforeOid) {
        return refused(`The ref ${update.name} is not at ${update.beforeOid}.`)
      }
      try {
        if (!update.force) {
          git([
            "merge-base",
            "--is-ancestor",
            update.beforeOid,
            update.afterOid,
          ])
        }
      } catch {
        return refused("Update is not a fast forward.")
      }
    }
    for (const update of refUpdates) {
      git(["update-ref", update.name, update.afterOid, update.beforeOid])
    }
    return Response.json({ data: { updateRefs: { clientMutationId: null } } })
  })

  return { pulls, git }
}
