import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { createApprovals } from "../controls/approvals"
import { listApprovals, openApprovals } from "../db/approvals"
import { migrate } from "../db/migrate"
import { insertModelRequest } from "../db/model-requests"
import { createDb, type Db } from "../db/pool"
import {
  appendEvents,
  createRun,
  getRun,
  moveRun,
  readEventsAfter,
  setRunUsage,
} from "../db/runs"
import {
  createExecutor,
  type Executor,
  type ExecutorNotice,
} from "../runs/executor"
import { createFakeRunner, defaultFixtureDir } from "../runtime/fake-runner"
import { createEnforcer, createMeter, type EnforcerDeps } from "./enforce"
import { monthPeriod } from "./samples"
import {
  defineAgent,
  definePlaceholder,
  defineTool,
  manual,
  type Agent,
  type AgentDefinition,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { hookedDb } from "@/tests/support/faulty-db"
import { listRunSamples } from "@/tests/support/samples"

import type { StoredEvent } from "@jrnxf/agents/chat/protocol"

import type { Registry } from "../registry"
import type {
  ResumeRunInput,
  RunOutcome,
  Runner,
  StartRunInput,
  ToolDecider,
} from "../runtime/runner"

let postgres: TestPostgres

// Each table of the schema, except the one that records the migrations.
let tables: string[] = []

beforeAll(async () => {
  postgres = await startPostgres()
  // One migration for the whole file. A new database for each test made a
  // database and ran every migration again. That took 0.3s to 0.5s on a busy
  // machine, and one CREATE DATABASE took 4.4s. Each test has a limit of 5s.
  await migrate(postgres.url)
  const db = createDb(postgres.url)
  try {
    const rows = await db.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> 'pgmigrations'`,
    )
    tables = rows.map((row) => `"${row.tablename}"`)
    if (tables.length === 0) throw new Error("No tables to empty.")
  } finally {
    await db.close()
  }
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await postgres?.stop()
})

// The samples of the plan are global, so each test starts with empty tables:
// a ceiling that one test stores must not hold the runs of another.
const opened: { dbs: Db[]; executors: Executor[]; dirs: string[] } = {
  dbs: [],
  executors: [],
  dirs: [],
}

afterEach(async () => {
  for (const executor of opened.executors.splice(0)) await executor.close()
  for (const db of opened.dbs.splice(0)) await db.close()
  for (const dir of opened.dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

// The executors of the last test are closed in afterEach, so nothing writes
// while the tables are emptied.
async function freshDb(): Promise<Db> {
  const db = createDb(postgres.url)
  opened.dbs.push(db)
  await db.query(`TRUNCATE ${tables.join(", ")} RESTART IDENTITY CASCADE`)
  return db
}

// The four tools of the recordings that start with demo.
const demoTool = (name: string, effect: "read" | "write") =>
  defineTool({
    name,
    description: `The ${name} tool.`,
    effect,
    input: z.object({ name: z.string() }),
    handler: async () => "done",
  })

const demoTools = [
  demoTool("demo.add_event", "write"),
  demoTool("demo.read_note", "read"),
  demoTool("demo.save_note", "write"),
  demoTool("demo.send_mail", "write"),
]

function shared(id: string): Omit<AgentDefinition, "pool" | "budget"> {
  return {
    id,
    description: `The agent ${id}.`,
    model: "claude-haiku-5-5",
    triggers: [manual()],
    tools: [],
    limits: { maxTurns: 6 },
    title: () => id,
    prompt: () => "Do the work.",
  }
}

// Plays defer-allow: the save_note call is `auto`, so only the budget can
// make the run wait.
const planAsk = defineAgent({
  ...shared("plan-ask"),
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  tools: demoTools,
  policy: { "demo.save_note": "auto" },
})
const planText = defineAgent({
  ...shared("plan-text"),
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
})
const apiQueue = defineAgent({
  ...shared("api-queue"),
  pool: "api",
  budget: { usdPerMonth: 20, atBudget: "queue" },
})
const apiText = defineAgent({
  ...shared("api-text"),
  pool: "api",
  budget: { usdPerMonth: 20, atBudget: "queue" },
})

const agents: Agent[] = [planAsk, planText, apiQueue, apiText]

const registry: Registry = (() => {
  const placeholder = definePlaceholder({
    id: "later",
    description: "A placeholder.",
    order: 1,
  })
  return {
    list: () => [...agents, placeholder],
    agents: () => agents,
    get: (id) => [...agents, placeholder].find((entry) => entry.id === id),
    getAgent: (id) => agents.find((agent) => agent.id === id),
    source: () => undefined,
  }
})()

const manualTrigger = { kind: "manual" } as const

type Spy = {
  runner: Runner
  starts: string[]
  resumes: ResumeRunInput[]
}

// Wraps a runner to see the starts and the resumes, and to wrap the decider
// of each stream.
function spy(
  inner: Runner,
  wrap: (decide: ToolDecider, runId: string) => ToolDecider = (d) => d,
): Spy {
  const starts: string[] = []
  const resumes: ResumeRunInput[] = []
  const wrapped = <T extends StartRunInput>(input: T): T =>
    input.decide === undefined
      ? input
      : { ...input, decide: wrap(input.decide, input.run.id) }
  return {
    starts,
    resumes,
    runner: {
      start(input) {
        starts.push(input.run.id)
        return inner.start(wrapped(input))
      },
      resume(input) {
        resumes.push(input)
        return inner.resume(wrapped(input))
      },
    },
  }
}

// The recording that a run of planAsk starts with.
const planAskStart = "defer-allow.start"

function fakeRunner(fixtureDir = defaultFixtureDir): Runner {
  return createFakeRunner({
    fixtureDir,
    recordings: (agent) =>
      agent.id === planAsk.id
        ? { start: planAskStart, resumes: ["defer-allow.resume"] }
        : { start: "text", resumes: ["text"] },
  })
}

function makeExecutor(
  db: Db,
  runner: Runner,
  options: {
    now?: () => Date
    planCeiling?: number
    agentPlanUsdPerWeek?: number
    apiCreditMonthlyUsd?: number
  } = {},
): Executor {
  const executor = createExecutor({
    db,
    runner,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    now: options.now,
    budget: {
      planCeiling: options.planCeiling ?? 0.9,
      agentPlanUsdPerWeek: options.agentPlanUsdPerWeek,
      apiCreditMonthlyUsd: options.apiCreditMonthlyUsd ?? 100,
    },
  })
  opened.executors.push(executor)
  return executor
}

type BudgetNoticeOf = Extract<ExecutorNotice, { type: "budget" }>

function budgetNotices(executor: Executor): BudgetNoticeOf[] {
  const seen: BudgetNoticeOf[] = []
  executor.subscribeAll((notice) => {
    if (notice.type === "budget") seen.push(notice)
  })
  return seen
}

// The reset time of the 7-day plan window in a recording, as its
// rate_limit_event holds it. A recording is a real session, so this time is
// fixed in the past. On a clock after it, the plan sample of the recording is
// out of date and does not count.
async function recordedWindowReset(recording: string): Promise<Date> {
  const text = await readFile(
    join(defaultFixtureDir, `${recording}.jsonl`),
    "utf8",
  )
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue
    const event = JSON.parse(line) as {
      type?: string
      rate_limit_info?: { resetsAt?: number }
    }
    const resetsAt = event.rate_limit_info?.resetsAt
    if (event.type === "rate_limit_event" && resetsAt !== undefined) {
      return new Date(resetsAt * 1000)
    }
  }
  throw new Error(`The recording ${recording} has no rate_limit_event.`)
}

// One day before the reset of a recording, so a test clock stays inside its
// recorded window.
async function insideRecordedWindow(recording: string): Promise<Date> {
  const reset = await recordedWindowReset(recording)
  return new Date(reset.getTime() - 24 * 60 * 60 * 1000)
}

// A run of the agent that ended with this cost, created now.
async function seedSpend(db: Db, agent: Agent, costUsd: number) {
  const run = await createRun(db, {
    agentId: agent.id,
    trigger: manualTrigger,
    title: "Earlier run",
    pool: agent.pool,
  })
  await moveRun(db, run.id, "running")
  await setRunUsage(db, run.id, {
    costUsd,
    tokens: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
  })
  await moveRun(db, run.id, "succeeded")
  return run
}

// The same, but the run was created and ended at `createdAt`.
async function seedSpendAt(
  db: Db,
  agent: Agent,
  costUsd: number,
  createdAt: Date,
) {
  const run = await seedSpend(db, agent, costUsd)
  await db.query(
    "UPDATE runs SET created_at = $2, ended_at = $2 WHERE id = $1",
    [run.id, createdAt],
  )
  return run
}

// A plan sample, as a rate_limit_event of an earlier run stores it.
async function seedSample(
  db: Db,
  sample: { utilization: number; resetsAt: Date },
) {
  const run = await seedSpend(db, planText, 0)
  await appendEvents(db, run.id, [
    {
      type: "rate_limit.sample",
      seq: 1,
      window: "seven_day",
      utilization: sample.utilization,
      resetsAt: Math.floor(sample.resetsAt.getTime() / 1000),
      status: "allowed",
    },
  ])
}

async function stateOf(db: Db, runId: string) {
  return (await getRun(db, runId))?.state
}

async function waitFor(
  check: () => Promise<boolean>,
  what: string,
  timeoutMs = 5_000,
): Promise<void> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (await check()) return
    await Bun.sleep(10)
  }
  throw new Error(`Timed out: ${what}`)
}

const waitForState = (db: Db, runId: string, state: string) =>
  waitFor(async () => (await stateOf(db, runId)) === state, `${runId} ${state}`)

describe("the meter of a live stream", () => {
  const usage = (step: number, outputTokens: number): StoredEvent => ({
    type: "step.usage",
    seq: step,
    step,
    inputTokens: 0,
    outputTokens,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    thinkingTokens: 0,
  })

  test("estimates the open query from its step usage", () => {
    const meter = createMeter("claude-haiku-4-5")
    meter.observe(usage(1, 1_000_000))
    // 1 USD for each million input tokens, output at 5 times that.
    expect(meter.usd()).toBeCloseTo(5, 9)
  })

  test("takes the model of the stream from run.start", () => {
    const meter = createMeter("claude-haiku-4-5")
    meter.observe({
      type: "run.start",
      seq: 1,
      model: "claude-sonnet-5-5",
      tools: [],
      sessionId: "s",
      resumed: false,
    })
    meter.observe(usage(2, 1_000_000))
    expect(meter.usd()).toBeCloseTo(10, 9)
  })

  test("swaps the estimate for the cost of the query at its result", () => {
    const meter = createMeter("claude-haiku-4-5")
    meter.observe(usage(1, 1_000_000))
    meter.observe({
      type: "cost",
      seq: 2,
      queryCostUsd: 0.25,
      totalCostUsd: 0.25,
      steps: [{ step: 1, costUsd: 0.25 }],
      estimate: true,
    })
    expect(meter.usd()).toBeCloseTo(0.25, 9)
    meter.observe(usage(3, 1_000_000))
    expect(meter.usd()).toBeCloseTo(5.25, 9)
  })

  test("marks a rejection by the plan with its latest reset time", () => {
    const meter = createMeter("claude-haiku-4-5")
    const sample = (status: string, resetsAt: number | null): StoredEvent => ({
      type: "rate_limit.sample",
      seq: 1,
      window: "five_hour",
      utilization: 1,
      resetsAt,
      status,
    })
    expect(meter.rejection()).toBeNull()
    // Every recording names overageStatus "rejected" with status "allowed".
    meter.observe(sample("allowed", 100))
    expect(meter.rejection()).toBeNull()
    meter.observe(sample("rejected", 100))
    meter.observe(sample("rejected", 300))
    meter.observe(sample("rejected", null))
    expect(meter.rejection()).toEqual({
      window: "five_hour",
      utilization: 1,
      resetsAt: 300,
    })
  })
})

describe("an agent at its budget", () => {
  test("C19: an API-pool queue agent keeps its new run queued and notifies the owner", async () => {
    const db = await freshDb()
    const realNow = new Date()
    let now = realNow
    await seedSpend(db, apiQueue, 20)
    const watched = spy(fakeRunner())
    const executor = makeExecutor(db, watched.runner, { now: () => now })
    const notices = budgetNotices(executor)

    const held = await executor.submit({
      agentId: apiQueue.id,
      trigger: manualTrigger,
    })
    await executor.idle()

    expect(await stateOf(db, held.id)).toBe("queued")
    // The held run takes no slot.
    expect(executor.slots()).toEqual({ live: 0, queued: 1 })
    expect(watched.starts).toEqual([])
    expect(notices).toMatchObject([
      {
        type: "budget",
        runId: held.id,
        agentId: apiQueue.id,
        budget: {
          reason: "agent",
          action: "queued",
          spentUsd: 20,
          limitUsd: 20,
          window: null,
          utilization: null,
          ceiling: null,
          // The budget starts again with the next month.
          resumeAt: monthPeriod(realNow).end.toISOString(),
        },
      },
    ])

    // The held run does not block another agent. Its end checks the held
    // runs again, and the notice does not come again.
    const other = await executor.submit({
      agentId: apiText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, other.id, "succeeded")
    await executor.idle()
    expect(await stateOf(db, held.id)).toBe("queued")
    expect(notices).toHaveLength(1)

    // A new month starts the budget again. The next end of a run checks
    // the held runs.
    now = new Date(monthPeriod(realNow).end.getTime() + 60_000)
    const third = await executor.submit({
      agentId: apiText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, third.id, "succeeded")
    await waitForState(db, held.id, "succeeded")
    expect(watched.starts).toEqual([other.id, third.id, held.id])
  })

  test("a cancel takes a held run out", async () => {
    const db = await freshDb()
    await seedSpend(db, apiQueue, 25)
    const executor = makeExecutor(db, fakeRunner())
    const held = await executor.submit({
      agentId: apiQueue.id,
      trigger: manualTrigger,
    })
    await executor.idle()

    expect(executor.dequeue(held.id)).toBe(true)
    await executor.settleCancelled(held.id, "queued")
    expect(executor.slots()).toEqual({ live: 0, queued: 0 })
    expect(await stateOf(db, held.id)).toBe("cancelled")
  })

  // Bug: "Start past the limit" lets every run of the agent pass, or the run
  // that passed stops at its next step on the same limit.
  test("Start past the limit starts one held run to its end, and the next run of the agent still waits", async () => {
    const db = await freshDb()
    await seedSpend(db, apiQueue, 20)
    const watched = spy(fakeRunner())
    const executor = makeExecutor(db, watched.runner)
    const first = await executor.submit({
      agentId: apiQueue.id,
      trigger: manualTrigger,
    })
    const second = await executor.submit({
      agentId: apiQueue.id,
      trigger: manualTrigger,
    })
    await executor.idle()

    const hold = executor.hold(first.id)
    expect(hold?.layer).toBe("budget")
    expect(hold?.limits[0]).toMatchObject({
      limit: "agent_budget",
      held: true,
      used: 20,
      max: 20,
      overridable: true,
      override: null,
    })

    expect((await executor.overrideBudget(first.id, "owner")).kind).toBe(
      "overridden",
    )
    await waitForState(db, first.id, "succeeded")
    await executor.idle()
    expect(await stateOf(db, second.id)).toBe("queued")
    expect(watched.starts).toEqual([first.id])
    // A run that no longer waits takes no override.
    expect((await executor.overrideBudget(first.id, "owner")).kind).toBe(
      "not_held",
    )
  })

  test("C20: a plan-pool ask agent stops the live run at its next step and asks", async () => {
    const db = await freshDb()
    await seedSpend(db, planAsk, 5)
    const watched = spy(fakeRunner())
    const executor = makeExecutor(db, watched.runner)
    const notices = budgetNotices(executor)

    const run = await executor.submit({
      agentId: planAsk.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "waiting")
    await executor.idle()

    // The save_note call is `auto`, so this approval is the budget alone.
    const approvals = await listApprovals(db, run.id)
    expect(approvals).toHaveLength(1)
    const [approval] = approvals
    expect(approval).toMatchObject({
      kind: "budget",
      toolName: "budget",
      toolUseId: "toolu_fixture_01",
      input: { budget: "agent" },
      state: "pending",
      resumeAt: null,
    })
    expect(approval?.step).not.toBeNull()
    expect(notices.map((notice) => notice.budget)).toMatchObject([
      {
        reason: "agent",
        action: "ask",
        spentUsd: 5,
        limitUsd: 5,
        window: null,
        utilization: null,
        ceiling: null,
        resumeAt: null,
      },
    ])

    // Approve: the run goes on past its budget, to its end.
    await createApprovals({ db, executor }).answer(approval?.id ?? "", {
      decision: "approve",
      note: "Finish this one.",
    })
    await waitForState(db, run.id, "succeeded")
    expect(watched.resumes[0]?.prompt).toBe(
      "The owner let the run go on past its budget. Note from the owner: Finish this one.",
    )
    // The answer covers the rest of the run, so the end keeps it.
    const [ended] = await listApprovals(db, run.id)
    expect(ended?.state).toBe("approved")
  })

  test("a deny of the budget stops the run", async () => {
    const db = await freshDb()
    await seedSpend(db, planAsk, 6)
    const watched = spy(fakeRunner())
    const executor = makeExecutor(db, watched.runner)

    const run = await executor.submit({
      agentId: planAsk.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "waiting")
    const [approval] = await listApprovals(db, run.id)
    await createApprovals({ db, executor }).answer(approval?.id ?? "", {
      decision: "deny",
    })

    await waitForState(db, run.id, "cancelled")
    expect(watched.resumes).toEqual([])
  })

  test("an ask agent under its budget runs with no approval", async () => {
    const db = await freshDb()
    await seedSpend(db, planAsk, 4.99)
    const executor = makeExecutor(db, fakeRunner())
    const notices = budgetNotices(executor)

    const run = await executor.submit({
      agentId: planAsk.id,
      trigger: manualTrigger,
    })
    // defer-allow.start ends deferred, and an `auto` call has no approval,
    // so the run fails. The point here is that no budget approval opened.
    await executor.idle()
    expect(await listApprovals(db, run.id)).toEqual([])
    expect(notices).toEqual([])
  })
})

describe("the global ceiling", () => {
  test("C21: no plan-pool run starts at the ceiling, and API-pool runs go on", async () => {
    const db = await freshDb()
    // In whole seconds, as the event stores it.
    const resetsAt = new Date(
      Math.floor(Date.now() / 1000) * 1000 + 2 * 60 * 60 * 1000,
    )
    await seedSample(db, { utilization: 0.9, resetsAt })
    const watched = spy(fakeRunner())
    const executor = makeExecutor(db, watched.runner)
    const notices = budgetNotices(executor)

    const plan = await executor.submit({
      agentId: planText.id,
      trigger: manualTrigger,
    })
    const api = await executor.submit({
      agentId: apiText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, api.id, "succeeded")
    await executor.idle()

    // The recording of the API run holds a newer 7-day sample at 0.43. The
    // plan windows come from plan-pool runs only, so it frees no slot.
    expect(await stateOf(db, plan.id)).toBe("queued")
    expect(watched.starts).toEqual([api.id])
    expect(notices.map((notice) => notice.budget)).toMatchObject([
      {
        reason: "ceiling",
        action: "queued",
        spentUsd: null,
        limitUsd: null,
        window: "seven_day",
        utilization: 0.9,
        ceiling: 0.9,
        resumeAt: resetsAt.toISOString(),
      },
    ])
  })

  test("a live plan-pool run at the ceiling stops at its next step and asks", async () => {
    const db = await freshDb()
    // The recording samples the 7-day window at 0.43 before its tool call.
    // The decider waits for that sample, as the consumer lags the runner.
    const watched = spy(fakeRunner(), (decide, runId) => async (call) => {
      await waitFor(
        async () => (await listRunSamples(db, runId)).length > 0,
        "the sample of the run",
      )
      return decide(call)
    })
    // The clock stays in the recorded week. A reset in the past starts a new,
    // empty week, and the run never reaches the ceiling.
    const clock = await insideRecordedWindow(planAskStart)
    const executor = makeExecutor(db, watched.runner, {
      planCeiling: 0.4,
      now: () => clock,
    })
    const notices = budgetNotices(executor)

    const run = await executor.submit({
      agentId: planAsk.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "waiting")

    const [approval] = await listApprovals(db, run.id)
    expect(approval).toMatchObject({
      kind: "budget",
      input: { budget: "ceiling" },
      state: "pending",
    })
    expect(notices.map((notice) => notice.budget)).toMatchObject([
      {
        reason: "ceiling",
        action: "ask",
        spentUsd: null,
        limitUsd: null,
        window: "seven_day",
        utilization: 0.43,
        ceiling: 0.4,
        resumeAt: null,
      },
    ])
  })
})

describe("the agent share of the plan", () => {
  const dayMs = 24 * 60 * 60 * 1000

  test("holds a new plan-pool run when all agents together are at the cap", async () => {
    const db = await freshDb()
    // Each agent is under its own budget of 5. Together they reach 6.
    await seedSpend(db, planAsk, 3)
    await seedSpend(db, planText, 3)
    const watched = spy(fakeRunner())
    const executor = makeExecutor(db, watched.runner, {
      agentPlanUsdPerWeek: 6,
    })
    const notices = budgetNotices(executor)

    const plan = await executor.submit({
      agentId: planText.id,
      trigger: manualTrigger,
    })
    const api = await executor.submit({
      agentId: apiText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, api.id, "succeeded")
    await executor.idle()

    expect(await stateOf(db, plan.id)).toBe("queued")
    expect(watched.starts).toEqual([api.id])
    expect(notices.map((notice) => notice.budget)).toMatchObject([
      {
        reason: "agent-share",
        action: "queued",
        spentUsd: 6,
        limitUsd: 6,
        window: null,
        utilization: null,
        ceiling: null,
        // No plan window is known, so the last 7 days have no end.
        resumeAt: null,
      },
    ])
  })

  test("starts a run below the cap", async () => {
    const db = await freshDb()
    await seedSpend(db, planAsk, 3)
    await seedSpend(db, planText, 2.99)
    const watched = spy(fakeRunner())
    const executor = makeExecutor(db, watched.runner, {
      agentPlanUsdPerWeek: 6,
    })
    const run = await executor.submit({
      agentId: planText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "succeeded")
    expect(watched.starts).toEqual([run.id])
  })

  test("with no cap, only the budget of the agent applies", async () => {
    const db = await freshDb()
    await seedSpend(db, planAsk, 4)
    await seedSpend(db, planText, 4)
    const executor = makeExecutor(db, fakeRunner())
    const run = await executor.submit({
      agentId: planText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "succeeded")
  })

  test("a run outside the 7-day window does not count", async () => {
    const db = await freshDb()
    await seedSpend(db, planAsk, 3)
    await seedSpendAt(db, planAsk, 50, new Date(Date.now() - 8 * dayMs))
    const executor = makeExecutor(db, fakeRunner(), {
      agentPlanUsdPerWeek: 5,
    })
    const run = await executor.submit({
      agentId: planText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "succeeded")
  })

  test("the safety stop and the share are separate reasons", async () => {
    const db = await freshDb()
    const resetsAt = new Date(
      Math.floor(Date.now() / 1000) * 1000 + 2 * 60 * 60 * 1000,
    )
    await seedSample(db, { utilization: 0.95, resetsAt })
    await seedSpend(db, planAsk, 6)
    const executor = makeExecutor(db, fakeRunner(), {
      agentPlanUsdPerWeek: 5,
    })
    const notices = budgetNotices(executor)
    await executor.submit({ agentId: planText.id, trigger: manualTrigger })
    await executor.idle()
    // The ceiling comes first.
    expect(notices.map((notice) => notice.budget.reason)).toEqual(["ceiling"])
  })

  test("a live run asks at the cap, and an approval lets it go on", async () => {
    const db = await freshDb()
    // Another agent spends past the cap while the run is live.
    let seeded = false
    const watched = spy(fakeRunner(), (decide) => async (call) => {
      if (!seeded) {
        seeded = true
        await seedSpend(db, planText, 3)
      }
      return decide(call)
    })
    const executor = makeExecutor(db, watched.runner, {
      agentPlanUsdPerWeek: 3,
    })
    const notices = budgetNotices(executor)
    const run = await executor.submit({
      agentId: planAsk.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "waiting")

    const [approval] = await listApprovals(db, run.id)
    expect(approval).toMatchObject({
      kind: "budget",
      input: { budget: "agent-share" },
      state: "pending",
    })
    expect(notices.map((notice) => notice.budget)).toMatchObject([
      {
        reason: "agent-share",
        action: "ask",
        spentUsd: 3,
        limitUsd: 3,
        window: null,
        utilization: null,
        ceiling: null,
        resumeAt: null,
      },
    ])

    await createApprovals({ db, executor }).answer(approval?.id ?? "", {
      decision: "approve",
    })
    await waitForState(db, run.id, "succeeded")
    expect(watched.resumes).toHaveLength(1)
  })
})

describe("the API cap", () => {
  test("holds a new API-pool run when all agents together are at the cap", async () => {
    const db = await freshDb()
    // Each agent is under its own budget of 20.
    await seedSpend(db, apiQueue, 15)
    await seedSpend(db, apiText, 15)
    const watched = spy(fakeRunner())
    const executor = makeExecutor(db, watched.runner, {
      apiCreditMonthlyUsd: 30,
    })
    const notices = budgetNotices(executor)
    const held = await executor.submit({
      agentId: apiText.id,
      trigger: manualTrigger,
    })
    await executor.idle()

    expect(await stateOf(db, held.id)).toBe("queued")
    expect(watched.starts).toEqual([])
    expect(notices.map((notice) => notice.budget)).toMatchObject([
      {
        reason: "api-cap",
        action: "queued",
        spentUsd: 30,
        limitUsd: 30,
        window: null,
        utilization: null,
        ceiling: null,
        resumeAt: monthPeriod(new Date()).end.toISOString(),
      },
    ])
  })

  test("starts a run below the cap", async () => {
    const db = await freshDb()
    await seedSpend(db, apiQueue, 15)
    await seedSpend(db, apiText, 14.99)
    const executor = makeExecutor(db, fakeRunner(), {
      apiCreditMonthlyUsd: 30,
    })
    const run = await executor.submit({
      agentId: apiText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "succeeded")
  })

  test("a run of another month does not count", async () => {
    const db = await freshDb()
    const lastMonth = new Date(monthPeriod(new Date()).start.getTime() - 1000)
    await seedSpendAt(db, apiQueue, 100, lastMonth)
    const executor = makeExecutor(db, fakeRunner(), {
      apiCreditMonthlyUsd: 100,
    })
    const run = await executor.submit({
      agentId: apiText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "succeeded")
  })

  test("a plan-pool run does not hold at the API cap", async () => {
    const db = await freshDb()
    await seedSpend(db, apiQueue, 15)
    const executor = makeExecutor(db, fakeRunner(), {
      apiCreditMonthlyUsd: 10,
    })
    const run = await executor.submit({
      agentId: planText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "succeeded")
  })
})

// A copy of text.jsonl where the plan rejects the query: the rate_limit
// event says "rejected" and the result is an error. This shape is made up
// for the test, as no live run has recorded a rejection yet.
async function rejectionFixtures(resetsAt: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "budget-"))
  opened.dirs.push(dir)
  const text = await readFile(join(defaultFixtureDir, "text.jsonl"), "utf8")
  const lines = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
  const rejected = lines.map((line) => {
    if (line.type === "rate_limit_event") {
      const info = line.rate_limit_info as Record<string, unknown>
      return {
        ...line,
        rate_limit_info: {
          ...info,
          status: "rejected",
          rateLimitType: "five_hour",
          resetsAt,
          unifiedWindows: {
            five_hour: { utilization: 1, resetsAt, status: "rejected" },
          },
        },
      }
    }
    if (line.type === "result") {
      return { ...line, is_error: true, api_error_status: 429 }
    }
    return line
  })
  await writeFile(
    join(dir, "rejected.jsonl"),
    rejected.map((line) => JSON.stringify(line)).join("\n"),
  )
  await writeFile(join(dir, "text.jsonl"), text)
  return dir
}

function rejectionRunner(dir: string): Runner {
  return createFakeRunner({
    fixtureDir: dir,
    recordings: { start: "rejected", resumes: ["text"] },
  })
}

describe("a rejection by the plan", () => {
  // Two seconds ahead: the reset time is in whole seconds.
  const soon = () => Math.floor(Date.now() / 1000) + 2

  test("pauses the run until the reset time, then resumes it on the same session", async () => {
    const db = await freshDb()
    const resetsAt = soon()
    const watched = spy(rejectionRunner(await rejectionFixtures(resetsAt)))
    const executor = makeExecutor(db, watched.runner)
    const notices = budgetNotices(executor)

    const run = await executor.submit({
      agentId: planText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "waiting")

    const [approval] = await listApprovals(db, run.id)
    expect(approval).toMatchObject({
      kind: "budget",
      toolName: "budget",
      input: { budget: "rejected" },
      state: "pending",
      resumeAt: new Date(resetsAt * 1000),
    })
    expect(notices.map((notice) => notice.budget)).toEqual([
      {
        reason: "rejected",
        action: "paused",
        spentUsd: null,
        limitUsd: null,
        window: "five_hour",
        utilization: 1,
        ceiling: null,
        resumeAt: new Date(resetsAt * 1000).toISOString(),
      },
    ])

    await waitForState(db, run.id, "succeeded")
    const [resume] = watched.resumes
    expect(resume?.sessionId).toBe("00000000-0000-4000-8000-000000000001")
    expect(resume?.prompt).toBe(
      "The usage limit of the plan stopped the run before it finished. The limit has reset. Go on with the task.",
    )
    const [answered] = await listApprovals(db, run.id)
    expect(answered?.state).toBe("approved")
  })

  test("resumes after a restart of the service", async () => {
    const db = await freshDb()
    const dir = await rejectionFixtures(soon())
    const first = makeExecutor(db, rejectionRunner(dir))
    const run = await first.submit({
      agentId: planText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "waiting")
    await first.close()

    const second = makeExecutor(db, rejectionRunner(dir))
    await second.recover()
    await waitForState(db, run.id, "succeeded")
  })

  test("an API-pool run that fails is not a rejection", async () => {
    const db = await freshDb()
    const executor = makeExecutor(
      db,
      rejectionRunner(await rejectionFixtures(soon())),
    )
    const run = await executor.submit({
      agentId: apiText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "failed")
    expect(await listApprovals(db, run.id)).toEqual([])
  })
})

describe("the meter and the long-prompt price", () => {
  test("a later step of a long call keeps the long price of the call", () => {
    const meter = createMeter("claude-haiku-5-5")
    const step = (n: number, counts: Partial<StoredEvent>): StoredEvent =>
      ({
        type: "step.usage",
        seq: n,
        step: n,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        thinkingTokens: 0,
        ...counts,
      }) as StoredEvent
    // Only the first step of a call has the prompt: 150k tokens, over the
    // 100k line. The next step has 1M output tokens and no input.
    meter.observe(step(1, { inputTokens: 150_000 }))
    const first = meter.usd()
    expect(first).toBeCloseTo((150_000 * 0.5) / 1e6, 9)
    meter.observe(step(2, { outputTokens: 1_000_000 }))
    // Output at 5 times the long input price of 0.5.
    expect(meter.usd() - first).toBeCloseTo(2.5, 9)
    // A short call after it takes the base price again.
    meter.observe(step(3, { inputTokens: 1000 }))
    meter.observe(step(4, { outputTokens: 1_000_000 }))
    expect(meter.usd() - first).toBeCloseTo(2.5 + 0.0001 + 0.5, 9)
  })

  test("settledUsd leaves out the estimate of the open query", () => {
    const meter = createMeter("claude-haiku-4-5")
    meter.observe({
      type: "step.usage",
      seq: 1,
      step: 1,
      inputTokens: 0,
      outputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    })
    expect(meter.settledUsd()).toBe(0)
    meter.observe({
      type: "cost",
      seq: 2,
      queryCostUsd: 0.25,
      totalCostUsd: 0.25,
      steps: [{ step: 1, costUsd: 0.25 }],
      estimate: true,
    })
    expect(meter.settledUsd()).toBeCloseTo(0.25, 9)
  })
})

describe("the cost of a stream that ended with no result", () => {
  test("the run row keeps the settled cost of a failed stream", async () => {
    const db = await freshDb()
    const runner: Runner = {
      start: () => ({
        events: (async function* () {
          yield {
            type: "cost" as const,
            seq: 1,
            queryCostUsd: 0.4,
            totalCostUsd: 0.4,
            steps: [],
            estimate: true as const,
          }
        })(),
        outcome: Promise.resolve({
          status: "failed" as const,
          failure: { kind: "process" as const, message: "The child died." },
          result: null,
          sessionId: null,
          mapperState: {
            nextSeq: 2,
            nextStep: 1,
            costBaselineUsd: 0.4,
            waitingTools: [],
          },
          undeliveredSteers: [],
        }),
        steer: () => ({ id: "s" }),
        removeSteer: async () => "not_found" as const,
        interrupt: async () => undefined,
      }),
      resume: () => {
        throw new Error("No resume here.")
      },
    }
    const executor = makeExecutor(db, runner)
    const run = await executor.submit({
      agentId: planText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "failed")
    expect((await getRun(db, run.id))?.costUsd).toBeCloseTo(0.4, 6)
  })
})

// A db whose statements or connect can be made to fail or wait, to see the
// enforcer on a bad day.
function shaky(
  db: Db,
  hooks: {
    query?: (text: string) => Promise<void> | void
    connectFails?: () => boolean
  },
): Db {
  const hooked = hookedDb(db, (text) => hooks.query?.(text))
  return {
    ...hooked,
    pool: new Proxy(hooked.pool, {
      get(target, prop) {
        if (prop === "connect") {
          return async () => {
            if (hooks.connectFails?.() === true) throw new Error("db down")
            return target.connect()
          }
        }
        const value: unknown = Reflect.get(target, prop, target)
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value
      },
    }),
  }
}

function enforcerOf(db: Db, extra: Partial<EnforcerDeps> = {}) {
  const logs: string[] = []
  const answered: string[] = []
  const enforcer = createEnforcer({
    db,
    planCeiling: 0.9,
    apiCreditMonthlyUsd: 100,
    now: () => new Date(),
    log: (line) => logs.push(line),
    onAnswered: (result) => answered.push(result.approval.id),
    ...extra,
  })
  return { enforcer, logs, answered }
}

async function liveRun(db: Db, agent: Agent) {
  const run = await createRun(db, {
    agentId: agent.id,
    trigger: manualTrigger,
    title: "A run",
    pool: agent.pool,
  })
  await moveRun(db, run.id, "running")
  const read = await getRun(db, run.id)
  if (read === null) throw new Error("The run is gone.")
  return read
}

describe("the end of a pause that fails", () => {
  // A paused run: a pending budget approval with a resume time in the past.
  async function pausedRun(db: Db) {
    const run = await liveRun(db, planText)
    const resumeAt = new Date(Date.now() - 1000)
    await openApprovals(db, run.id, [
      {
        kind: "budget",
        toolName: "budget",
        toolUseId: "budget:rejected",
        input: { budget: "rejected" },
        matchKey: "budget:rejected",
        reason: null,
        question: "The plan limit stopped this run. Resume it now?",
        effect: "The service resumes the run.",
        fields: [],
        body: null,
        calls: 1,
        resumeAt,
      },
    ])
    const [approval] = await listApprovals(db, run.id)
    if (approval === undefined) throw new Error("No approval.")
    return { run, approval }
  }

  test("tries again while the run is not waiting yet", async () => {
    const db = await freshDb()
    const { run, approval } = await pausedRun(db)
    // The stream of the run has not ended yet, as at recover().
    await db.query("UPDATE runs SET state = 'running' WHERE id = $1", [run.id])
    // Each try of the end of the pause opens a connection: count them.
    let tries = 0
    const counted = shaky(db, {
      connectFails: () => {
        tries += 1
        return false
      },
    })
    const { enforcer, answered } = enforcerOf(counted, { retryBaseMs: 10 })
    enforcer.arm({ id: approval.id, resumeAt: approval.resumeAt })
    await waitFor(async () => tries >= 3, "three tries while the run runs")
    expect(answered).toEqual([])
    await db.query("UPDATE runs SET state = 'waiting' WHERE id = $1", [run.id])
    await waitFor(async () => answered.length === 1, "the pause ended")
    const [after] = await listApprovals(db, run.id)
    expect(after?.state).toBe("approved")
    enforcer.close()
  })

  test("tries again after a database error", async () => {
    const db = await freshDb()
    const { approval } = await pausedRun(db)
    let failures = 2
    const bad = shaky(db, { connectFails: () => failures-- > 0 })
    const { enforcer, answered, logs } = enforcerOf(bad, { retryBaseMs: 10 })
    enforcer.arm({ id: approval.id, resumeAt: approval.resumeAt })
    await waitFor(async () => answered.length === 1, "the pause ended")
    expect(logs.filter((line) => line.includes("db down"))).toHaveLength(2)
    enforcer.close()
  })

  test("stops when the owner answered first", async () => {
    const db = await freshDb()
    const { run, approval } = await pausedRun(db)
    const other = await pausedRun(db)
    await db.query(
      "UPDATE approvals SET state = 'approved', answered_at = now() WHERE id = $1",
      [approval.id],
    )
    await db.query("UPDATE runs SET state = 'running' WHERE id = $1", [run.id])
    let tries = 0
    const counted = shaky(db, {
      connectFails: () => {
        tries += 1
        return false
      },
    })
    const { enforcer, answered } = enforcerOf(counted, { retryBaseMs: 10 })
    enforcer.arm({ id: approval.id, resumeAt: approval.resumeAt })
    await waitFor(async () => tries === 1, "the try of the first pause")
    // A second pause that ends well, 100 ms later. A retry of the first one
    // comes 10 ms after its try, so before the second one.
    const resumeAt = new Date(Date.now() + 100)
    enforcer.arm({ id: other.approval.id, resumeAt })
    await waitFor(async () => answered.length === 1, "the second pause ended")
    expect(answered).toEqual([other.approval.id])
    // One try of each pause.
    expect(tries).toBe(2)
    enforcer.close()
  })
})

describe("the checks at the steps of a live stream", () => {
  const call = (toolUseId: string) => ({
    toolName: "demo.read_note" as const,
    toolUseId,
    input: {},
  })
  const allow = () => ({ decision: "allow" as const })

  test("a failed load of the approvals is not kept", async () => {
    const db = await freshDb()
    const run = await liveRun(db, planText)
    let failNext = true
    const bad = shaky(db, {
      query: (text) => {
        if (failNext && /from "approvals"/i.test(text)) {
          failNext = false
          throw new Error("db blip")
        }
      },
    })
    const { enforcer } = enforcerOf(bad)
    const stream = enforcer.openStream(run, planText, allow)
    await expect(stream.decide(call("a"))).rejects.toThrow("db blip")
    expect(await stream.decide(call("b"))).toEqual({ decision: "allow" })
    stream.close()
    enforcer.close()
  })

  test("parallel calls at the budget ask once, for the first call that read", async () => {
    const db = await freshDb()
    await seedSpend(db, planAsk, 6)
    const run = await liveRun(db, planAsk)
    // The read of the first call waits until the second call has decided.
    let slow = true
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const lagging = shaky(db, {
      query: async (text) => {
        if (slow && text.includes("usage_samples")) {
          slow = false
          await gate
        }
      },
    })
    const { enforcer } = enforcerOf(lagging)
    const stream = enforcer.openStream(run, planAsk, allow)
    const decisions = await Promise.all([
      stream.decide(call("first")),
      Promise.resolve(stream.decide(call("second"))).finally(release),
    ])
    expect(decisions).toEqual([{ decision: "defer" }, { decision: "defer" }])
    const stop = stream.stop({ status: "deferred" } as unknown as RunOutcome)
    expect(stop?.approval.toolUseId).toBe("second")
    expect([...(stop?.deferredIds ?? [])].toSorted()).toEqual([
      "first",
      "second",
    ])
    stream.close()
    enforcer.close()
  })
})

describe("review findings of the budget", () => {
  const call = (toolUseId: string) => ({
    toolName: "demo.read_note" as const,
    toolUseId,
    input: {},
  })
  const allow = () => ({ decision: "allow" as const })
  const costEvent = (usd: number): StoredEvent => ({
    type: "cost",
    seq: 1,
    queryCostUsd: usd,
    totalCostUsd: usd,
    steps: [],
    estimate: true,
  })

  test("a second close of an old stream keeps the meters of a newer stream", async () => {
    const db = await freshDb()
    const first = enforcerOf(db)
    const run1 = await liveRun(db, planAsk)
    const run2 = await liveRun(db, planAsk)
    const s1 = first.enforcer.openStream(run1, planAsk, allow)
    s1.close()
    const s2 = first.enforcer.openStream(run2, planAsk, allow)
    // The executor closes a stream in finish() and again in its finally.
    s1.close()
    s2.observe(costEvent(6))
    // 6 USD of a live stream is over the 5 USD budget.
    expect(await s2.decide(call("a"))).toEqual({ decision: "defer" })
    s2.close()
    first.enforcer.close()
  })

  // A model request of a sandbox run, as its proxy writes it.
  function proxyRecord(runId: string, costUsd: number) {
    return {
      requestId: crypto.randomUUID(),
      runId,
      path: "/v1/messages",
      model: planAsk.model,
      status: 200,
      refusal: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd,
      durationMs: 1,
      error: null,
    }
  }

  // Bug: a run whose claude runs in the sandbox counts each model request
  // two times, once from the proxy records and once from its stream, so the
  // agent stops at half its budget.
  test("a sandbox run counts the proxy records, not its stream", async () => {
    const db = await freshDb()
    const { enforcer } = enforcerOf(db)
    const run = await liveRun(db, planAsk)
    const stream = enforcer.openStream(run, planAsk, allow, {
      costFromProxy: true,
    })
    await insertModelRequest(db, proxyRecord(run.id, 3))
    stream.observe(costEvent(3))
    // 3 USD of a 5 USD budget. Counted two times, it would be 6.
    expect(await stream.decide(call("a"))).toEqual({ decision: "allow" })
    stream.close()
    enforcer.close()
  })

  // Bug: the budget of a sandbox run sees only the records of the proxy, so
  // a request that is still open, or a record that waits for its write,
  // passes the weekly budget unseen.
  test("a sandbox run counts the cost that the proxy holds", async () => {
    const db = await freshDb()
    let held = 0
    const { enforcer } = enforcerOf(db, {
      proxySpend: { agent: () => held, pool: () => held },
    })
    const run = await liveRun(db, planAsk)
    const stream = enforcer.openStream(run, planAsk, allow, {
      costFromProxy: true,
    })
    await insertModelRequest(db, proxyRecord(run.id, 3))
    expect(await stream.decide(call("a"))).toEqual({ decision: "allow" })
    // 3 USD of records and 2.5 USD held: past the 5 USD budget.
    held = 2.5
    expect(await stream.decide(call("b"))).toEqual({ decision: "defer" })
    stream.close()
    enforcer.close()
  })

  // Bug: a record is written after the read of the stored sums and before
  // the read of the held cost, so its cost is in neither figure.
  test("a record that is written during a read still counts", async () => {
    const db = await freshDb()
    let held = 0
    let runId = ""
    let writeDuringRead = false
    const racing: Db = {
      ...db,
      query: async (text, values) => {
        const rows = await db.query(text, values)
        if (writeDuringRead && text.includes("sum(r.cost_usd)")) {
          writeDuringRead = false
          await insertModelRequest(db, proxyRecord(runId, 2.5))
          held = 0
        }
        return rows as never
      },
    }
    const { enforcer } = enforcerOf(racing, {
      proxySpend: { agent: () => held, pool: () => held },
    })
    const run = await liveRun(db, planAsk)
    runId = run.id
    const stream = enforcer.openStream(run, planAsk, allow, {
      costFromProxy: true,
    })
    await insertModelRequest(db, proxyRecord(run.id, 3))
    // 3 USD of records and a 2.5 USD record that waits: past 5 USD.
    held = 2.5
    writeDuringRead = true
    expect(await stream.decide(call("a"))).toEqual({ decision: "defer" })
    stream.close()
    enforcer.close()
  })

  test("a second close of an old stream keeps the pool meters of a newer stream", async () => {
    const db = await freshDb()
    const { enforcer } = enforcerOf(db, { agentPlanUsdPerWeek: 5 })
    const run1 = await liveRun(db, planAsk)
    const run2 = await liveRun(db, planAsk)
    const s1 = enforcer.openStream(run1, planAsk, allow)
    s1.close()
    const s2 = enforcer.openStream(run2, planAsk, allow)
    s1.close()
    s2.observe(costEvent(6))
    // The streams of the pool spent 6 USD, over the cap of 5 USD.
    const run3 = await liveRun(db, planText)
    const check = await enforcer.checkStart(run3, planText)
    expect(check.kind).toBe("hold")
    s2.close()
    enforcer.close()
  })

  test("a later sample of the window that is not rejected clears the rejection", () => {
    const meter = createMeter("claude-haiku-4-5")
    const sample = (
      window: string,
      status: string,
      resetsAt: number,
    ): StoredEvent => ({
      type: "rate_limit.sample",
      seq: 1,
      window,
      utilization: 1,
      resetsAt,
      status,
    })
    meter.observe(sample("five_hour", "rejected", 100))
    meter.observe(sample("seven_day", "allowed", 200))
    // Another window does not clear it.
    expect(meter.rejection()?.window).toBe("five_hour")
    meter.observe(sample("five_hour", "allowed", 300))
    expect(meter.rejection()).toBeNull()
  })

  test("a rejection that a later sample cleared is not a pause", async () => {
    const db = await freshDb()
    const run = await liveRun(db, planText)
    const { enforcer } = enforcerOf(db)
    const stream = enforcer.openStream(run, planText, allow)
    const sample = (status: string, seq: number): StoredEvent => ({
      type: "rate_limit.sample",
      seq,
      window: "five_hour",
      utilization: 1,
      resetsAt: Math.floor(Date.now() / 1000) + 60,
      status,
    })
    stream.observe(sample("rejected", 1))
    stream.observe(sample("allowed", 2))
    const stop = stream.stop({
      status: "failed",
      sessionId: "s",
      failure: { kind: "process", message: "exit 1" },
    } as unknown as RunOutcome)
    expect(stop).toBeNull()
    stream.close()
    enforcer.close()
  })

  test("liveSpend gives the spend of the live streams by agent and pool", async () => {
    const db = await freshDb()
    const { enforcer } = enforcerOf(db)
    const stream = enforcer.openStream(
      await liveRun(db, planAsk),
      planAsk,
      allow,
    )
    stream.observe(costEvent(2))
    expect(enforcer.liveSpend.agent(planAsk.id)).toBeCloseTo(2, 6)
    expect(enforcer.liveSpend.agent(planText.id)).toBe(0)
    expect(enforcer.liveSpend.pool("plan")).toBeCloseTo(2, 6)
    expect(enforcer.liveSpend.pool("api")).toBe(0)
    stream.close()
    expect(enforcer.liveSpend.pool("plan")).toBe(0)
    enforcer.close()
  })

  test("arm waits by the injected clock", async () => {
    const db = await freshDb()
    const run = await liveRun(db, planText)
    await openApprovals(db, run.id, [
      {
        kind: "budget",
        toolName: "budget",
        toolUseId: "budget:rejected",
        input: { budget: "rejected" },
        matchKey: "budget:rejected",
        reason: null,
        question: "q",
        effect: "e",
        fields: [],
        body: null,
        calls: 1,
        resumeAt: new Date(Date.now() - 3_600_000 + 400),
      },
    ])
    const [approval] = await listApprovals(db, run.id)
    if (approval === undefined) throw new Error("No approval.")
    // The injected clock runs one hour behind the real clock.
    const { enforcer, answered } = enforcerOf(db, {
      now: () => new Date(Date.now() - 3_600_000),
    })
    // Read the delay of the timer that arm sets: the real clock would give 0.
    const delays: number[] = []
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((handler: () => void, delay?: number) => {
      delays.push(delay ?? 0)
      return realSetTimeout(handler, delay)
    }) as unknown as typeof setTimeout
    try {
      enforcer.arm({ id: approval.id, resumeAt: approval.resumeAt })
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
    expect(delays).toHaveLength(1)
    expect(delays[0]).toBeGreaterThan(0)
    expect(delays[0]).toBeLessThanOrEqual(400)
    expect(answered).toEqual([])
    await waitFor(async () => answered.length === 1, "the pause ended")
    enforcer.close()
  })
})

describe("the executor and a failing budget read", () => {
  test("a run whose start check throws is held and checked again", async () => {
    const real = await freshDb()
    let failures = 1
    const bad = shaky(real, {
      query: (text) => {
        if (failures > 0 && text.includes("usage_samples")) {
          failures -= 1
          throw new Error("db blip")
        }
      },
    })
    const executor = createExecutor({
      db: bad,
      runner: fakeRunner(),
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      budget: {
        planCeiling: 0.9,
        apiCreditMonthlyUsd: 100,
        retryMs: 50,
      },
    })
    opened.executors.push(executor)
    const run = await executor.submit({
      agentId: planText.id,
      trigger: manualTrigger,
    })
    await waitForState(real, run.id, "succeeded")
  })
})

describe("the steers of a run that the plan paused", () => {
  test("stay as notes, as the run resumes on the same session", async () => {
    const db = await freshDb()
    const dir = await rejectionFixtures(Math.floor(Date.now() / 1000) + 2)
    const runner = createFakeRunner({
      fixtureDir: dir,
      recordings: { start: "rejected", resumes: ["text"] },
      deltaDelayMs: 40,
    })
    const executor = makeExecutor(db, runner)
    let steered: { id: string } | null = null
    let runId = ""
    executor.subscribeAll((notice) => {
      if (
        notice.type === "event" &&
        notice.event.type === "text.delta" &&
        steered === null
      ) {
        runId = notice.runId
        steered = { id: "pending" }
        void executor.steer(notice.runId, "Make it short.").then((result) => {
          steered = result
        })
      }
    })
    const run = await executor.submit({
      agentId: planText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "waiting")
    expect(runId).toBe(run.id)
    const stored = await readEventsAfter(db, run.id, 0)
    const types = stored.map((event) => event.type)
    expect(types).toContain("steer")
    expect(types).not.toContain("steer.drop")
    expect(types).toContain("note")
  })
})
