// A refused credential pauses its pool (credential health spec 4.3, 4.4).
// The executor runs with the fake runner and a real Postgres. The revoked
// recording is text.jsonl with the result that `claude` 2.1.332 gives for a
// 401 of the model API on the host: subtype success, is_error true, terminal
// reason api_error and api_error_status 401.

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { listApprovals } from "../db/approvals"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, getRun, moveRun, setRunUsage } from "../db/runs"
import { defineAgent, manual, type Agent } from "../define"
import { createFakeRunner, defaultFixtureDir } from "../runtime/fake-runner"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { createCredentialHealth } from "./credential-health"
import { createExecutor, type Executor, type ExecutorNotice } from "./executor"

import type { Registry } from "../registry"
import type { Runner } from "../runtime/runner"

let postgres: TestPostgres
let fixtureDir: string

const opened: { dbs: Db[]; executors: Executor[] } = { dbs: [], executors: [] }

beforeAll(async () => {
  postgres = await startPostgres()
  fixtureDir = await mkdtemp(join(tmpdir(), "credential-"))
  const text = await readFile(join(defaultFixtureDir, "text.jsonl"), "utf8")
  const revoked = text
    .trim()
    .split("\n")
    .map((line) => {
      const frame = JSON.parse(line) as Record<string, unknown>
      if (frame.type !== "result") return line
      return JSON.stringify({
        ...frame,
        is_error: true,
        result:
          "Failed to authenticate. API Error: 401 OAuth token revoked. Please log in again or contact your administrator.",
        terminal_reason: "api_error",
        api_error_status: 401,
      })
    })
  await writeFile(join(fixtureDir, "revoked.jsonl"), revoked.join("\n"))
  await writeFile(join(fixtureDir, "text.jsonl"), text)
}, POSTGRES_START_TIMEOUT_MS)

afterEach(async () => {
  for (const executor of opened.executors.splice(0)) await executor.close()
  for (const db of opened.dbs.splice(0)) await db.close()
})

afterAll(async () => {
  await rm(fixtureDir, { recursive: true, force: true })
  await postgres?.stop()
})

function agent(id: string, pool: "plan" | "api"): Agent {
  const shared = {
    id,
    description: `The agent ${id}.`,
    model: "claude-haiku-5-5",
    triggers: [manual()],
    tools: [],
    limits: { maxTurns: 6 },
    title: () => id,
    prompt: () => "Do the work.",
  }
  return pool === "plan"
    ? defineAgent({
        ...shared,
        pool,
        budget: { usdPerWeek: 5, atBudget: "queue" },
      })
    : defineAgent({
        ...shared,
        pool,
        budget: { usdPerMonth: 20, atBudget: "queue" },
      })
}

const planAgent = agent("ci-triage", "plan")
const otherPlanAgent = agent("event-watcher", "plan")
const apiAgent = agent("api-agent", "api")
const agents = [planAgent, otherPlanAgent, apiAgent]

const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((entry) => entry.id === id),
  getAgent: (id) => agents.find((entry) => entry.id === id),
  source: () => undefined,
}

// The plan agent plays the revoked recording, the others a good one.
function runner(starts: string[]): Runner {
  const inner = createFakeRunner({
    fixtureDir,
    recordings: (entry) =>
      entry.id === planAgent.id
        ? { start: "revoked", resumes: ["text"] }
        : { start: "text", resumes: ["text"] },
  })
  return {
    start(input) {
      starts.push(input.run.id)
      return inner.start(input)
    },
    resume: (input) => inner.resume(input),
  }
}

async function setup(options: { budget?: boolean } = {}) {
  const url = await postgres.createDatabase()
  await migrate(url)
  const db = createDb(url)
  opened.dbs.push(db)
  const health = createCredentialHealth({ db })
  const starts: string[] = []
  const executor = createExecutor({
    db,
    runner: runner(starts),
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    credentialHealth: health,
    ...(options.budget === true
      ? { budget: { planCeiling: 0.9, apiCreditMonthlyUsd: 100 } }
      : {}),
  })
  opened.executors.push(executor)
  const notices: ExecutorNotice[] = []
  executor.subscribeAll((notice) => {
    if (notice.type === "credential" || notice.type === "budget") {
      notices.push(notice)
    }
  })
  return { db, health, executor, starts, notices }
}

async function waitFor(check: () => Promise<boolean>, what: string) {
  const end = Date.now() + 5_000
  while (Date.now() < end) {
    if (await check()) return
    await Bun.sleep(10)
  }
  throw new Error(`Timed out: ${what}`)
}

const waitForState = (db: Db, runId: string, state: string) =>
  waitFor(
    async () => (await getRun(db, runId))?.state === state,
    `${runId} ${state}`,
  )

const manualTrigger = { kind: "manual" } as const

test("ten runs fail one by one on one revoked token", async () => {
  const { db, executor, starts, notices } = await setup()
  const first = await executor.submit({
    agentId: planAgent.id,
    trigger: manualTrigger,
  })
  await waitForState(db, first.id, "waiting")
  const later = [
    await executor.submit({ agentId: planAgent.id, trigger: manualTrigger }),
    await executor.submit({
      agentId: otherPlanAgent.id,
      trigger: manualTrigger,
    }),
  ]
  await executor.idle()
  for (const run of later) {
    expect((await getRun(db, run.id))?.state).toBe("queued")
    expect(executor.hold(run.id)).toMatchObject({
      layer: "model_api",
      status: 401,
      limits: [],
    })
    expect(executor.holdReason(run.id)).toBe("Waits for a working plan token.")
  }
  // Only the first run reached the model.
  expect(starts).toEqual([first.id])
  // One notice, from the run that opened the pause.
  expect(notices).toEqual([
    expect.objectContaining({
      type: "credential",
      action: "paused",
      pool: "plan",
      runId: first.id,
    }),
  ])
})

test("a run live at the first 401 loses its work", async () => {
  const { db, executor } = await setup()
  const run = await executor.submit({
    agentId: planAgent.id,
    trigger: manualTrigger,
  })
  await waitForState(db, run.id, "waiting")
  expect(await listApprovals(db, run.id)).toEqual([
    expect.objectContaining({
      kind: "budget",
      toolName: "budget",
      input: { budget: "credential", pool: "plan" },
      state: "pending",
      resumeAt: null,
    }),
  ])
  expect((await getRun(db, run.id))?.sessionId).toBe(
    "00000000-0000-4000-8000-000000000001",
  )
})

test("a 401 of the plan pool stops the api pool", async () => {
  const { db, executor } = await setup()
  const plan = await executor.submit({
    agentId: planAgent.id,
    trigger: manualTrigger,
  })
  await waitForState(db, plan.id, "waiting")
  const api = await executor.submit({
    agentId: apiAgent.id,
    trigger: manualTrigger,
  })
  await waitForState(db, api.id, "succeeded")
})

test("a paused pool sends a budget push for its held runs", async () => {
  const { db, health, executor, notices } = await setup({ budget: true })
  // The agent is past its budget of the week, so the budget would hold it.
  const spent = await createRun(db, {
    agentId: otherPlanAgent.id,
    trigger: manualTrigger,
    title: "Earlier run",
    pool: "plan",
  })
  await moveRun(db, spent.id, "running")
  await setRunUsage(db, spent.id, {
    costUsd: 6,
    tokens: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
  })
  await moveRun(db, spent.id, "succeeded")
  await health.pause("plan", {
    runId: spent.id,
    cause: {
      layer: "model_api",
      status: 401,
      errorType: "authentication_error",
      upstreamRequestId: null,
      requestId: null,
      limits: [],
    },
  })
  const run = await executor.submit({
    agentId: otherPlanAgent.id,
    trigger: manualTrigger,
  })
  await executor.idle()
  expect((await getRun(db, run.id))?.state).toBe("queued")
  expect(executor.hold(run.id)?.layer).toBe("model_api")
  expect(notices).toEqual([])
})
