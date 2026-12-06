// The live check of a coding task to a real pull request (M4 3.1, 6.7): a
// real model in a real Podman sandbox clones a real repository through the
// GitHub App, commits a change, and waits at the pr.open card. The check
// approves it, and pr.open opens the pull request on GitHub with the tree of
// the approved commit. The check then closes the pull request and deletes
// its branch.
//
// The checks of the markers, the cap and a kill during a command are in
// sandbox.live.ts, against a local bare repository.
//
// It needs a scratch repository where the App is installed, and skips
// without one of these:
// - AGENTS_LIVE_PLAN_TOKEN_FILE: the path of a file that holds the plan
//   token (or the token itself in CLAUDE_CODE_OAUTH_TOKEN).
// - AGENTS_LIVE_GITHUB_APP_ID: the id of the App.
// - AGENTS_LIVE_GITHUB_APP_KEY_FILE: the path of the PEM file of its key.
// - AGENTS_LIVE_REPOSITORY: the scratch repository, as owner/name.
// No key or token goes on the command line, in a log line or in a container.
//
// Run: bun run test:live coding

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createPrivateKey } from "node:crypto"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  MODEL,
  mirrorTree,
  planToken,
  startGitHubHarness,
} from "./sandbox-harness"
import { createApprovals } from "@/platform/controls/approvals"
import { listApprovals } from "@/platform/db/approvals"
import { migrate } from "@/platform/db/migrate"
import { readModelSpend } from "@/platform/db/model-requests"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun, type RunRecord } from "@/platform/db/runs"
import { defineAgent, manual } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { prOpen } from "@/platform/tools"
import { testInstance } from "@/tests/support/sandbox"
import { until } from "@/tests/support/service-process"

import type { GitHubApp } from "@/platform/github/app"

const repository = process.env.AGENTS_LIVE_REPOSITORY ?? ""
const app = readApp()
const ready =
  planToken() !== undefined &&
  app !== undefined &&
  /^[\w.-]+\/[\w.-]+$/.test(repository)
const live = ready ? describe : describe.skip

function readApp(): GitHubApp | undefined {
  const id = Number(process.env.AGENTS_LIVE_GITHUB_APP_ID)
  const file = process.env.AGENTS_LIVE_GITHUB_APP_KEY_FILE ?? ""
  if (!Number.isInteger(id) || id < 1 || file === "" || !existsSync(file)) {
    return undefined
  }
  return { appId: id, privateKey: createPrivateKey(readFileSync(file)) }
}

// One path for each run, so a run does not meet the work of an earlier one.
const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14)
const notePath = `live/${stamp}.md`

const codingAgent = defineAgent({
  id: "live-coding",
  description: "Adds a file and opens a pull request",
  model: MODEL,
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  // A skipped check still defines the agent, which needs a valid name.
  workspace: {
    repository: ready ? repository : "example/skipped",
    limits: { commandSec: 120 },
  },
  tools: [prOpen],
  limits: { maxTurns: 12, maxMinutes: 8, maxUsd: 0.8 },
  title: () => "Live coding check",
  prompt: () =>
    `Add the file ${notePath} with the one line "A live check of the coding agent." Commit it with git. Then call pr.open with a short title and a one-line body. Reply with one short sentence.`,
})

let postgres: TestPostgres | undefined
let db: Db
let dataDir: string | undefined
let harness: ReturnType<typeof startGitHubHarness>
const instance = testInstance()

beforeAll(async () => {
  if (!ready || app === undefined) return
  postgres = await startPostgres()
  const databaseUrl = await postgres.createDatabase()
  await migrate(databaseUrl)
  db = createDb(databaseUrl)
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-coding-")))
  harness = startGitHubHarness({
    db,
    agents: [codingAgent],
    dataDir,
    instance,
    app,
  })
}, POSTGRES_START_TIMEOUT_MS)

// Each step runs even when one before it throws, so a failed check leaves
// no pull request, branch, container or database behind.
afterAll(async () => {
  if (!ready) return
  const steps: [string, () => Promise<unknown> | undefined][] = [
    ["the pull requests", () => harness && cleanGitHub()],
    ["the executor", () => harness?.executor.close()],
    [
      "the sandboxes",
      async () => {
        for (const entry of (await harness?.sandbox.list()) ?? []) {
          await harness.sandbox.remove(entry.runId)
        }
      },
    ],
    ["the database", () => db?.close()],
    ["Postgres", () => postgres?.stop()],
  ]
  for (const [name, step] of steps) {
    try {
      await step()
    } catch (error) {
      console.error(`cleanup of ${name} failed: ${String(error)}`)
    }
  }
  if (dataDir !== undefined) rmSync(dataDir, { recursive: true, force: true })
})

async function settled(runId: string, states: string[]): Promise<RunRecord> {
  return until(
    `the run ${runId} in ${states.join(" or ")}`,
    async () => {
      const run = await getRun(db, runId)
      return run !== null && states.includes(run.state) ? run : null
    },
    480_000,
  )
}

async function read<T>(
  path: string,
  permission: "contents" | "pull_requests" = "contents",
): Promise<T> {
  const response = await harness.client.request(repository, path, {
    permission,
  })
  if (!response.ok) {
    throw new Error(`GET ${path}: ${response.status} ${await response.text()}`)
  }
  return (await response.json()) as T
}

// The client of the service has no call to close or delete, on purpose
// (M4 6.7). The check sends these with a write token of its own. It closes
// each open pull request and deletes each branch of this agent, also when
// the run failed after pr.open made them.
async function cleanGitHub() {
  const prefix = `agent/${codingAgent.id}/`
  const token = await harness.client.token(repository, "write")
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
  }
  const base = `https://api.github.com/repos/${repository}`
  const pulls = await read<{ number: number; head: { ref: string } }[]>(
    "pulls?state=open&per_page=100",
    "pull_requests",
  )
  for (const pull of pulls.filter((one) => one.head.ref.startsWith(prefix))) {
    const closed = await fetch(`${base}/pulls/${pull.number}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ state: "closed" }),
    })
    console.log(`cleanup: close #${pull.number} ${closed.status}`)
  }
  const refs = await read<{ ref: string }[]>(
    `git/matching-refs/heads/${prefix}`,
  )
  for (const { ref } of refs) {
    const deleted = await fetch(`${base}/git/${ref}`, {
      method: "DELETE",
      headers,
    })
    console.log(`cleanup: delete ${ref} ${deleted.status}`)
  }
}

live("a coding task to a real pull request, live", () => {
  test("a clone through the App, a commit, the card, and the pull request of the approved commit", async () => {
    const submitted = await harness.executor.submit({
      agentId: codingAgent.id,
      trigger: { kind: "manual" },
    })
    const id = submitted.id
    const waiting = await settled(id, ["waiting", "failed", "succeeded"])
    expect(waiting.failureMessage ?? null).toBeNull()
    expect(waiting.state).toBe("waiting")
    const [approval, ...more] = await listApprovals(db, id)
    expect(more).toEqual([])
    expect(approval?.toolName).toBe("pr.open")
    const commit = approval?.commit ?? ""
    expect(commit).toMatch(/^[0-9a-f]{40}$/)

    await createApprovals({ db, executor: harness.executor }).answer(
      approval?.id ?? "",
      { decision: "approve" },
    )
    const run = await settled(id, ["succeeded", "failed"])
    const spend = await readModelSpend(db, id)
    console.log(
      `coding: ${spend.usd.toFixed(4)} USD in ${spend.requests} requests, result ${run.resultUrl ?? "none"}`,
    )
    expect(run.failureMessage ?? null).toBeNull()
    expect(run.state).toBe("succeeded")

    // The url of the result is the pull request that pr.open opened.
    const match = new RegExp(
      `^https://github\\.com/${repository.replaceAll(".", "\\.")}/pull/(\\d+)$`,
    ).exec(run.resultUrl ?? "")
    expect(match).not.toBeNull()
    const number = Number(match?.[1])
    const pull = await read<{
      state: string
      head: { ref: string; sha: string }
      base: { ref: string }
    }>(`pulls/${number}`, "pull_requests")
    expect(pull.state).toBe("open")
    expect(pull.head.ref.startsWith(`agent/${codingAgent.id}/`)).toBe(true)
    const { default_branch: defaultBranch } = await read<{
      default_branch: string
    }>("")
    expect(pull.base.ref).toBe(defaultBranch)

    // pr.open made one new commit on GitHub with the tree of the approved
    // commit, which is in the mirror of the service.
    const head = await read<{ tree: { sha: string } }>(
      `git/commits/${pull.head.sha}`,
    )
    expect(head.tree.sha).toBe(mirrorTree(dataDir ?? "", commit))
    const file = await read<{ path: string }>(
      `contents/${notePath}?ref=${pull.head.sha}`,
    )
    expect(file.path).toBe(notePath)
  }, 600_000)
})
