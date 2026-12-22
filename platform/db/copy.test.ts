// The copy store of the hub on a real Postgres (hub copy spec 5.5 and 5.6).
// The contract test proves that the store follows a log through a drop. These
// tests prove what the pure rules leave to the store: one transaction for
// each frame, the reset of a log, and the order of the states.

import {
  type Entry,
  type LineState,
  type Log,
  PROTOCOL_VERSION,
  type SessionInfo,
  type ThreadSummary,
} from "@jrnxf/agents/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { copyEntries, copyIndex, copyState, readCopy } from "./copy"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { hookedDb } from "@/tests/support/faulty-db"

const mac = "mac"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  await db.query(
    "INSERT INTO hub_runners (id, name, version) VALUES ($1, 'Mac', $2)",
    [mac, PROTOCOL_VERSION],
  )
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

function logOf(id: string, count: number, from = 1): Log {
  const entries: Entry[] = []
  for (let seq = from; seq < from + count; seq++) {
    entries.push({
      seq,
      at: 1_000 + seq,
      turn: "turn-1",
      event: { type: "user.message", text: `${id} ${seq}` },
    })
  }
  return { id, entries }
}

function summaryOf(thread: string, seq: number): ThreadSummary {
  return {
    id: thread,
    runner: mac,
    state: "idle",
    needsYou: false,
    place: {},
    provider: "claude",
    model: "model",
    firstAt: null,
    lastAt: null,
    seq,
    archived: false,
  }
}

// Opens a copy of `log` on the hub: the `index`, then one batch.
async function copied(thread: string, log: Log): Promise<void> {
  const seq = log.entries.length
  await copyIndex(db, mac, {
    thread,
    log: log.id,
    seq,
    summary: summaryOf(thread, seq),
  })
  await copyEntries(db, mac, {
    type: "entries",
    thread,
    log: log.id,
    entries: log.entries,
  })
}

test("a batch that fails half way leaves a copy that leads the log", async () => {
  const thread = crypto.randomUUID()
  await copied(thread, logOf("log-1", 3))

  // The entries are in. The write of the new `seq` fails.
  const failing = hookedDb(db, (text) => {
    if (text.startsWith('update "thread_copies"')) {
      throw new Error("the connection dropped")
    }
  })
  const batch = logOf("log-1", 3, 4).entries
  const frame = {
    type: "entries" as const,
    thread,
    log: "log-1",
    entries: batch,
  }
  await expect(copyEntries(failing, mac, frame)).rejects.toThrow("dropped")

  expect(await readCopy(db, thread)).toEqual(logOf("log-1", 3))
  const [row] = await db.query<{ seq: number }>(
    "SELECT seq FROM thread_copies WHERE thread_id = $1",
    [thread],
  )
  expect(row?.seq).toBe(3)

  // The runner sends the batch again, and the copy takes it.
  const retry = await copyEntries(db, mac, frame)
  expect(retry).toMatchObject({ kind: "followed", added: 3 })
  expect(await readCopy(db, thread)).toEqual(logOf("log-1", 6))
})

test("a reset of a log keeps the entries of the old log", async () => {
  const thread = crypto.randomUUID()
  await copied(thread, logOf("log-1", 3))

  // The runner built its log again, with a new id and fewer entries.
  const index = await copyIndex(db, mac, {
    thread,
    log: "log-2",
    seq: 2,
    summary: summaryOf(thread, 2),
  })
  expect(index).toEqual({
    kind: "followed",
    reply: [{ type: "want", thread, seq: 0 }],
    added: 0,
    dropped: true,
  })
  expect(await readCopy(db, thread)).toEqual({ id: "log-2", entries: [] })

  await copyEntries(db, mac, {
    type: "entries",
    thread,
    log: "log-2",
    entries: logOf("log-2", 2).entries,
  })
  expect(await readCopy(db, thread)).toEqual(logOf("log-2", 2))
})

test("an old state frame replaces a newer state", async () => {
  const thread = crypto.randomUUID()
  await copied(thread, logOf("log-1", 5))
  const info = (state: SessionInfo["state"]): SessionInfo => ({
    state,
    can: { send: false, cancel: false, approvals: false, attachments: false },
    options: [],
    queued: [],
  })
  const frame = (seq: number, state: SessionInfo["state"]): LineState => ({
    type: "state",
    thread,
    seq,
    state: info(state),
  })

  expect(await copyState(db, mac, frame(5, "idle"))).toEqual({
    kind: "stored",
  })
  // A frame of the line before, which came late.
  expect(await copyState(db, mac, frame(3, "running"))).toEqual({
    kind: "old",
  })
  const [row] = await db.query<{ state: SessionInfo; state_seq: number }>(
    "SELECT state, state_seq FROM thread_copies WHERE thread_id = $1",
    [thread],
  )
  expect(row).toEqual({ state: info("idle"), state_seq: 5 })
})
