import { afterEach, beforeEach, expect, test } from "bun:test"
import { generateKeyPairSync } from "node:crypto"

import { startFakeGitHub, type FakeGitHub } from "@/tests/support/fake-github"

import { createGitHubClient } from "../../github/app"
import {
  createToolCaller,
  memoryLedger,
  prepareCall,
} from "../../runtime/ledger"
import { createPullRequestTool } from "./pulls"

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 })
const app = { appId: 123456, privateKey: keys.privateKey }
const repo = "example-owner/widget-shop"

let github: FakeGitHub

beforeEach(() => {
  github = startFakeGitHub({ installed: [repo] })
})

afterEach(() => github.stop())

// Bug: the tool asks for a token with the wrong permission, so GitHub refuses
// every read; or a long Dependabot body makes a result that the model gets as
// nothing, or a cut that breaks the JSON.
test("reads a pull request with a Pull requests: read token, and cuts a long body to fit", async () => {
  const body = `Bumps clap from 3.2.8 to 4.6.10.\n${'<details>"\\'.repeat(5_000)}`
  github.route("pulls/:number", ({ params, permissions }) =>
    permissions.pull_requests === "read" && params.number === "32"
      ? Response.json({
          number: 32,
          title: "Bump clap from 3.2.8 to 4.6.10",
          state: "open",
          user: { login: "dependabot[bot]" },
          body,
          labels: [{ name: "dependencies" }],
          head: { ref: "dependabot/cargo/clap-4.6.10", sha: "a".repeat(40) },
          base: { ref: "main", sha: "b".repeat(40) },
          changed_files: 2,
        })
      : new Response(null, { status: 403 })
  )
  const client = createGitHubClient(app, { apiUrl: github.url })
  const tool = createPullRequestTool({ client: () => client })
  const prepared = prepareCall({ policy: {} }, tool, "call-1", {
    repo,
    number: 32,
  })
  if ("error" in prepared) throw new Error(prepared.error)
  const caller = createToolCaller({
    ledger: memoryLedger(),
    run: { id: "run-1" },
    agent: { id: "triage" },
  })

  const { text, isError } = await caller(prepared.call)

  expect(isError).toBe(false)
  expect(text.length).toBeLessThanOrEqual(30_000)
  const result = JSON.parse(text) as Record<string, unknown>
  expect(result).toMatchObject({
    title: "Bump clap from 3.2.8 to 4.6.10",
    author: "dependabot[bot]",
    head: { ref: "dependabot/cargo/clap-4.6.10" },
  })
  expect(body.startsWith(result.body as string)).toBe(true)
  expect(result.note).toContain("The body is cut")
})
