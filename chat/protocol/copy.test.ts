import { expect, test } from "bun:test"

import { COPY_REFUSAL, followEntries, followIndex } from "./copy"

import type { LineEntries } from "./line"
import type { Entry, Log, ThreadSummary } from "./thread"

const thread = "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b"
const line = { runner: "mac", owner: "mac" }

const summary = (seq: number): ThreadSummary => ({
  id: thread,
  runner: "mac",
  state: "idle",
  needsYou: false,
  place: {},
  provider: "claude",
  model: "model",
  firstAt: seq === 0 ? null : 1000,
  lastAt: seq === 0 ? null : 1000 + seq,
  seq,
  archived: false,
})

const entry = (seq: number, text = "hi"): Entry => ({
  seq,
  at: 1_000 + seq,
  event: { type: "user.message", text },
})

const log = (id: string, ...seqs: number[]): Log => ({
  id,
  entries: seqs.map((seq) => entry(seq)),
})

const batch = (id: string, entries: Entry[]): LineEntries => ({
  type: "entries",
  thread,
  log: id,
  entries,
})

// Bug: a batch is lost, the next one arrives, and the hub shows a thread
// with entries missing in the middle that it never asks for again.
test("a copy that missed a batch holds a log with a hole", () => {
  const copy = log("log-1", 1, 2, 3)
  const move = followEntries(copy, batch("log-1", [entry(6), entry(7)]), line)

  expect(move).toMatchObject({
    kind: "followed",
    copy,
    added: [],
    reply: [{ type: "want", thread, seq: 3 }],
  })

  // A batch with a gap inside it is refused, and the copy stays.
  const gap = followEntries(copy, batch("log-1", [entry(4), entry(6)]), line)
  expect(gap).toMatchObject({
    kind: "refused",
    copy,
    reason: { code: COPY_REFUSAL.notInOrder },
  })
})

// Bug: a runner builds a log again under a new id, and the hub keeps the old
// entries, so a phone shows the old transcript, or the old one with new
// entries after it.
test("a runner that built its log again leaves an old copy on the hub", () => {
  const old = log("log-1", 1, 2, 3, 4, 5)

  // The index names the new log: the hub drops the old copy and asks from 1.
  const index = followIndex(
    old,
    { thread, log: "log-2", seq: 5, summary: summary(5) },
    line,
  )
  expect(index).toMatchObject({
    kind: "followed",
    copy: { id: "log-2", entries: [] },
    dropped: true,
    reply: [{ type: "want", thread, seq: 0 }],
  })

  // The index names the same log, but shorter than the copy: the copy leads.
  const ahead = followIndex(
    old,
    { thread, log: "log-1", seq: 2, summary: summary(2) },
    line,
  )
  expect(ahead).toMatchObject({
    kind: "followed",
    copy: { id: "log-1", entries: [] },
    dropped: true,
    reply: [{ type: "want", thread, seq: 0 }],
  })

  // A batch of the new log replaces the old copy too.
  const fresh = followEntries(old, batch("log-2", [entry(1), entry(2)]), line)
  expect(fresh).toMatchObject({
    kind: "followed",
    copy: log("log-2", 1, 2),
    dropped: true,
  })

  // An entry that differs from the copy at the same place, in the same log.
  const differs = followEntries(
    old,
    batch("log-1", [entry(5, "changed"), entry(6)]),
    line,
  )
  expect(differs).toMatchObject({
    kind: "followed",
    copy: { id: "log-1", entries: [] },
    dropped: true,
    reply: [{ type: "want", thread, seq: 0 }],
  })
})

// Bug: a runner, by a fault or on purpose, writes into the thread of another
// machine, and the hub shows its entries as the work of that machine.
test("a runner writes entries into a thread of another runner", () => {
  const copy = log("log-1", 1, 2)
  const other = { runner: "vps", owner: "mac" }

  const entries = followEntries(copy, batch("log-1", [entry(3)]), other)
  expect(entries).toMatchObject({
    kind: "refused",
    copy,
    reason: { code: COPY_REFUSAL.notOwner },
  })

  const index = followIndex(
    copy,
    { thread, log: "log-9", seq: 1, summary: summary(1) },
    other,
  )
  expect(index).toMatchObject({
    kind: "refused",
    copy,
    reason: { code: COPY_REFUSAL.notOwner },
  })

  // A thread that the hub knows no owner for takes no entries either.
  const unknown = followEntries(null, batch("log-1", [entry(1)]), {
    runner: "vps",
    owner: null,
  })
  expect(unknown.kind).toBe("refused")
})
