// The two measures that question 7.4 of the thread protocol spec waits for.
// The script sets no budget and no limit. It prints numbers.
//
//   1. The cost of the check on a replay of 5,000 entries: each entry through
//      `entrySchema` and `checkEvent`, and the replay again as `entries`
//      frames of the line, as the hub checks them.
//   2. The size of the largest event in the recordings under
//      `tests/fixtures/sdk`, as UTF-8 JSON bytes.
//
//   bun scripts/protocol-measures.ts
import {
  type Entry,
  checkEvent,
  entrySchema,
  frameBytes,
  isStored,
  MAX_BATCH_ENTRIES,
  runnerFrameSchema,
} from "@jrnxf/agents/chat/protocol"

import { mapRun, runs } from "../tests/support/sdk-runs"

const REPLAY_ENTRIES = 5_000
const ROUNDS = 9
const WARM_UP = 3

type Sized = { run: string; type: string; bytes: number }

// Each event of each recording, on the host and in the sandbox.
const events: { run: string; event: unknown }[] = []
for (const [run, parts] of runs()) {
  for (const trusted of [true, false]) {
    for (const event of mapRun(parts, trusted)) events.push({ run, event })
  }
}

// --- 1. The cost of the check ------------------------------------------------

// A log has only stored events. A delta has no entry (spec 5.2).
const stored = events.filter(({ event }) => isStored(event as never))
const entries: Entry[] = Array.from({ length: REPLAY_ENTRIES }, (_, index) => ({
  seq: index + 1,
  at: 1_000 + index,
  event: (stored[index % stored.length] as (typeof stored)[number]).event as {
    type: string
  },
}))
// The size of the same entries as JSON, and the frames of a line that carry them.
const bytes = frameBytes(entries)
const frames: string[] = []
for (let at = 0; at < entries.length; at += MAX_BATCH_ENTRIES) {
  frames.push(
    JSON.stringify({
      type: "entries",
      thread: "0b9f5c1e-8c0e-4f43-9a51-3f1f1d6c2a10",
      log: "log-1",
      entries: entries.slice(at, at + MAX_BATCH_ENTRIES),
    }),
  )
}

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] as number
}

function time(work: () => void): number {
  const times: number[] = []
  for (let round = 0; round < WARM_UP + ROUNDS; round++) {
    const start = performance.now()
    work()
    if (round >= WARM_UP) times.push(performance.now() - start)
  }
  return median(times)
}

function checkEntries(): void {
  for (const entry of entries) {
    if (!entrySchema.safeParse(entry).success) throw new Error("entry refused")
    if (checkEvent(entry.event).status === "invalid") {
      throw new Error("event refused")
    }
  }
}

function checkFrames(): void {
  for (const frame of frames) {
    if (!runnerFrameSchema.safeParse(JSON.parse(frame)).success) {
      throw new Error("frame refused")
    }
  }
}

const entryCheck = time(checkEntries)
const frameCheck = time(checkFrames)
const frameParse = time(() => {
  for (const frame of frames) JSON.parse(frame)
})

const perEntry = (ms: number) => ((ms * 1000) / REPLAY_ENTRIES).toFixed(1)
const ms = (value: number) => value.toFixed(1)

console.log(`Check of a replay of ${REPLAY_ENTRIES} entries`)
console.log(
  `  from ${stored.length} stored events of the recordings, repeated; ` +
    `${(bytes / 1_000_000).toFixed(2)} MB as JSON; ` +
    `median of ${ROUNDS} rounds after ${WARM_UP} warm-up rounds`,
)
console.log(
  `  entrySchema + checkEvent, each entry: ${ms(entryCheck)} ms in all, ` +
    `${perEntry(entryCheck)} us per entry`,
)
console.log(
  `  runnerFrameSchema, ${frames.length} frames of ${MAX_BATCH_ENTRIES} entries, ` +
    `with JSON.parse: ${ms(frameCheck)} ms in all, ${perEntry(frameCheck)} us per entry`,
)
console.log(
  `  for scale, JSON.parse alone: ${ms(frameParse)} ms (${perEntry(frameParse)} us per entry)`,
)

// --- 2. The largest event ----------------------------------------------------

const sized: Sized[] = events.map(({ run, event }) => ({
  run,
  type: (event as { type: string }).type,
  bytes: frameBytes(event),
}))
const sorted = sized.toSorted((a, b) => b.bytes - a.bytes)

console.log("")
console.log(
  `Size of the largest event of ${events.length} events in the recordings (UTF-8 JSON bytes)`,
)
const largest = sorted[0]
if (largest) {
  console.log(
    `  largest: ${largest.bytes} bytes, a ${largest.type} event of the run ${largest.run}`,
  )
}
console.log("  the largest five:")
for (const item of sorted.slice(0, 5)) {
  console.log(`    ${item.bytes} bytes  ${item.type}  (${item.run})`)
}
const byType = new Map<string, number>()
for (const item of sized) {
  byType.set(item.type, Math.max(byType.get(item.type) ?? 0, item.bytes))
}
console.log("  the largest of each type:")
for (const [type, bytes] of [...byType].toSorted((a, b) => b[1] - a[1])) {
  console.log(`    ${bytes} bytes  ${type}`)
}
