import { createHash, generateKeyPairSync } from "node:crypto"

import { afterEach, describe, expect, test } from "bun:test"

import { startFakeGitHub, type FakeGitHub } from "@/tests/support/fake-github"
import { ToolError, type Received } from "../define"
import { createGitHubClient } from "../github/app"
import { createRunRepository } from "./pull-request"

const repository = "example/repo"
const branch = "agent/coder/issue-12-1"
const base = "b".repeat(40)
const content = new TextEncoder().encode("export const answer = 42\n")
const blob = createHash("sha1")
  .update(`blob ${content.length}\0`)
  .update(content)
  .digest("hex")
const commit = "c".repeat(40)

const work: Received = {
  base,
  head: "d".repeat(40),
  baseTree: "e".repeat(40),
  headTree: "f".repeat(40),
  files: [
    {
      path: "src/answer.ts",
      status: "added",
      mode: "100644",
      blob,
      added: 1,
      removed: 0,
    },
  ],
}

let github: FakeGitHub | undefined
afterEach(async () => {
  await github?.stop()
})

// A GitHub where the branch exists already, on a commit with this tree and
// these parents.
function setup(existing: { tree: string; parents: string[] }) {
  github = startFakeGitHub({ installed: [repository] })
  github.route(
    "git/blobs",
    () => Response.json({ sha: blob }, { status: 201 }),
    "POST"
  )
  github.route(
    "git/trees",
    () => Response.json({ sha: work.headTree }, { status: 201 }),
    "POST"
  )
  github.route(
    "git/commits",
    () => Response.json({ sha: commit }, { status: 201 }),
    "POST"
  )
  github.route(
    "git/refs",
    () =>
      Response.json({ message: "Reference already exists" }, { status: 422 }),
    "POST"
  )
  const head = "a".repeat(40)
  github.route("git/ref/heads/agent/coder/issue-12-1", () =>
    Response.json({ object: { sha: head } })
  )
  github.route(`git/commits/${head}`, () =>
    Response.json({
      sha: head,
      tree: { sha: existing.tree },
      parents: existing.parents.map((sha) => ({ sha })),
    })
  )
  github.route("", () => Response.json({ default_branch: "main" }))
  github.route("pulls", () => Response.json([]))
  github.route(
    "pulls",
    () =>
      Response.json(
        { html_url: "https://github.com/example/repo/pull/5" },
        { status: 201 }
      ),
    "POST"
  )
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const client = createGitHubClient(
    { appId: 1, privateKey },
    { apiUrl: github.url }
  )
  return {
    github,
    repo: createRunRepository({
      github: client,
      mirrors: {
        receive: () => Promise.reject(new Error("not used")),
        imported: () => Promise.reject(new Error("not used")),
        blob: () => Promise.resolve(content),
      },
      name: repository,
      runId: "run-1",
      branch,
      baseCommit: base,
      ticket: { issue: 12, attempt: 1 },
    }),
  }
}

describe("the branch of pr.open", () => {
  // Bug: pr.open moves a branch that exists, and the work of someone else on
  // it is gone.
  test("leaves a branch on another commit as it is, and opens no pull request", async () => {
    const { github, repo } = setup({
      tree: "0".repeat(40),
      parents: [base],
    })
    await expect(
      repo.openPullRequest(work, { title: "Add the answer", body: "" })
    ).rejects.toBeInstanceOf(ToolError)

    const calls = github.requests
      .filter((request) => request.path.startsWith("/repos/"))
      .map(
        (request) =>
          `${request.method} ${request.path.replace("/repos/example/repo/", "")}`
      )
    expect(
      calls.filter((call) => !call.startsWith("GET installation"))
    ).toEqual([
      "POST git/blobs",
      "POST git/trees",
      "POST git/commits",
      "POST git/refs",
      "GET git/ref/heads/agent/coder/issue-12-1",
      `GET git/commits/${"a".repeat(40)}`,
    ])
  })

  // Bug: a retry after a crash between the branch and the pull request fails
  // on its own branch, so the work never gets its pull request. GitHub dates
  // each commit, so the retry makes a commit with another id.
  test("takes a branch with the same tree and parent as its own, and opens the pull request", async () => {
    const { github, repo } = setup({ tree: work.headTree, parents: [base] })
    expect(
      await repo.openPullRequest(work, {
        title: "Add the answer",
        body: "Adds it.",
      })
    ).toEqual({ url: "https://github.com/example/repo/pull/5" })
    const pull = github.requests.find(
      (request) => request.method === "POST" && request.path.endsWith("/pulls")
    )
    expect(JSON.parse(pull?.body ?? "{}")).toEqual({
      title: "Add the answer",
      body: "Closes #12\n\nAdds it.",
      head: branch,
      base: "main",
    })
  })
})

describe("a stop during the GitHub writes of pr.open", () => {
  // Bug: a deploy stops the run between the branch and the pull request,
  // and the branch stays on GitHub with no pull request (M4 6.7).
  test("writes nothing when it comes first, and opens the pull request when it comes after the branch", async () => {
    const { github, repo } = setup({ tree: work.headTree, parents: [base] })
    const text = { title: "Add the answer", body: "" }
    const writes = () =>
      github.requests.filter(
        (request) =>
          request.method === "POST" && request.path.startsWith("/repos/")
      ).length

    await expect(
      repo.openPullRequest(work, text, AbortSignal.abort())
    ).rejects.toThrow()
    expect(writes()).toBe(0)

    const stop = new AbortController()
    github.route(
      "git/refs",
      () => {
        stop.abort()
        return Response.json({}, { status: 201 })
      },
      "POST"
    )
    expect(await repo.openPullRequest(work, text, stop.signal)).toEqual({
      url: "https://github.com/example/repo/pull/5",
    })
  })
})

describe("the commit of pr.open", () => {
  // Bug: an agent under prompt injection sets the name and the email of the
  // owner in its commit, and the pull request shows the owner as its author.
  test("names no author and no committer, so GitHub writes the App", async () => {
    const { github, repo } = setup({ tree: work.headTree, parents: [base] })
    await repo.openPullRequest(work, { title: "Add the answer", body: "" })
    const made = github.requests.find(
      (request) =>
        request.method === "POST" && request.path.endsWith("/git/commits")
    )
    expect(JSON.parse(made?.body ?? "{}")).toEqual({
      message: "Add the answer",
      tree: work.headTree,
      parents: [base],
    })
  })
})

describe("a refusal of GitHub in pr.open", () => {
  // Bug: GitHub refuses the change (a workflow file with no Workflows
  // permission), and the model gets an internal error with no reason, so it
  // cannot tell the owner why no pull request opened.
  test("reaches the model as a tool error with the message of GitHub", async () => {
    const { github, repo } = setup({ tree: work.headTree, parents: [base] })
    const reason =
      "refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission"
    const echoedToken = "fake-installation-token-1"
    github.route(
      "git/trees",
      () =>
        Response.json(
          {
            message: reason,
            errors: [{ message: `Denied credential ${echoedToken}` }],
          },
          { status: 403 }
        ),
      "POST"
    )
    const error = await repo
      .openPullRequest(work, { title: "Add the answer", body: "" })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ToolError)
    expect((error as Error).message).toContain(reason)
    expect((error as Error).message).not.toContain(echoedToken)
  })
})

test("reports why GitHub refused to create a branch when no branch exists", async () => {
  const { github, repo } = setup({ tree: work.headTree, parents: [base] })
  github.route(
    "git/refs",
    () =>
      Response.json(
        { message: "Repository rules rejected the branch" },
        { status: 422 }
      ),
    "POST"
  )
  github.route(
    "git/ref/heads/agent/coder/issue-12-1",
    () => new Response(null, { status: 404 })
  )

  await expect(
    repo.openPullRequest(work, { title: "Add the answer", body: "" })
  ).rejects.toThrow("Repository rules rejected the branch")
})

test("returns the run's earlier pull request when it has already closed", async () => {
  const { github, repo } = setup({ tree: work.headTree, parents: [base] })
  github.route("pulls", ({ query }) =>
    Response.json(
      query.get("state") === "all"
        ? [
            {
              state: "closed",
              html_url: "https://github.com/example/repo/pull/4",
            },
          ]
        : []
    )
  )

  expect(
    await repo.openPullRequest(work, { title: "Add the answer", body: "" })
  ).toEqual({ url: "https://github.com/example/repo/pull/4" })
  expect(
    github.requests.some(
      ({ method, path }) => method === "POST" && path.endsWith("/pulls")
    )
  ).toBe(false)
})
