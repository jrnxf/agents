import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"
import { z } from "zod"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, type RunRecord } from "../db/runs"
import {
  defineAgent,
  manual,
  reminder,
  ToolError,
  type Agent,
  type ToolContext,
} from "../define"
import { createRunReminders } from "../reminders/run-reminders"
import { memoryStore } from "./kv"
import { remind } from "./remind"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  // The store adds a queue job with each reminder, so it needs the schema.
  await runMigrations({ connectionString: postgres.url })
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const agent: Agent = defineAgent({
  id: "pr-agent",
  description: "An agent that checks pull requests.",
  model: "haiku",
  pool: "api",
  triggers: [manual(), reminder({ input: z.object({ pr: z.number() }) })],
  tools: [remind],
  budget: { usdPerMonth: 1, atBudget: "queue" },
  limits: { maxTurns: 2 },
  title: () => "Check",
  prompt: () => "Check the pull request.",
})

function startRun(
  trigger: RunRecord["trigger"],
  retryOf?: string,
): Promise<RunRecord> {
  return createRun(db, {
    agentId: agent.id,
    trigger,
    title: "Check",
    pool: "api",
    ...(retryOf === undefined ? {} : { retryOf }),
  })
}

function contextOf(run: RunRecord, callId: string): ToolContext {
  return {
    run: { id: run.id, number: run.number },
    agent: { id: agent.id },
    toolCall: { id: callId },
    store: memoryStore(),
    reminders: createRunReminders(db, { agent, runId: run.id, pushOn: true }),
  }
}

/** A call of the tool as the ledger makes it: the input parsed first. */
async function call(run: RunRecord, callId: string, raw: unknown) {
  return remind.handler(remind.input.parse(raw), contextOf(run, callId))
}

function wake(pr: unknown = 12) {
  return { at: "2d", kind: "wake", text: "Check PR #12", input: { pr } }
}

async function countOf(runId: string): Promise<number> {
  const [row] = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM reminders WHERE created_by_run_id = $1",
    [runId],
  )
  return row?.n ?? 0
}

test("a replayed tool call sets two reminders", async () => {
  const run = await startRun({ kind: "manual", detail: null })
  const first = await call(run, "toolu_01", wake())
  // The ledger runs the handler again after a crash, with the same call id.
  expect(await call(run, "toolu_01", wake())).toEqual(first)
  expect(await countOf(run.id)).toBe(1)
  // The reconcile finds the same reminder.
  expect(
    await remind.reconcile?.({
      ...contextOf(run, "toolu_01"),
      input: remind.input.parse(wake()),
    }),
  ).toEqual(first)

  // A key from the model keeps one reminder across two calls.
  const keyed = { ...wake(), key: "pr-12-review" }
  const a = await call(run, "toolu_02", keyed)
  const b = await call(run, "toolu_03", keyed)
  expect(b).toEqual(a)
  expect(await countOf(run.id)).toBe(2)

  // A retry is a new run with new call ids. The key still finds the first.
  const retry = await startRun({ kind: "retry", detail: null }, run.id)
  expect(await call(retry, "toolu_04", keyed)).toEqual(a)
  expect(await countOf(retry.id)).toBe(0)
})

test("an agent that reminds itself wakes forever", async () => {
  let run = await startRun({ kind: "manual", detail: null })
  // Each wake starts run B, and run B sets the next wake: depth 1, 2, 3.
  for (let depth = 1; depth <= 3; depth++) {
    const set = await call(run, `toolu_depth_${depth}`, wake())
    run = await startRun({
      kind: "reminder",
      detail: { reminderId: set.id, late: 0 },
    })
  }
  const refused = call(run, "toolu_depth_4", wake())
  await expect(refused).rejects.toBeInstanceOf(ToolError)
  await expect(refused).rejects.toThrow("a chain of 3 wakes, the cap")
  expect(await countOf(run.id)).toBe(0)
  // A retry of the last run is still at the end of the chain.
  const retry = await startRun({ kind: "retry", detail: null }, run.id)
  await expect(call(retry, "toolu_depth_5", wake())).rejects.toThrow(
    "a chain of 3 wakes, the cap",
  )
  // A push to the owner still works at the cap.
  await call(run, "toolu_push", { at: "1h", kind: "push", text: "Stuck." })
  expect(await countOf(run.id)).toBe(1)
})

test("a wake with a bad input fails days later and not at once", async () => {
  const run = await startRun({ kind: "manual", detail: null })
  const refused = call(run, "toolu_bad", wake("twelve"))
  await expect(refused).rejects.toBeInstanceOf(ToolError)
  await expect(refused).rejects.toThrow(
    'The input does not fit the reminder() trigger of "pr-agent"',
  )
  expect(await countOf(run.id)).toBe(0)
})

test("an agent wakes another agent", async () => {
  // The input has no field for an agent, so a call cannot name one.
  expect(
    remind.input.safeParse({ ...wake(), agentId: "deploy-agent" }).success,
  ).toBe(false)
  const run = await startRun({ kind: "manual", detail: null })
  const set = await call(run, "toolu_own", wake())
  const [row] = await db.query<{ agent_id: string }>(
    "SELECT agent_id FROM reminders WHERE id = $1",
    [set.id],
  )
  expect(row?.agent_id).toBe("pr-agent")
})
