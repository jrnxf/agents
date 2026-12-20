// Measures the store (runner issue 02, item 6): 5,000 appends, each one
// committed in a transaction of its own, then a read of the 100 entries
// after a cursor. The events come from tests/fixtures/protocol, so the
// entries have the sizes of real ones.
//
// Run: bun runner/store/measure.ts [runs]
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { arch, cpus, platform, tmpdir } from "node:os"
import { join } from "node:path"

import { openStore } from "./store"

const ENTRIES = 5000
const PAGE = 100
const READS = 200

const fixtures = join(import.meta.dir, "../../tests/fixtures/protocol")

/** Each valid event and each event of a valid entry of the fixtures. */
function fixtureEvents(): { type: string }[] {
  const events: { type: string }[] = []
  for (const name of readdirSync(fixtures).toSorted()) {
    if (!name.endsWith(".valid.jsonl")) continue
    const kind = name.split(".")[0]
    if (kind !== "events" && kind !== "entries") continue
    for (const line of readFileSync(join(fixtures, name), "utf8").split("\n")) {
      if (line.trim() === "") continue
      const parsed = JSON.parse(line) as { event?: { type: string } }
      events.push(
        kind === "entries" && parsed.event
          ? parsed.event
          : (parsed as { type: string }),
      )
    }
  }
  return events
}

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN
}

function once(events: { type: string }[]) {
  const folder = mkdtempSync(join(tmpdir(), "runner-store-measure-"))
  const store = openStore({ folder })
  try {
    const thread = crypto.randomUUID()
    const lane = store.lane(thread)
    lane.append(undefined, { type: "thread.start" })
    lane.commit({ create: { logId: "measure", provider: "fake", place: {} } })
    const started = performance.now()
    for (let i = 1; i < ENTRIES; i++) {
      lane.append("t1", events[i % events.length] ?? { type: "x" })
      lane.commit()
    }
    const appendMs = performance.now() - started
    const reads: number[] = []
    for (let i = 0; i < READS; i++) {
      const at = performance.now()
      store.readAfter(thread, { log: "measure", seq: ENTRIES - PAGE }, PAGE)
      reads.push(performance.now() - at)
    }
    return { appendMs, readMs: median(reads) }
  } finally {
    store.close()
    rmSync(folder, { recursive: true })
  }
}

const runs = Number(process.argv[2] ?? 3)
const events = fixtureEvents()
const sizes = events.map(
  (event) =>
    JSON.stringify({ seq: 1000, at: 1_766_000_000_000, turn: "t1", event })
      .length,
)
console.log(
  `Bun ${Bun.version}, ${platform()} ${arch()}, ${cpus()[0]?.model ?? "unknown CPU"}`,
)
console.log(
  `${events.length} fixture events, entry sizes ${Math.min(...sizes)} to ${Math.max(...sizes)} bytes, median ${median(sizes)}`,
)
for (let i = 1; i <= runs; i++) {
  const { appendMs, readMs } = once(events)
  console.log(
    `run ${i}: ${ENTRIES} appends, one commit each: ${appendMs.toFixed(0)} ms (${(appendMs / ENTRIES).toFixed(3)} ms each). Read of ${PAGE} after a cursor: ${readMs.toFixed(3)} ms (median of ${READS})`,
  )
}
