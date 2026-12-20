// The fixtures of the protocol (thread protocol spec 5.10 and 9): each line
// of each file under `tests/fixtures/protocol` passes or fails as the name
// of its file says. The same files serve a client in another language.

import {
  checkEvent,
  commandSchema,
  entrySchema,
  formatCursor,
  hubFrameSchema,
  receiptSchema,
  runnerFrameSchema,
  type Entry,
} from "@jrnxf/agents/chat/protocol"
import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import type { z } from "zod"

const dir = join(import.meta.dir, "fixtures", "protocol")

const schemas: Record<string, z.ZodType> = {
  entries: entrySchema,
  commands: commandSchema,
  receipts: receiptSchema,
  "frames-runner": runnerFrameSchema,
  "frames-hub": hubFrameSchema,
}

function lines(file: string): unknown[] {
  return readFileSync(join(dir, file), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as unknown)
}

const files = readdirSync(dir)
  .filter((file) => file.endsWith(".jsonl"))
  .toSorted()

// Bug: the schema accepts a message that it must refuse, or refuses one that
// it must take, so a client that tests against these files proves nothing.
describe("a message that the schema must refuse passes", () => {
  for (const file of files) {
    const kind = file.split(".")[0] ?? ""
    const outcome = file.slice(0, -".jsonl".length).split(".").at(-1)
    test(file, () => {
      const messages = lines(file)
      expect(messages.length).toBeGreaterThan(0)
      const results: string[] = messages.map((message) => {
        if (kind === "events") {
          const status = checkEvent(message).status
          return status === "known" ? "valid" : status
        }
        const schema = schemas[kind]
        if (schema === undefined) throw new Error(`No schema for ${file}`)
        return schema.safeParse(message).success ? "valid" : "invalid"
      })
      expect(results).toEqual(results.map(() => outcome ?? ""))
    })
  }

  test("each kind has a valid file and an invalid file", () => {
    for (const kind of ["events", ...Object.keys(schemas)]) {
      expect(files).toContain(`${kind}.valid.jsonl`)
      expect(files).toContain(`${kind}.invalid.jsonl`)
    }
    expect(files).toContain("events.unknown.jsonl")
  })
})

// A reader of version 1 as spec section 9, item 5 gives it: it keeps each
// entry, applies the known ones, skips the unknown ones, and moves its
// cursor to each entry that it read.
function read(entries: Entry[]) {
  const kept: Entry[] = []
  const applied: number[] = []
  const skipped: number[] = []
  let cursor = formatCursor({ log: "log-1", seq: 0 })
  for (const entry of entries) {
    kept.push(entry)
    if (checkEvent(entry.event).status === "unknown") skipped.push(entry.seq)
    else applied.push(entry.seq)
    cursor = formatCursor({ log: "log-1", seq: entry.seq })
  }
  return { kept, applied, skipped, cursor }
}

// Bug: a reader stops, or throws, at an event type from a newer runner, so
// the thread of an older app freezes at that entry.
test("a reader stops at an event type that it does not know", () => {
  const entries = lines("entries.unknown-event.valid.jsonl").map((line) =>
    entrySchema.parse(line),
  )
  const result = read(entries)
  expect(result.kept).toEqual(entries)
  expect(result.skipped).toEqual([3])
  expect(result.applied).toEqual([1, 2, 4, 5])
  expect(result.cursor).toBe("log-1:5")
})
