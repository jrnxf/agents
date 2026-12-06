import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { runReset } from "./reset"
import { createRun, moveRun, type NewRun } from "./runs"
import { listStore, setOwnerValue } from "./store"
import { claimTicket, insertTicketList } from "./tickets"
import {
  claimSlot,
  claimedSlotKeys,
  setSlotRun,
  writeHeartbeat,
} from "./triggers"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

let postgres: TestPostgres

beforeAll(async () => {
  postgres = await startPostgres()
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await postgres.stop()
})

/** A fresh, migrated database for one test. */
async function freshDb(): Promise<{ db: Db; databaseUrl: string }> {
  const databaseUrl = await postgres.createDatabase()
  await migrate(databaseUrl)
  return { db: createDb(databaseUrl), databaseUrl }
}

function newRun(extra: Partial<NewRun> = {}): NewRun {
  return {
    agentId: "daily-digest",
    trigger: { kind: "manual", detail: null },
    input: null,
    title: "Morning digest",
    pool: "api",
    ...extra,
  }
}

async function finishedRun(db: Db, extra: Partial<NewRun> = {}) {
  const run = await createRun(db, newRun(extra))
  await moveRun(db, run.id, "running")
  return moveRun(db, run.id, "succeeded")
}

async function runCount(db: Db): Promise<number> {
  const [row] = await db.query<{ count: string }>("SELECT count(*) FROM runs")
  return Number(row?.count ?? 0)
}

describe("the reset command", () => {
  test("without --yes it reports the counts and deletes nothing", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      await finishedRun(db)
      const result = await runReset([], { db, databaseUrl })
      expect(result.code).toBe(0)
      expect(result.output).toContain("runs: 1")
      expect(result.output).toContain("--yes")
      expect(await runCount(db)).toBe(1)
    } finally {
      await db.close()
    }
  })

  test("--yes deletes the run history, restarts the numbers and keeps the store", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      await finishedRun(db)
      await finishedRun(db)
      await setOwnerValue(db, "daily-digest", "feeds", [
        "https://example.com/feed.xml",
      ])

      expect((await runReset(["--yes"], { db, databaseUrl })).code).toBe(0)

      expect(await runCount(db)).toBe(0)
      const next = await createRun(db, newRun())
      expect(next.number).toBe(1)
      expect((await listStore(db, "daily-digest")).map((e) => e.key)).toEqual([
        "feeds",
      ])
    } finally {
      await db.close()
    }
  })

  test("a slot whose run is deleted stays claimed and cannot be claimed again", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      const slot = "2026-11-29T07:00"
      await claimSlot(db, "daily-digest", slot)
      const run = await finishedRun(db, {
        trigger: { kind: "schedule", detail: { slot } },
      })
      await setSlotRun(db, "daily-digest", slot, run.id)
      // Make the claim old, so only the reset decides whether it is free.
      await db.query(
        "UPDATE schedule_slots SET claimed_at = now() - interval '1 hour'",
      )

      expect((await runReset(["--yes"], { db, databaseUrl })).code).toBe(0)

      expect(await claimedSlotKeys(db, "daily-digest", [slot])).toEqual(
        new Set([slot]),
      )
      expect(await claimSlot(db, "daily-digest", slot)).toBeNull()
    } finally {
      await db.close()
    }
  })

  // Bug: "the reset fails once a ticket ran", as a claim holds its run.
  test("--yes deletes a ticket claim with its run and leaves no approved list", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      const list = await insertTicketList(db, {
        repository: "example/app",
        specIssue: 1,
        items: [
          {
            issueNumber: 2,
            nodeId: "I_2",
            title: "A",
            body: "",
            blockedBy: [],
          },
        ],
      })
      await db.query(
        `UPDATE ticket_lists SET state = 'approved', answered_at = now()
         WHERE id = $1`,
        [list.id],
      )
      const claim = await claimTicket(db, {
        listId: list.id,
        issueNumber: 2,
        run: { agentId: "coder", title: "A", pool: "api" },
      })
      if (!claim.claimed) throw new Error(`refused: ${claim.reason}`)
      await moveRun(db, claim.run.id, "running")
      await moveRun(db, claim.run.id, "succeeded")

      expect((await runReset(["--yes"], { db, databaseUrl })).code).toBe(0)

      expect(await runCount(db)).toBe(0)
      const [left] = await db.query<{ lists: number; claims: number }>(
        `SELECT (SELECT count(*)::int FROM ticket_lists) AS lists,
                (SELECT count(*)::int FROM ticket_claims) AS claims`,
      )
      expect(left).toEqual({ lists: 0, claims: 0 })
    } finally {
      await db.close()
    }
  })

  test("a live run stops the reset", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      await createRun(db, newRun())
      const result = await runReset(["--yes"], { db, databaseUrl })
      expect(result.code).toBe(1)
      expect(result.output).toContain("queued, running or waiting")
      expect(await runCount(db)).toBe(1)
    } finally {
      await db.close()
    }
  })

  test("--all deletes the store too, and refuses while the service runs", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      await setOwnerValue(db, "daily-digest", "feeds", [])
      await writeHeartbeat(db, new Date())
      const refused = await runReset(["--all", "--yes"], { db, databaseUrl })
      expect(refused.code).toBe(1)
      expect(await listStore(db, "daily-digest")).toHaveLength(1)

      await db.query(
        "UPDATE service_heartbeat SET beat_at = now() - interval '1 hour'",
      )
      const result = await runReset(["--all", "--yes"], { db, databaseUrl })
      expect(result.code).toBe(0)
      expect(await listStore(db, "daily-digest")).toEqual([])
      expect((await createRun(db, newRun())).number).toBe(1)
    } finally {
      await db.close()
    }
  })

  test("an unknown flag shows the usage", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      const result = await runReset(["--force"], { db, databaseUrl })
      expect(result.code).toBe(1)
      expect(result.output).toContain("Usage")
    } finally {
      await db.close()
    }
  })
})
