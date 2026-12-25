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
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import {
  copyEntries,
  copyGone,
  copyIndex,
  copyState,
  GONE_KEEP_MS,
  readCopy,
  readPurgedChange,
  takeRunnerSeen,
} from "./copy"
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

// Thread protocol issue 10: the age of a state is the runner's, so the hub
// shows the same age as the Mac, also when a frame comes late.
test("the copy keeps the since of a state frame, not the time it came", async () => {
  const thread = crypto.randomUUID()
  await copied(thread, logOf("log-1", 2))
  const frame = (since?: number): LineState => ({
    type: "state",
    thread,
    seq: 2,
    state: {
      state: "waiting",
      can: { send: false, cancel: false, approvals: false, attachments: false },
      options: [],
      queued: [],
    },
    ...(since === undefined ? {} : { since }),
  })
  const since = async () => {
    const [row] = await db.query<{ state_since: string | null }>(
      "SELECT state_since FROM thread_copies WHERE thread_id = $1",
      [thread],
    )
    return row?.state_since == null ? null : Number(row.state_since)
  }

  expect(await copyState(db, mac, frame())).toEqual({ kind: "stored" })
  expect(await since()).toBeNull()
  // The same state again, with the time of the runner: the copy takes it.
  expect(await copyState(db, mac, frame(1_700_000_000_000))).toEqual({
    kind: "stored",
  })
  expect(await since()).toBe(1_700_000_000_000)
})

// Bug: on a race for a new thread, the line of another runner writes the
// seen mark of a thread that it does not own.
test("a runner writes the seen mark of a copy of another runner", async () => {
  const thread = crypto.randomUUID()
  await copied(thread, logOf("log-1", 3))
  expect(await takeRunnerSeen(db, "mac-other", thread, 2)).toMatchObject({
    kind: "refused",
  })
  expect(await takeRunnerSeen(db, mac, thread, 2)).toEqual({
    kind: "held",
    seq: 2,
  })
})

test("a list reader misses a copy change that commits after a later one", async () => {
  const first = crypto.randomUUID()
  const second = crypto.randomUUID()
  await copied(first, logOf("log-1", 1))
  await copied(second, logOf("log-1", 1))
  const read = async (after: number) =>
    db.query<{ thread_id: string; change: string }>(
      "SELECT thread_id, change FROM thread_copies WHERE change > $1 ORDER BY change",
      [after],
    )
  const [start] = await db.query<{ change: string }>(
    "SELECT max(change) AS change FROM thread_copies",
  )
  let cursor = Number(start?.change)
  const seen = new Set<string>()
  const readOn = async () => {
    for (const row of await read(cursor)) {
      seen.add(row.thread_id)
      cursor = Math.max(cursor, Number(row.change))
    }
  }

  // The write of the first thread takes its change and waits at COMMIT.
  let atCommit = () => {}
  const paused = new Promise<void>((resolve) => {
    atCommit = resolve
  })
  let commit = () => {}
  const held = new Promise<void>((resolve) => {
    commit = resolve
  })
  const slow = hookedDb(db, async (text) => {
    if (text !== "COMMIT") return
    atCommit()
    await held
  })
  const lower = copyState(slow, mac, stateOf(first, 1))
  await paused

  // The write of the second thread takes a later change. It commits, or it
  // waits for the first one.
  const higher = copyState(db, mac, stateOf(second, 1))
  const waiting = async () => {
    for (;;) {
      const [row] = await db.query<{ count: number }>(
        // Only a backend of this database: the test files share one server.
        `SELECT count(*)::int AS count FROM pg_locks l
         JOIN pg_stat_activity a ON a.pid = l.pid
         WHERE NOT l.granted AND a.datname = current_database()`,
      )
      if ((row?.count ?? 0) > 0) return
      await Bun.sleep(10)
    }
  }
  await Promise.race([higher, waiting()])
  await readOn()

  commit()
  await Promise.all([lower, higher])
  await readOn()
  expect(seen).toEqual(new Set([first, second]))
})

function stateOf(thread: string, seq: number): LineState {
  return {
    type: "state",
    thread,
    seq,
    state: {
      state: "idle",
      can: { send: false, cancel: false, approvals: false, attachments: false },
      options: [],
      queued: [],
    },
  }
}

test("a cursor older than a removed gone row gets no reset", async () => {
  const gone = crypto.randomUUID()
  const later = crypto.randomUUID()
  await copied(gone, logOf("log-1", 1))
  await copied(later, logOf("log-1", 1))
  const at = new Date("2026-01-01T00:00:00Z")
  await copyGone(db, mac, gone, at)
  const [row] = await db.query<{ change: string }>(
    "SELECT change FROM thread_copies WHERE thread_id = $1",
    [gone],
  )
  const tombstone = Number(row?.change)

  // The next gone write after 30 days removes the row of the first thread.
  await copyGone(db, mac, later, new Date(at.getTime() + GONE_KEEP_MS + 1))
  const left = await db.query(
    "SELECT 1 FROM thread_copies WHERE thread_id = $1",
    [gone],
  )
  expect(left).toEqual([])
  // A reader whose cursor is lower than the change of the removed row gets
  // `reset`.
  expect(await readPurgedChange(db.orm)).toBe(tombstone)
})
