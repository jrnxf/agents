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
} from "@/tests/support/postgres"

import { listApprovals } from "../db/approvals"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  appendEvents,
  createRun,
  getRun,
  moveRun,
  setRunUsage,
} from "../db/runs"
import { listRunSamples } from "../db/usage"
import type { Registry } from "../registry"
import { createApprovals } from "../controls/approvals"
import {
  createExecutor,
  type Executor,
  type ExecutorNotice,
} from "../runs/executor"
import type { StoredEvent } from "../runtime/events"
import { createFakeRunner, defaultFixtureDir } from "../runtime/fake-runner"
import type {
  ResumeRunInput,
  Runner,
  StartRunInput,
  ToolDecider,
} from "../runtime/runner"
import { createMeter, type BudgetNotice } from "./enforce"
import { monthPeriod } from "./samples"

let postgres: TestPostgres

beforeAll(async () => {
  postgres = await startPostgres()
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await postgres.stop()
})

// The samples of the plan are global, so each test gets its own database:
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

async function freshDb(): Promise<Db> {
  const url = await postgres.createDatabase()
  await migrate(url)
  const db = createDb(url)
  opened.dbs.push(db)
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
  wrap: (decide: ToolDecider, runId: string) => ToolDecider = (d) => d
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

function fakeRunner(fixtureDir = defaultFixtureDir): Runner {
  return createFakeRunner({
    fixtureDir,
    recordings: (agent) =>
      agent.id === planAsk.id
        ? { start: "defer-allow.start", resumes: ["defer-allow.resume"] }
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
  } = {}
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

// The same, but the run was created at `createdAt`.
async function seedSpendAt(
  db: Db,
  agent: Agent,
  costUsd: number,
  createdAt: Date
) {
  const run = await seedSpend(db, agent, costUsd)
  await db.query("UPDATE runs SET created_at = $2 WHERE id = $1", [
    run.id,
    createdAt,
  ])
  return run
}

// A plan sample, as a rate_limit_event of an earlier run stores it.
async function seedSample(
  db: Db,
  sample: { utilization: number; resetsAt: Date }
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
  timeoutMs = 5_000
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
    expect(notices).toEqual([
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
    expect(notices.map((notice) => notice.budget)).toEqual([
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
      "The owner let the run go on past its budget. Note from the owner: Finish this one."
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
      Math.floor(Date.now() / 1000) * 1000 + 2 * 60 * 60 * 1000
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
    expect(notices.map((notice) => notice.budget)).toEqual([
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
        "the sample of the run"
      )
      return decide(call)
    })
    const executor = makeExecutor(db, watched.runner, { planCeiling: 0.4 })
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
    expect(notices.map((notice) => notice.budget)).toEqual([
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
    expect(notices.map((notice) => notice.budget)).toEqual([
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
      Math.floor(Date.now() / 1000) * 1000 + 2 * 60 * 60 * 1000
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
    expect(notices.map((notice) => notice.budget)).toEqual([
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
    expect(notices.map((notice) => notice.budget)).toEqual([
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
    rejected.map((line) => JSON.stringify(line)).join("\n")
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
      "The usage limit of the plan stopped the run before it finished. The limit has reset. Go on with the task."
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
      rejectionRunner(await rejectionFixtures(soon()))
    )
    const run = await executor.submit({
      agentId: apiText.id,
      trigger: manualTrigger,
    })
    await waitForState(db, run.id, "failed")
    expect(await listApprovals(db, run.id)).toEqual([])
  })
})

// The notice types of the hook for T36, checked by the compiler.
const _notice: BudgetNotice = {
  reason: "agent",
  action: "queued",
  spentUsd: 1,
  limitUsd: 1,
  window: null,
  utilization: null,
  ceiling: null,
  resumeAt: null,
}
void _notice
