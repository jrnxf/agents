import { afterEach, beforeEach, expect, test } from "bun:test"
import { generateKeyPairSync } from "node:crypto"

import { createGitHubClient } from "../../github/app"
import {
  createToolCaller,
  memoryLedger,
  prepareCall,
} from "../../runtime/ledger"
import {
  createRepoChecksTool,
  createRepoFetchRefTool,
  createRepoIssueTool,
  createRepoJobLogTool,
  createRepoPullRequestCommentsTool,
  createRepoPullRequestDiffTool,
  createRepoPullRequestsTool,
  createRepoPullRequestTool,
  createRepositoriesTool,
} from "./repo"
import { resultChars } from "./shared"
import { startFakeGitHub, type FakeGitHub } from "@/tests/support/fake-github"

import type { AnyTool, ToolRepository, ToolSandbox } from "../../define"
import type { NetworkLevel } from "../../sandbox/network"

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 })
const app = { appId: 123456, privateKey: keys.privateKey }
const runRepo = "example-owner/widget-shop"
const otherRepo = "example-owner/secret-plans"
const sha = "a".repeat(40)

let github: FakeGitHub

beforeEach(() => {
  github = startFakeGitHub({
    installed: [runRepo, otherRepo],
    facts: {
      [runRepo]: { pushedAt: "2026-12-05T10:00:00Z" },
      [otherRepo]: { private: true, pushedAt: "2026-12-06T10:00:00Z" },
    },
  })
})

afterEach(() => github.stop())

// The sandbox of a run on `runRepo`, at a network level. The reads use only
// its repository name and its level.
function sandboxOf(network: NetworkLevel): ToolSandbox {
  return {
    commandSec: 60,
    exec: () => Promise.reject(new Error("no command in this test")),
    status: () => Promise.reject(new Error("no command in this test")),
    kill: () => Promise.resolve(),
    readFile: () => Promise.resolve(undefined),
    writeFile: () => Promise.resolve(),
    repository: { name: runRepo } as ToolRepository,
    network,
  }
}

async function call(
  tool: AnyTool,
  input: Record<string, unknown>,
  network: NetworkLevel = "limited",
) {
  const prepared = prepareCall({ policy: {} }, tool, "call-1", input)
  if ("error" in prepared) throw new Error(prepared.error)
  const caller = createToolCaller({
    ledger: memoryLedger(),
    run: { id: "run-1" },
    agent: { id: "builder" },
    sandbox: sandboxOf(network),
  })
  return caller(prepared.call)
}

// The repositories that the reads of the call reached on GitHub.
function reachedRepos(): Set<string> {
  return new Set(
    github.requests
      .map((request) => /^\/repos\/([^/]+\/[^/]+)\//.exec(request.path)?.[1])
      .filter((repo) => repo !== undefined && !repo.endsWith("/installation"))
      .map((repo) => repo!),
  )
}

// Bug: a text in a CI log or an issue tells the model to pass another
// repository, and a repo.* read follows it, so a run on one repository reads
// a private one that the owner did not pick (M4 6.16, D27).
test.each([
  ["repo.pull_request", { number: 7 }],
  ["repo.checks", { pullRequest: 7 }],
  ["repo.job_log", { jobId: 99 }],
  ["repo.issue", { number: 7 }],
  ["repo.pull_request_comments", { number: 7 }],
  ["repo.pull_requests", { state: "all" }],
  ["repo.pull_request_diff", { number: 7 }],
] as const)(
  "%s reads only the repository of the run, whatever the input names",
  async (name, input) => {
    github.route("pulls/:number", () =>
      Response.json({
        number: 7,
        title: "Add a cart",
        state: "open",
        user: { login: "someone" },
        body: "",
        head: { ref: "agent/cart", sha },
        base: { ref: "main", sha: "b".repeat(40) },
      }),
    )
    github.route("commits/:sha/check-runs", () =>
      Response.json({ total_count: 0, check_runs: [] }),
    )
    github.route("actions/runs", () =>
      Response.json({ total_count: 0, workflow_runs: [] }),
    )
    github.route("actions/jobs/:id/logs", () => new Response("all tests pass"))
    github.route("issues/:number", () =>
      Response.json({ number: 7, title: "Cart bug", state: "open" }),
    )
    github.route("issues/:number/comments", () => Response.json([]))
    github.route("pulls/:number/comments", () => Response.json([]))
    github.route("pulls/:number/files", () => Response.json([]))
    github.route("pulls", () => Response.json([]))
    const client = createGitHubClient(app, { apiUrl: github.url })
    const tools: Record<string, AnyTool> = {
      "repo.pull_request": createRepoPullRequestTool({ client: () => client }),
      "repo.checks": createRepoChecksTool({ client: () => client }),
      "repo.job_log": createRepoJobLogTool({ client: () => client }),
      "repo.issue": createRepoIssueTool({ client: () => client }),
      "repo.pull_request_comments": createRepoPullRequestCommentsTool({
        client: () => client,
      }),
      "repo.pull_requests": createRepoPullRequestsTool({
        client: () => client,
      }),
      "repo.pull_request_diff": createRepoPullRequestDiffTool({
        client: () => client,
      }),
    }

    const { isError } = await call(tools[name]!, {
      ...input,
      repo: otherRepo,
    })

    expect(isError).toBe(false)
    expect(reachedRepos()).toEqual(new Set([runRepo]))
  },
)

// Bug: on a run at the network level full, the sandbox can send any text to
// any public host, so a list with the names and descriptions of private
// repositories leaks them (M4 6.16, D27).
test("github.repositories lists public repositories only on a run at full", async () => {
  github.route("readme", () => Response.json({ name: "README.md" }))
  const client = createGitHubClient(app, { apiUrl: github.url })
  const tool = createRepositoriesTool({ lister: () => client })

  const full = await call(tool, {}, "full")
  const limited = await call(tool, {}, "limited")

  const names = (text: string) =>
    (JSON.parse(text) as { repositories: { name: string }[] }).repositories.map(
      (repository) => repository.name,
    )
  expect(full.isError).toBe(false)
  expect(names(full.text)).toEqual([runRepo])
  expect(names(limited.text)).toEqual([otherRepo, runRepo])
  // No README check of the private repository at full either.
  expect(
    github.requests.filter((request) =>
      request.path.startsWith(`/repos/${otherRepo}/readme`),
    ),
  ).toHaveLength(1)
})

// Bug: a pull request from a fork brings the code of an author that the
// owner never trusted into the clone of a run (the other branches plan).
test("repo.fetch_ref refuses the head of a pull request from a fork, and fetches nothing", async () => {
  github.route("pulls/:number", () =>
    Response.json({
      number: 7,
      head: { ref: "main", sha, repo: { full_name: "stranger/widget-shop" } },
      base: { ref: "main", sha, repo: { full_name: runRepo } },
    }),
  )
  const client = createGitHubClient(app, { apiUrl: github.url })
  const fetched: string[] = []
  const sandbox = sandboxOf("limited")
  sandbox.repository = {
    name: runRepo,
    fetchRef: async (source: string) => {
      fetched.push(source)
      return sha
    },
  } as unknown as ToolRepository
  const prepared = prepareCall(
    { policy: {} },
    createRepoFetchRefTool({ client: () => client }),
    "call-1",
    { pullRequest: 7 },
  )
  if ("error" in prepared) throw new Error(prepared.error)
  const caller = createToolCaller({
    ledger: memoryLedger(),
    run: { id: "run-1" },
    agent: { id: "builder" },
    sandbox,
  })

  const { isError, text } = await caller(prepared.call)

  expect(isError).toBe(true)
  expect(text).toContain("stranger/widget-shop")
  expect(fetched).toEqual([])
})

// Bug: one large first file (a lockfile) takes the whole result, so the model
// reads a diff of one file and does not see that the others exist.
test("repo.pull_request_diff lists every file, and a large patch cannot hide the others", async () => {
  const lockfile = `@@ -1 +1 @@\n${'-"quoted"\\\n+line\n'.repeat(5_000)}`
  const small = "@@ -1 +1 @@\n-old\n+new"
  github.route("pulls/:number", () => Response.json({ changed_files: 3 }))
  github.route("pulls/:number/files", ({ query }) =>
    Response.json(
      query.get("page") === "1"
        ? [
            { filename: "bun.lock", status: "modified", patch: lockfile },
            { filename: "src/cart.ts", status: "modified", patch: small },
            { filename: "src/logo.png", status: "added" },
          ]
        : [],
    ),
  )
  const client = createGitHubClient(app, { apiUrl: github.url })

  const { text, isError } = await call(
    createRepoPullRequestDiffTool({ client: () => client }),
    { number: 7 },
  )

  const result = JSON.parse(text) as {
    note?: string
    changedFiles: number
    files: { path: string; patch?: string }[]
  }
  expect(isError).toBe(false)
  expect(text.length).toBeLessThanOrEqual(resultChars)
  expect(result.changedFiles).toBe(3)
  expect(result.files.map((file) => file.path)).toEqual([
    "bun.lock",
    "src/cart.ts",
    "src/logo.png",
  ])
  expect(result.files[0]?.patch).toEndWith("[patch cut]")
  expect(result.files[1]?.patch).toBe(small)
  expect(result.note).toContain("patches cut: 1")
})

// Bug: a long thread shows its oldest comments and never the newest, so the
// model answers a question that the thread already settled.
test("repo.issue reads the newest comments of a long thread and says how many are left out", async () => {
  const page = (number: number, size: number) =>
    Array.from({ length: size }, (_, index) => ({
      user: { login: "someone" },
      author_association: number === 3 ? "OWNER" : "NONE",
      body: `comment ${(number - 1) * 100 + index + 1}`,
    }))
  github.route("issues/:number", ({ params }) =>
    Response.json({
      number: Number(params.number),
      title: "Long thread",
      state: "open",
      comments: 250,
    }),
  )
  github.route("issues/:number/comments", ({ query }) => {
    const number = Number(query.get("page") ?? "1")
    return Response.json(page(number, number === 3 ? 50 : 100), {
      headers: {
        link: '<https://api.example.com/repositories/1/issues/7/comments?per_page=100&page=2>; rel="next", <https://api.example.com/repositories/1/issues/7/comments?per_page=100&page=3>; rel="last"',
      },
    })
  })
  const client = createGitHubClient(app, { apiUrl: github.url })

  const { text, isError } = await call(
    createRepoIssueTool({ client: () => client }),
    { number: 7 },
  )

  const result = JSON.parse(text) as {
    note?: string
    comments: { body: string; authorAssociation: string | null }[]
  }
  expect(isError).toBe(false)
  expect(result.comments.at(-1)?.body).toBe("comment 250")
  expect(result.comments.at(-1)?.authorAssociation).toBe("OWNER")
  expect(result.comments).toHaveLength(100)
  expect(result.comments[0]?.body).toBe("comment 151")
  expect(result.note).toContain("250 comments")
  expect(result.note).toContain("150 oldest")
})

// Bug: a model that reads an issue number as a pull request, or the reverse,
// gets a crash or an empty answer, and tells the owner that the thread is empty.
test("an issue number that is a pull request, and a pull request number that is an issue, give a clear answer", async () => {
  github.route("issues/:number", ({ params }) =>
    params.number === "8"
      ? // The token of the Issues read gets a 404 for a pull request.
        new Response(null, { status: 404 })
      : Response.json({
          number: Number(params.number),
          title: "Add a cart",
          state: "open",
          ...(params.number === "7" ? { pull_request: { url: "x" } } : {}),
        }),
  )
  github.route("pulls/:number", ({ params }) =>
    params.number === "8"
      ? Response.json({ number: 8, title: "Add a cart too" })
      : new Response(null, { status: 404 }),
  )
  github.route("issues/:number/comments", () => Response.json([]))
  github.route(
    "pulls/:number/comments",
    () => new Response(null, { status: 404 }),
  )
  const client = createGitHubClient(app, { apiUrl: github.url })

  const issue = await call(createRepoIssueTool({ client: () => client }), {
    number: 7,
  })
  const hidden = await call(createRepoIssueTool({ client: () => client }), {
    number: 8,
  })
  const comments = await call(
    createRepoPullRequestCommentsTool({ client: () => client }),
    { number: 9 },
  )

  expect(issue.isError).toBe(false)
  expect(issue.text).toContain("is a pull request")
  expect(issue.text).toContain("repo.pull_request_comments")
  expect(hidden.isError).toBe(false)
  expect(hidden.text).toContain("is a pull request")
  expect(comments.isError).toBe(true)
  expect(comments.text).toContain("repo.issue")
})
