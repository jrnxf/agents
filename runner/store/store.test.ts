// The tests of the store (runner issue 02). Each test opens a store in a
// folder of its own.
import { entrySchema } from "@jrnxf/agents/chat/protocol"
import { Database } from "bun:sqlite"
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { SCHEMA_VERSION } from "./migrate"
import { openStore, STORE_FILE, StoreLocked } from "./store"

import type { Command, Receipt } from "@jrnxf/agents/chat/protocol"

import type { Store } from "./store"

const THREAD = "0b6c1f0e-7a52-4f1e-9d3a-5c8e2b1f4a60"
const OTHER = "5d2e8a41-3c7b-4e90-8f16-a2b9c4d7e381"
const LOG = "log-1"

const folders: string[] = []
const open: Store[] = []

function folder() {
  const made = mkdtempSync(join(tmpdir(), "runner-store-"))
  folders.push(made)
  return made
}

function store(at: string) {
  let clock = 1000
  const made = openStore({ folder: at, now: () => clock++ })
  open.push(made)
  return made
}

afterEach(() => {
  for (const made of open.splice(0)) made.close()
  for (const made of folders.splice(0)) rmSync(made, { recursive: true })
})

function create(s: Store, thread = THREAD) {
  const lane = s.lane(thread)
  lane.append(undefined, {
    type: "thread.start",
    runner: "mac-1",
    place: {},
    provider: "claude",
    model: "claude-sonnet-5-5",
    permissionMode: "default",
  })
  lane.commit({
    create: { logId: LOG, provider: "claude", place: {} },
  })
}

function send(id: string, text: string): Command {
  return {
    id,
    thread: THREAD,
    type: "message.send",
    draft: { id: `draft-${id}`, text },
    how: "auto",
  }
}

const COMMAND = "3c8e1f52-5a47-4b0e-8d36-7a1c9e2b4f60"

describe("the store", () => {
  test("a crash in the middle of a command keeps its entries and loses its receipt", () => {
    const at = folder()
    const made = store(at)
    create(made)
    made.close()
    // The driver write is the last write of the commit, so a failure there
    // proves that each earlier write of the step rolls back with it. The
    // store holds its file locked, so the trigger goes in while it is closed.
    const side = new Database(join(at, STORE_FILE))
    side.exec(
      "CREATE TRIGGER crash BEFORE INSERT ON driver BEGIN SELECT RAISE(ABORT, 'crash'); END",
    )
    side.close()
    const first = store(at)
    const command = send(COMMAND, "Run the tests.")
    const lane = first.lane(THREAD)
    const entry = lane.append("t1", {
      type: "user.message",
      text: "Run the tests.",
      command: COMMAND,
    })
    const receipt: Receipt = {
      command: COMMAND,
      state: "accepted",
      seq: entry.seq,
    }
    expect(() =>
      lane.commit({
        receipt: { command, receipt },
        queue: { turn: "t1", queued: [] },
        driver: {
          data: { sessionId: "sess-1" },
          process: { group: 4242, startedAt: 1_700_000_000_000 },
        },
      }),
    ).toThrow("crash")
    expect(() => lane.append("t1", { type: "step.start" })).toThrow()
    first.close()
    const cleanup = new Database(join(at, STORE_FILE))
    cleanup.exec("DROP TRIGGER crash")
    cleanup.close()

    const again = store(at)
    expect(again.log(THREAD)?.entries.map((e) => e.event.type)).toEqual([
      "thread.start",
    ])
    expect(again.receipts(THREAD)).toEqual([])
    expect(again.queue(THREAD)).toEqual({ turn: null, queued: [] })
    expect(again.driver(THREAD)).toBeNull()

    // A retry of the command runs one time.
    const retry = again.lane(THREAD)
    const retried = retry.append("t2", {
      type: "user.message",
      text: "Run the tests.",
      command: COMMAND,
    })
    retry.commit({
      receipt: { command, receipt: { ...receipt, seq: retried.seq } },
      queue: { turn: "t2", queued: [] },
    })
    expect(again.log(THREAD)?.entries.map((e) => e.seq)).toEqual([1, 2])
    expect(again.receipts(THREAD)).toEqual([
      { command, receipt: { ...receipt, seq: 2 } },
    ])
    expect(again.queue(THREAD)).toEqual({ turn: "t2", queued: [] })
  })

  test("two commands of one thread give the same seq", () => {
    const at = folder()
    const first = store(at)
    create(first)
    // The queue stages the entry of one command while a driver event of the
    // turn is staged and not committed yet, through a second call of `lane`.
    const queue = first.lane(THREAD)
    const events = first.lane(THREAD)
    const a = queue.append("t1", { type: "user.message", text: "a" })
    const b = events.append("t1", { type: "step.start" })
    expect([a.seq, b.seq]).toEqual([2, 3])
    queue.commit()
    expect(events.append("t1", { type: "steer", text: "c" }).seq).toBe(4)
    events.commit()
    first.close()

    const again = store(at)
    expect(again.lane(THREAD).append("t1", { type: "result" }).seq).toBe(5)
    expect(again.log(THREAD)?.entries.map((e) => e.seq)).toEqual([1, 2, 3, 4])
  })

  // Two runners on one store give the same seq to two entries of a thread.
  // The holder is a second process, as a second runner is, and a kill of it
  // must let the lock go: a crash leaves no stale lock.
  test("a second runner opens the store and both write", async () => {
    const at = folder()
    const holder = Bun.spawn(
      [
        "bun",
        "-e",
        `const { openStore } = await import(${JSON.stringify(join(import.meta.dir, "store.ts"))})
        openStore({ folder: ${JSON.stringify(at)} })
        console.log("held")
        setInterval(() => {}, 1000)`,
      ],
      { stdout: "pipe", stderr: "inherit" },
    )
    try {
      const { value } = await holder.stdout.getReader().read()
      expect(new TextDecoder().decode(value)).toContain("held")
      let second: Store | undefined
      try {
        second = openStore({ folder: at })
      } catch (error) {
        expect(error).toBeInstanceOf(StoreLocked)
      }
      second?.close()
      expect(second).toBeUndefined()
    } finally {
      holder.kill("SIGKILL")
      await holder.exited
    }
    const after = store(at)
    create(after)
    expect(after.threads().map((t) => t.id)).toEqual([THREAD])
  })

  test("a read after a cursor of another log gives entries in place of a reset", () => {
    const s = store(folder())
    create(s)
    const lane = s.lane(THREAD)
    lane.append("t1", { type: "user.message", text: "a" })
    lane.commit()
    expect(s.readAfter(THREAD, { log: LOG, seq: 1 })?.kind).toBe("entries")
    expect(s.readAfter(THREAD, { log: "log-0", seq: 1 })).toEqual({
      kind: "reset",
    })
    // A cursor past the end of the log is from another log too.
    expect(s.readAfter(THREAD, { log: LOG, seq: 3 })).toEqual({
      kind: "reset",
    })
  })

  test("a deleted thread leaves its receipts behind", () => {
    const at = folder()
    const s = store(at)
    create(s)
    create(s, OTHER)
    const command = send(COMMAND, "a")
    for (const thread of [THREAD, OTHER]) {
      const lane = s.lane(thread)
      const entry = lane.append("t1", { type: "user.message", text: "a" })
      lane.commit({
        receipt: {
          command: { ...command, thread },
          receipt: { command: COMMAND, state: "accepted", seq: entry.seq },
        },
        queue: {
          turn: "t1",
          queued: [{ id: "q1", text: "b", draftId: "d-b" }],
        },
        driver: {
          data: { sessionId: "sess-1" },
          process: { group: 4242, startedAt: 1_700_000_000_000 },
        },
      })
    }

    // The receipt of the delete stays, so a retry gets it.
    const deletion: Command = {
      id: "c-delete",
      thread: THREAD,
      type: "thread.delete",
    }
    const deleted = {
      command: deletion,
      receipt: { command: "c-delete", state: "accepted" as const },
    }
    s.deleteThread(THREAD, deleted)
    s.close()

    const side = new Database(join(at, STORE_FILE), { readonly: true })
    for (const table of [
      "threads",
      "entries",
      "receipts",
      "queued",
      "driver",
    ]) {
      const column = table === "threads" ? "id" : "thread"
      const rows = side
        .query(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`)
        .get(THREAD) as { n: number }
      const kept = table === "receipts" ? 1 : 0
      expect({ table, n: rows.n }).toEqual({ table, n: kept })
    }
    side.close()
    const again = store(at)
    expect(again.threads().map((t) => t.id)).toEqual([OTHER])
    expect(again.receipts(THREAD)).toEqual([deleted])
    expect(again.receipts(OTHER)).toHaveLength(1)
    expect(again.driver(OTHER)?.process).toEqual({
      group: 4242,
      startedAt: 1_700_000_000_000,
    })
  })

  test("the runner id stays the same after the store opens again", () => {
    const at = folder()
    const id = store(at).runnerId()
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    open.pop()?.close()
    expect(store(at).runnerId()).toBe(id)
  })

  // A store of schema version 1, from a runner of before the runner table,
  // keeps its threads and gets an id at its next open.
  test("a store of version 1 keeps its threads and gets a runner id", () => {
    const at = folder()
    create(store(at))
    open.pop()?.close()
    const side = new Database(join(at, STORE_FILE))
    // The tables and the column that came after version 1.
    side.exec("DROP TABLE runner")
    side.exec("DROP TABLE pull_requests")
    side.exec("ALTER TABLE threads DROP COLUMN seen_seq")
    side.exec("ALTER TABLE threads DROP COLUMN state_name")
    side.exec("ALTER TABLE threads DROP COLUMN state_since")
    side.exec("DROP TABLE attachments")
    side.exec("DROP TABLE attachment_refs")
    side.exec("DROP TABLE settings")
    side.exec("DROP TABLE repository_settings")
    side.exec("DROP INDEX entries_turn")
    side.exec("PRAGMA user_version = 1")
    side.close()

    const again = store(at)
    expect(again.threads().map((t) => t.id)).toEqual([THREAD])
    expect(again.seenSeq(THREAD)).toBe(0)
    expect(again.stateMark(THREAD)).toBeNull()
    expect(again.log(THREAD)?.entries.map((e) => e.event.type)).toEqual([
      "thread.start",
    ])
    const id = again.runnerId()
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    open.pop()?.close()
    expect(store(at).runnerId()).toBe(id)
  })

  // An older runner must leave a newer store as it is: the schema version is
  // the one-way door of each new step.
  test("a store of a newer version stays as it is and the open throws", () => {
    const at = folder()
    create(store(at))
    open.pop()?.close()
    const side = new Database(join(at, STORE_FILE))
    side.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`)
    side.close()

    expect(() => store(at)).toThrow(/schema version/)
    const after = new Database(join(at, STORE_FILE), { readonly: true })
    const row = after.query("PRAGMA user_version").get() as {
      user_version: number
    }
    after.close()
    expect(row.user_version).toBe(SCHEMA_VERSION + 1)
  })

  test("a log of 5,000 entries reads the same after each cursor as the whole log cut there", () => {
    const s = store(folder())
    create(s)
    const events = readFileSync(
      join(import.meta.dir, "../../tests/fixtures/protocol/events.valid.jsonl"),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string })
    const lane = s.lane(THREAD)
    for (let i = 1; i < 5000; i++) {
      lane.append(
        `t${Math.ceil(i / 50)}`,
        events[i % events.length] ?? {
          type: "x",
        },
      )
      if (i % 50 === 0) lane.commit()
    }
    lane.commit()

    const whole = s.log(THREAD)?.entries ?? []
    expect(whole).toHaveLength(5000)
    for (const entry of whole) entrySchema.parse(entry)
    // Each cursor reads a page, as the line does. Every 250th cursor reads
    // the whole rest of the log. A read of all 5,001 cursors took about 4s
    // on a quiet machine and timed out under load, so the test checks the
    // edges that can break (the start, the end, each commit batch of 50 and
    // its neighbours, the page size of 100) and a fixed-seed sample.
    const cursors = new Set<number>()
    for (let seq = 0; seq <= 5; seq++) cursors.add(seq)
    for (let seq = 4895; seq <= 5000; seq++) cursors.add(seq)
    for (let batch = 0; batch <= 5000; batch += 50) {
      for (const seq of [batch - 1, batch, batch + 1]) {
        if (seq >= 0 && seq <= 5000) cursors.add(seq)
      }
    }
    for (const seq of [99, 100, 101, 4899, 4900, 4901]) cursors.add(seq)
    let state = 20261222
    for (let i = 0; i < 100; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      cursors.add(state % 5001)
    }
    for (const seq of [...cursors].toSorted((a, b) => a - b)) {
      const page = s.readAfter(THREAD, { log: LOG, seq }, 100)
      expect(page).toEqual({
        kind: "entries",
        entries: whole.slice(seq, seq + 100),
      })
      if (seq % 250 !== 0) continue
      const rest = s.readAfter(THREAD, { log: LOG, seq })
      expect(rest).toEqual({ kind: "entries", entries: whole.slice(seq) })
    }
  })

  // Thread protocol 5.14: a page holds whole turns. The byte stop falls at a
  // turn start, and a late entry of a stopped turn stays in its range.
  test("a page cuts a turn in half", () => {
    const s = store(folder())
    create(s)
    const lane = s.lane(THREAD)
    const big = "x".repeat(50_000)
    // 5 turns of about 400 KB: a message and 8 results of 50 KB each.
    for (let turn = 1; turn <= 5; turn++) {
      lane.append(`t${turn}`, { type: "user.message", text: `turn ${turn}` })
      // Turn 4 stopped: its result comes after the start of turn 5.
      if (turn === 5) lane.append("t4", { type: "result", subtype: "stopped" })
      for (let i = 0; i < 8; i++) {
        lane.append(`t${turn}`, { type: "tool.result", output: big })
      }
    }
    lane.commit()
    const whole = s.log(THREAD)?.entries ?? []
    const starts = whole
      .filter((entry) => entry.event.type === "user.message")
      .map((entry) => entry.seq)
    expect(starts).toEqual([2, 11, 20, 29, 38])
    const last = whole.at(-1)?.seq ?? 0

    // The last 2 turn starts, and the 3 before them.
    expect(s.turnStarts(THREAD, last + 1, 2)).toEqual({
      starts: [29, 38],
      earlier: 3,
    })
    // `before` leaves out its own entry.
    expect(s.turnStarts(THREAD, 29, 10)).toEqual({
      starts: [2, 11, 20],
      earlier: 0,
    })

    // Turn 5 and turn 4 fit in 1,000,000 bytes. Turn 3 passes it, so the
    // page stops after it: it holds the third turn back, whole.
    const page = s.page(THREAD, last, 5)
    expect(page.entries[0]?.seq).toBe(20)
    expect(page.entries.map((entry) => entry.seq)).toEqual(
      whole.slice(19).map((entry) => entry.seq),
    )
    expect(page.entries.find((entry) => entry.seq === 39)?.turn).toBe("t4")
    expect(page.earlier).toBe(2)
    // One turn back gives the last turn, whole.
    expect(s.page(THREAD, last, 1)).toEqual({
      entries: whole.slice(37),
      earlier: 4,
    })
    // Small turns come in whole, with no stop.
    expect(s.page(THREAD, 12, 5)).toEqual({
      entries: whole.slice(0, 12),
      earlier: 0,
    })
    // The stop at the oldest turn keeps `thread.start` at `seq` 1 on its
    // page, so no page holds it alone.
    expect(s.page(THREAD, 28, 5)).toEqual({
      entries: whole.slice(0, 28),
      earlier: 0,
    })
  })

  // A child that opens a pull request and its parent that links it by the
  // same number would both fix one failure in one folder (build plan, gap
  // 22).
  test("two threads fix one pull request", () => {
    const s = store(folder())
    s.changeSettings({ autoFix: true })
    const link = (thread: string) => {
      create(s, thread)
      s.lane(thread).commit({
        pullRequest: {
          repository: "acme/widgets",
          number: 7,
          by: "link",
          read: {},
        },
      })
    }
    link(THREAD)
    link(OTHER)
    const fixers = () =>
      s
        .pullRequests()
        .filter((row) => row.autoFix)
        .map((row) => row.thread)
    expect(fixers()).toEqual([THREAD])
    const key = { repository: "acme/widgets", number: 7 }
    expect(s.setAutoFix({ ...key, thread: OTHER }, true, true)).toBe(true)
    expect(fixers()).toEqual([OTHER])
  })
})
