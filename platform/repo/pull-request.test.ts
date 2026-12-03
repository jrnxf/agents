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
  messages: ["Add the answer"],
  author: {
    name: "Coder",
    email: "coder@example.com",
    date: "2026-12-01T10:00:00Z",
  },
}

let github: FakeGitHub | undefined
afterEach(async () => {
  await github?.stop()
})

// A GitHub where the branch exists already, on `existing`.
function setup(existing: string) {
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
  github.route("git/ref/heads/agent/coder/issue-12-1", () =>
    Response.json({ object: { sha: existing } })
  )
  github.route("", () => Response.json({ default_branch: "main" }))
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
        kept: () => Promise.resolve(null),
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
    const { github, repo } = setup("0".repeat(40))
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
    ])
  })

  // Bug: a retry after a crash between the branch and the pull request fails
  // on its own branch, so the work never gets its pull request.
  test("takes a branch on the same commit as its own, and opens the pull request", async () => {
    const { github, repo } = setup(commit)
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
