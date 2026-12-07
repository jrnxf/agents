import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../../platform/testing/postgres"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { createRun, type RunRecord } from "./runs"
import {
  countThreads,
  listThreads,
  markThreadSeen,
  type ThreadCursor,
} from "./threads"

let postgres: TestPostgres
let db: Db
let agentCounter = 0

function freshAgent(): string {
  agentCounter += 1
  return `thread-agent-${agentCounter}`
}

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const base = Date.parse("2026-12-01T08:00:00Z")

/** A run of a thread, created `minute` minutes after the base time. */
async function runAt(
  agentId: string,
  minute: number,
  state: RunRecord["state"],
  thread?: RunRecord,
): Promise<RunRecord> {
  const created = await createRun(db, {
    agentId,
    trigger: { kind: thread ? "followup" : "manual" },
    input: null,
    title: thread ? "A follow-up" : `Thread at ${minute}`,
    pool: "api",
    ...(thread ? { chain: thread.chain, continues: thread.id } : {}),
  })
  const at = new Date(base + minute * 60_000).toISOString()
  const ended = new Date(base + (minute + 1) * 60_000).toISOString()
  const done = ["succeeded", "failed", "cancelled"].includes(state)
  await db.query(
    `UPDATE runs SET state = $2, created_at = $3, started_at = $3, ended_at = $4,
       failure_message = $5
     WHERE id = $1`,
    [
      created.id,
      state,
      at,
      done ? ended : null,
      state === "failed" ? "The run failed." : null,
    ],
  )
  return created
}

describe("listThreads", () => {
  test("pages by thread, so a thread with many runs shows once with its newest state", async () => {
    const agentId = freshAgent()
    // The first thread gets a follow-up after the other two start, so its
    // newest activity is the newest of all.
    const long = await runAt(agentId, 0, "failed")
    await runAt(agentId, 1, "succeeded", long)
    const middle = await runAt(agentId, 2, "succeeded")
    const short = await runAt(agentId, 3, "failed")
    await runAt(agentId, 10, "succeeded", long)

    const seen: { chain: string; runs: number }[] = []
    let before: ThreadCursor | undefined
    do {
      const page = await listThreads(db, {
        agentId,
        limit: 1,
        ...(before ? { before } : {}),
      })
      seen.push(...page.threads.map(({ chain, runs }) => ({ chain, runs })))
      before = page.nextCursor ?? undefined
    } while (before !== undefined)

    expect(seen).toEqual([
      { chain: long.id, runs: 3 },
      { chain: short.id, runs: 1 },
      { chain: middle.id, runs: 1 },
    ])
    const counts = await countThreads(db, { agentId })
    expect(counts.threads).toBe(3)
    expect(counts.runs).toBe(5)
    // The first run of the long thread failed, but its newest run passed.
    expect(counts.states.succeeded).toBe(2)
    expect(counts.states.failed).toBe(1)
  })
})

describe("needs you", () => {
  test("a failed thread needs the owner until the owner opens it, and a new failure needs the owner again", async () => {
    const agentId = freshAgent()
    const thread = await runAt(agentId, 0, "failed")
    const needsYou = async () =>
      (await listThreads(db, { agentId, filter: "needs-you" })).threads.map(
        (row) => row.chain,
      )

    expect(await needsYou()).toEqual([thread.id])
    expect((await countThreads(db, { agentId })).needsYou).toBe(1)

    // The owner opens the thread after the failure.
    expect(
      await markThreadSeen(db, thread.chain, new Date(base + 5 * 60_000)),
    ).toBe(true)
    expect(await needsYou()).toEqual([])
    expect((await countThreads(db, { agentId })).needsYou).toBe(0)

    // A follow-up fails after that open.
    await runAt(agentId, 10, "failed", thread)
    expect(await needsYou()).toEqual([thread.id])
  })
})
