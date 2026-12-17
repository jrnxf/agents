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

// Bug: a pull request with a large diff makes a result that the model gets as
// nothing, or a cut with no note, so the model reads half a diff as the whole.
test("repo.pull_request_diff cuts a large diff to the result cap and says so", async () => {
  const patch = `@@ -1 +1 @@\n${'-"quoted"\\\n+line\n'.repeat(3_000)}`
  github.route("pulls/:number/files", ({ query }) =>
    Response.json(
      query.get("page") === "1"
        ? [
            { filename: "src/big.ts", status: "modified", patch },
            { filename: "src/more.ts", status: "modified", patch },
          ]
        : [],
    ),
  )
  const client = createGitHubClient(app, { apiUrl: github.url })

  const { text, isError } = await call(
    createRepoPullRequestDiffTool({ client: () => client }),
    { number: 7 },
  )

  const result = JSON.parse(text) as { note?: string; diff: string }
  expect(isError).toBe(false)
  expect(text.length).toBeLessThanOrEqual(resultChars)
  expect(result.note).toContain("cut")
  expect(result.diff).toContain("[diff cut]")
  expect(result.diff).toContain("diff --git a/src/big.ts b/src/big.ts")
})

// Bug: a model that reads an issue number as a pull request, or the reverse,
// gets a crash or an empty answer, and tells the owner that the thread is empty.
test("an issue number that is a pull request, and a pull request number that is an issue, give a clear answer", async () => {
  github.route("issues/:number", ({ params }) =>
    Response.json({
      number: Number(params.number),
      title: "Add a cart",
      state: "open",
      ...(params.number === "7" ? { pull_request: { url: "x" } } : {}),
    }),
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
  const comments = await call(
    createRepoPullRequestCommentsTool({ client: () => client }),
    { number: 9 },
  )

  expect(issue.isError).toBe(false)
  expect(issue.text).toContain("is a pull request")
  expect(issue.text).toContain("repo.pull_request_comments")
  expect(comments.isError).toBe(true)
  expect(comments.text).toContain("repo.issue")
})
