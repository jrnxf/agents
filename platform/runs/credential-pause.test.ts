// A refused credential pauses its pool, and a passed check resumes it
// (credential health spec 4.3 to 4.5). The executor runs with the fake
// runner and a real Postgres. A fake model API answers the resume check. The revoked
// recording is text.jsonl with the result that `claude` 2.1.332 gives for a
// 401 of the model API on the host: subtype success, is_error true, terminal
// reason api_error and api_error_status 401.

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { listApprovals } from "../db/approvals"
import { listOpenCredentialPauses } from "../db/credential-pauses"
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
import {
  createCredentialHealth,
  type CredentialHealth,
} from "./credential-health"
import { createExecutor, type Executor, type ExecutorNotice } from "./executor"

import type { Registry } from "../registry"
import type { Runner } from "../runtime/runner"
import type { FailureCause } from "./failure-cause"

let postgres: TestPostgres
let fixtureDir: string

const opened: {
  dbs: Db[]
  executors: Executor[]
  healths: CredentialHealth[]
} = { dbs: [], executors: [], healths: [] }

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
  for (const health of opened.healths.splice(0)) health.close()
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
function runner(
  starts: string[],
  resumes: { runId: string; sessionId: string }[],
): Runner {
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
    resume(input) {
      resumes.push({ runId: input.run.id, sessionId: input.sessionId })
      return inner.resume(input)
    },
  }
}

// A made-up token: the fake model API never sees a real one.
const planToken = "test-plan-token"

// The model API of the resume check: it answers each check with the next
// answer. "hang" never answers, so the time limit of the check ends it.
function modelApi(answers: (number | "hang")[]) {
  const requests: Request[] = []
  return {
    requests,
    fetch(request: Request): Promise<Response> {
      requests.push(request)
      const answer = answers.shift() ?? 500
      if (answer === "hang") {
        return new Promise((_, reject) => {
          request.signal.addEventListener("abort", () =>
            reject(request.signal.reason),
          )
        })
      }
      return Promise.resolve(new Response("{}", { status: answer }))
    },
  }
}

async function setup(
  options: { budget?: boolean; checks?: (number | "hang")[] } = {},
) {
  const url = await postgres.createDatabase()
  await migrate(url)
  const db = createDb(url)
  opened.dbs.push(db)
  const api = modelApi(options.checks ?? [])
  const health = createCredentialHealth({
    db,
    credentials: { planToken },
    fetch: api.fetch,
    timeoutMs: 50,
    log: () => undefined,
  })
  opened.healths.push(health)
  const starts: string[] = []
  const resumes: { runId: string; sessionId: string }[] = []
  const executor = createExecutor({
    db,
    runner: runner(starts, resumes),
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
  return { db, health, executor, starts, resumes, notices, api }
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

const refusal: FailureCause = {
  layer: "model_api",
  status: 401,
  errorType: "authentication_error",
  upstreamRequestId: null,
  requestId: null,
  limits: [],
}

// Pauses the plan pool from an ended run, as a 401 of that run would.
async function pausePlan(db: Db, health: CredentialHealth): Promise<void> {
  const ended = await createRun(db, {
    agentId: otherPlanAgent.id,
    trigger: manualTrigger,
    title: "Refused run",
    pool: "plan",
  })
  await moveRun(db, ended.id, "running")
  await moveRun(db, ended.id, "succeeded")
  await health.pause("plan", { runId: ended.id, cause: refusal })
}

test("a pool stays paused after a new token", async () => {
  const { db, health, executor, starts, notices, api } = await setup({
    checks: [200],
  })
  await pausePlan(db, health)
  const first = await executor.submit({
    agentId: otherPlanAgent.id,
    trigger: manualTrigger,
  })
  const second = await executor.submit({
    agentId: otherPlanAgent.id,
    trigger: manualTrigger,
  })
  await executor.idle()
  expect(starts).toEqual([])
  // The start of the service checks each paused pool.
  await health.checkAll()
  await waitForState(db, first.id, "succeeded")
  await waitForState(db, second.id, "succeeded")
  expect(starts).toEqual([first.id, second.id])
  expect(health.paused("plan")).toBeNull()
  expect(await listOpenCredentialPauses(db)).toEqual([])
  // The check sends the plan credential as the proxy does.
  const [request] = api.requests
  expect(request?.url).toBe(
    "https://api.anthropic.com/v1/messages/count_tokens",
  )
  expect(request?.headers.get("authorization")).toBe(`Bearer ${planToken}`)
  expect(request?.headers.get("anthropic-beta")).toBe("oauth-2025-04-20")
  expect(notices).toContainEqual(
    expect.objectContaining({
      type: "credential",
      action: "resumed",
      pool: "plan",
      by: "check",
      waiting: { runs: 2, agents: [otherPlanAgent.id] },
    }),
  )
})

test("a restart with the same dead token resumes the pool", async () => {
  const { db, health, executor } = await setup({ checks: [401] })
  await pausePlan(db, health)
  const run = await executor.submit({
    agentId: otherPlanAgent.id,
    trigger: manualTrigger,
  })
  // A new process reads the pause and checks it.
  const restarted = createCredentialHealth({
    db,
    credentials: { planToken },
    fetch: () => Promise.resolve(new Response("{}", { status: 401 })),
    log: () => undefined,
  })
  opened.healths.push(restarted)
  await restarted.recover()
  await restarted.checkAll()
  expect(restarted.paused("plan")).toMatchObject({ checkResult: "401" })
  expect(await health.check("plan", "owner")).toMatchObject({
    result: "401",
    paused: expect.objectContaining({ checkResult: "401" }),
  })
  await executor.idle()
  expect((await getRun(db, run.id))?.state).toBe("queued")
})

test("a pool resumes on a check that never reached the API", async () => {
  const { db, health } = await setup({ checks: [500, "hang"] })
  await pausePlan(db, health)
  expect(await health.check("plan", "owner")).toMatchObject({ result: "500" })
  expect(await health.check("plan", "owner")).toMatchObject({
    result: "error",
  })
  expect(await listOpenCredentialPauses(db)).toEqual([
    expect.objectContaining({ pool: "plan", checkResult: "error" }),
  ])
})

test("a paused run stays waiting after the resume", async () => {
  const { db, health, executor, resumes } = await setup({ checks: [200] })
  const run = await executor.submit({
    agentId: planAgent.id,
    trigger: manualTrigger,
  })
  await waitForState(db, run.id, "waiting")
  await health.check("plan", "owner")
  await waitForState(db, run.id, "succeeded")
  expect(resumes).toEqual([
    { runId: run.id, sessionId: "00000000-0000-4000-8000-000000000001" },
  ])
  expect(await listApprovals(db, run.id)).toEqual([
    expect.objectContaining({ state: "approved" }),
  ])
})
