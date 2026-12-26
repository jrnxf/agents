import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"

import { subscribeAutomationChanges } from "../automations/changes"
import { repairAutomationJobs, runAutomationNow } from "../db/automation-runs"
import {
  getAutomation,
  makeAutomation,
  type NewAutomation,
} from "../db/automations"
import { moveMailboxIn, moveMailboxRows, readMailbox } from "../db/mailbox"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  AUTOMATION_EXPIRE_TASK,
  handleAutomation,
  handleAutomationExpire,
  type AutomationDeps,
} from "./automation"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { AutomationTrigger } from "@jrnxf/tiller/chat/protocol"

import type { AutomationLimits } from "../automations/limits"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  await runMigrations({ connectionString: postgres.url })
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const HOURLY = "0 * * * *"
const DAILY = "0 9 * * *"

function cron(rule: string): AutomationTrigger {
  return { kind: "time", rule: { type: "cron", cron: rule, timeZone: "UTC" } }
}

const at = (time: string) => new Date(`2027-01-${time}Z`)

type Row = {
  by: string
  outcome: string | null
  reason: string | null
  count: number
  due_at: Date
  due_to: Date | null
}

/**
 * An automation of a runner of its own, with a queue that runs on a test
 * clock. The act puts one command in the mailbox, as the run does.
 */
async function setUp(
  trigger: AutomationTrigger,
  made: string,
  options: {
    dailyCap?: number
    limits?: AutomationLimits
    deps?: Partial<AutomationDeps>
  } = {},
) {
  const runner = `runner-${crypto.randomUUID()}`
  await db.query(
    `INSERT INTO hub_runners (id, name, version, heard_at)
     VALUES ($1, 'Work Mac', 1, $2)`,
    [runner, at(made)],
  )
  const input: NewAutomation = {
    kind: "run",
    name: "Check the deploy",
    prompt: "Check that the last deploy is healthy.",
    trigger,
    madeBy: { kind: "page" },
    runner,
    place: { folder: "/home/user/shop" },
    provider: "claude",
    model: "sonnet",
    permissionMode: "default",
    dailyCap: options.dailyCap,
  }
  const { id } = await makeAutomation(db, input, {
    now: at(made),
    limits: options.limits,
  })
  const pushes: string[] = []
  let now = at(made)
  const deps: AutomationDeps = {
    db,
    act: async (tx, { run }) => {
      const thread = crypto.randomUUID()
      await moveMailboxIn(tx, {
        type: "store",
        command: { type: "turn.retry", id: run, thread },
        runner,
        at: now.getTime(),
      })
      return { kind: "sent", command: run, thread }
    },
    channel: {
      name: "test",
      send: async (push) => {
        pushes.push(push.body)
      },
    },
    log: () => undefined,
    now: () => now,
    ...options.deps,
  }

  /**
   * Runs each job that is due by `time`, as the queue does. With `stop`, the
   * service stops before the queue ends the job: the job is there again.
   */
  async function tick(
    time: string,
    {
      stop = false,
      ...change
    }: Partial<AutomationDeps> & { stop?: boolean } = {},
  ): Promise<void> {
    now = at(time)
    const jobs = await db.query<{
      id: string
      task: string
      payload: unknown
    }>(
      `UPDATE graphile_worker._private_jobs AS job
       SET locked_at = now(), attempts = attempts + 1
       FROM graphile_worker._private_tasks AS task
       WHERE task.id = job.task_id AND job.payload->>'id' = $1
         AND job.run_at <= $2 AND job.attempts < job.max_attempts
       RETURNING job.id, task.identifier AS task, job.payload, job.run_at`,
      [id, now],
    )
    for (const job of jobs) {
      const handle =
        job.task === AUTOMATION_EXPIRE_TASK
          ? handleAutomationExpire
          : handleAutomation
      let failed = false
      await handle({ ...deps, ...change }, job.payload).catch(
        (error: unknown) => {
          // Only a test that replaces the act expects a failure.
          if (change.act === undefined) throw error
          failed = true
        },
      )
      await db.query(
        stop || failed
          ? "UPDATE graphile_worker._private_jobs SET locked_at = NULL WHERE id = $1"
          : "DELETE FROM graphile_worker._private_jobs WHERE id = $1",
        [job.id],
      )
    }
  }

  return {
    id,
    pushes,
    tick,
    commands: () => readMailbox(db, runner),
    /** The runner takes each command that waits. */
    async take() {
      for (const { command } of await readMailbox(db, runner)) {
        await moveMailboxRows(db, {
          type: "receipt",
          receipt: { command: command.id, state: "accepted" },
        })
      }
    },
    /** Each run that is open ends. */
    async end() {
      await db.query(
        `UPDATE automation_runs SET outcome = 'ran'
         WHERE automation_id = $1 AND outcome IS NULL`,
        [id],
      )
    },
    /** The history, oldest first: who, what, how many, from and to. */
    async history() {
      const rows = await db.query<Row>(
        `SELECT by, outcome, reason, count, due_at, due_to
         FROM automation_runs WHERE automation_id = $1 ORDER BY due_at`,
        [id],
      )
      return rows.map((row) => {
        const time = (date: Date) => date.toISOString().slice(8, 16)
        return [
          row.by,
          row.outcome ?? "open",
          row.reason ?? "",
          row.count,
          time(row.due_at),
          time(row.due_to ?? row.due_at),
        ].join(" ")
      })
    },
  }
}

test("a stop of a day starts one run for each missed time", async () => {
  const hourly = await setUp(cron(HOURLY), "11T08:30:00")
  await hourly.tick("12T09:30:00")
  expect(await hourly.commands()).toHaveLength(1)
  expect(await hourly.history()).toEqual([
    "trigger missed hub_away 24 11T09:00 12T08:00",
    "trigger open  1 12T09:00 12T09:00",
  ])

  // Its last due time is over 12h ago, so nothing starts, and the owner hears.
  const daily = await setUp(cron(DAILY), "11T08:30:00")
  await daily.tick("11T23:30:00")
  expect(await daily.commands()).toEqual([])
  expect(await daily.history()).toEqual([
    "trigger missed hub_away 1 11T09:00 11T09:00",
  ])
  expect(daily.pushes).toHaveLength(1)
  await daily.tick("12T09:00:00")
  expect(await daily.commands()).toHaveLength(1)
})

test("a second run starts while the first still works", async () => {
  const automation = await setUp(cron(HOURLY), "11T08:30:00")
  await automation.tick("11T09:00:00")
  await automation.take()
  await automation.tick("11T10:00:00")
  await automation.tick("11T11:00:00")
  expect(await automation.commands()).toEqual([])
  await automation.end()
  await automation.tick("11T12:00:00")
  expect(await automation.commands()).toHaveLength(1)
  expect(await automation.history()).toEqual([
    "trigger ran  1 11T09:00 11T09:00",
    "trigger skipped still_working 2 11T10:00 11T11:00",
    "trigger open  1 11T12:00 11T12:00",
  ])
})

test("an automation fires twice after the service restarts during its fire", async () => {
  const automation = await setUp(cron(HOURLY), "11T08:30:00")
  // The service stops before the fire is stored: the fire comes again.
  await automation.tick("11T09:00:00", {
    act: () => Promise.reject(new Error("The service stops.")),
  })
  expect(await automation.history()).toEqual([])
  // The service stops after it: the fire is over.
  await automation.tick("11T09:01:00", { stop: true })
  await automation.take()
  await automation.end()
  await automation.tick("11T09:02:00")
  expect(await automation.history()).toEqual([
    "trigger ran  1 11T09:00 11T09:00",
  ])

  await runAutomationNow(db, automation.id, { now: at("11T09:10:00") })
  await automation.tick("11T09:10:00", { stop: true })
  await automation.take()
  await automation.end()
  await automation.tick("11T09:11:00")
  expect(await automation.commands()).toEqual([])

  // The clock of the queue is a moment ahead of the clock of the service.
  await handleAutomation(
    { db, log: () => undefined, now: () => at("11T09:59:58") },
    { id: automation.id },
  )
  expect(await getAutomation(db, automation.id)).toMatchObject({
    nextAt: at("11T11:00:00"),
  })
})

test("a command for a Mac that stays away waits for ever", async () => {
  const automation = await setUp(cron("0 9,10,11,20 * * *"), "11T08:30:00")
  for (const hour of ["09", "10", "11", "20"]) {
    await automation.tick(`11T${hour}:00:00`)
  }
  const waiting = await automation.commands()
  expect(waiting).toHaveLength(1)
  expect(automation.pushes).toEqual([])
  await automation.tick("11T21:00:00")
  expect(await automation.commands()).toEqual([])
  expect(automation.pushes).toEqual(["Missed. Work Mac was offline for 12h."])
  // The next due time tries again, and the Mac is away still.
  for (const hour of ["09", "10", "11", "20"]) {
    await automation.tick(`12T${hour}:00:00`)
  }
  expect(await automation.commands()).toHaveLength(1)
  await automation.tick("12T21:00:00")
  expect(await automation.history()).toEqual([
    "trigger missed runner_away 8 11T09:00 12T20:00",
  ])
  expect(automation.pushes).toHaveLength(2)
})

test("run now does not count for the daily cap", async () => {
  const automation = await setUp(cron(HOURLY), "11T08:10:00", { dailyCap: 2 })
  for (const minute of ["20", "30"]) {
    await runAutomationNow(db, automation.id, { now: at(`11T08:${minute}:00`) })
    await automation.tick(`11T08:${minute}:00`)
    await automation.take()
    await automation.end()
  }
  await automation.tick("11T09:00:00")
  expect(await automation.commands()).toEqual([])
  // The next day has a new count, and the lower limit of the owner holds.
  await automation.tick("12T00:00:00")
  await automation.take()
  await automation.end()
  await automation.tick("12T01:00:00", {
    limits: async () => ({ minGapMs: 3_600_000, runsPerDay: 1, active: 20 }),
  })
  expect(await automation.history()).toEqual([
    "owner ran  1 11T08:20 11T08:20",
    "owner ran  1 11T08:30 11T08:30",
    "trigger skipped daily_cap 1 11T09:00 11T09:00",
    "trigger missed hub_away 14 11T10:00 11T23:00",
    "trigger ran  1 12T00:00 12T00:00",
    "trigger skipped daily_cap 1 12T01:00 12T01:00",
  ])
})

test("an automation that fired once fires again", async () => {
  const automation = await setUp(
    {
      kind: "time",
      rule: { type: "once", at: "2027-01-11T09:00", timeZone: "UTC" },
    },
    "11T08:30:00",
  )
  await automation.tick("11T09:00:00")
  await automation.take()
  await automation.end()
  expect(await getAutomation(db, automation.id)).toMatchObject({
    state: "ended",
    nextAt: null,
  })
  await automation.tick("12T09:00:00")
  expect(await automation.history()).toEqual([
    "trigger ran  1 11T09:00 11T09:00",
  ])
})

test("one run that cannot start stops the automation for good", async () => {
  const automation = await setUp(cron(HOURLY), "11T08:30:00")
  // The last try of the queue fails.
  await automation.tick("11T09:00:00", {
    act: () => Promise.reject(new Error("The disk is full.")),
    lastAttempt: true,
  })
  await automation.tick("11T10:00:00")
  // The runner refuses the command.
  const [held] = await automation.commands()
  await moveMailboxRows(db, {
    type: "receipt",
    receipt: {
      command: held?.command.id ?? "",
      state: "refused",
      reason: { code: "place_gone", message: "The folder is gone." },
    },
  })
  await automation.tick("11T11:00:00")
  // The command leaves the mailbox, and the run never starts.
  await automation.take()
  await automation.tick("11T12:00:00")
  // The service stops during the last try, so the job has no try left.
  await db.query(
    `UPDATE graphile_worker._private_jobs SET attempts = max_attempts
     WHERE payload->>'id' = $1`,
    [automation.id],
  )
  await repairAutomationJobs(db)
  await automation.tick("11T23:00:00")
  expect(await automation.history()).toEqual([
    "trigger failed fire_failed 1 11T09:00 11T09:00",
    "trigger failed place_gone 1 11T10:00 11T10:00",
    "trigger failed never_started 1 11T11:00 11T11:00",
    "trigger skipped still_working 1 11T12:00 11T12:00",
    "trigger missed hub_away 10 11T13:00 11T22:00",
    "trigger open  1 11T23:00 11T23:00",
  ])
})

test("an open page shows the old history after a fire", async () => {
  const automation = await setUp(cron(HOURLY), "11T08:30:00")
  let heard = 0
  const stop = subscribeAutomationChanges(() => {
    heard += 1
  })
  try {
    await automation.tick("11T09:00:00")
    expect(heard).toBe(1)
  } finally {
    stop()
  }
})

test("a fire that fails on each try hides behind a cap that the owner raised", async () => {
  const limits = { minGapMs: 15 * 60_000, runsPerDay: 96, active: 100 }
  const automation = await setUp(cron("*/15 * * * *"), "11T00:10:00", {
    dailyCap: 96,
    limits,
    deps: { limits: () => Promise.resolve(limits) },
  })
  await db.query(
    `INSERT INTO automation_runs
       (automation_id, slot_key, due_at, started_at, outcome, command)
     SELECT $1, 'before-' || n, '2027-01-11T00:01Z', '2027-01-11T00:01Z',
       'ran', gen_random_uuid()
     FROM generate_series(1, 24) AS n`,
    [automation.id],
  )
  await automation.tick("11T00:15:00", {
    act: () => Promise.reject(new Error("The disk is full.")),
    lastAttempt: true,
  })
  expect((await automation.history()).at(-1)).toBe(
    "trigger failed fire_failed 1 11T00:15 11T00:15",
  )
})
