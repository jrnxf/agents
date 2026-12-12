import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"

import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import {
  cancelReminder,
  moveReminder,
  reminderJobKey,
  setReminder,
  type NewReminder,
} from "./reminders"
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
  // The queue makes its schema at its first start. The store needs it.
  await runMigrations({ connectionString: postgres.url })
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const HOUR = 3_600_000

function wake(fireAt: Date): NewReminder {
  return {
    kind: "wake",
    fireAt,
    text: "Check PR #12",
    agentId: "pr-agent",
    input: { pr: 12 },
    note: "PR #12 on example/shop. Check that it is merged.",
    repository: null,
    createdByRunId: null,
    chainDepth: 0,
    dedupeKey: null,
  }
}

/** The jobs of a reminder in the queue, with their time. */
async function jobsOf(id: string): Promise<{ run_at: Date; task: string }[]> {
  return db.query(
    `SELECT run_at, task_identifier AS task FROM graphile_worker.jobs
     WHERE key = $1`,
    [reminderJobKey(id)],
  )
}

test("a reminder is lost when the service stops between the row and its job", async () => {
  const fireAt = new Date(Date.now() + 2 * HOUR)
  const { reminder } = await setReminder(db, wake(fireAt))
  expect(await jobsOf(reminder.id)).toEqual([
    { run_at: fireAt, task: "reminder" },
  ])

  // The job write fails after the row is in: the row must not stay alone.
  await db.query("ALTER FUNCTION graphile_worker.add_job RENAME TO add_job_off")
  try {
    const before = await db.query("SELECT id FROM reminders")
    await expect(setReminder(db, wake(fireAt))).rejects.toThrow()
    expect(await db.query("SELECT id FROM reminders")).toEqual(before)
  } finally {
    await db.query(
      "ALTER FUNCTION graphile_worker.add_job_off RENAME TO add_job",
    )
  }
})

test("a cancelled reminder still fires", async () => {
  const { reminder } = await setReminder(db, wake(new Date(Date.now() + HOUR)))
  const cancelled = await cancelReminder(db, reminder.id)
  expect(cancelled).toMatchObject({
    status: "cancelled",
    note: null,
    input: null,
  })
  expect(await jobsOf(reminder.id)).toEqual([])
  // A second cancel finds no pending reminder.
  expect(await cancelReminder(db, reminder.id)).toBe("not_pending")
})

test("a moved reminder fires at its old time", async () => {
  const { reminder } = await setReminder(db, wake(new Date(Date.now() + HOUR)))
  const later = new Date(Date.now() + 48 * HOUR)
  const moved = await moveReminder(db, reminder.id, later)
  expect(moved).toMatchObject({ fireAt: later, note: reminder.note })
  expect(await jobsOf(reminder.id)).toEqual([
    { run_at: later, task: "reminder" },
  ])
})
