// The run-time schemas of the chat protocol (thread protocol spec 5.10 and
// 9). Each recording maps to events that pass them, and a reader keeps an
// event of a type that it does not know (spec rule 7).

import {
  checkEvent,
  deltaEventSchema,
  isStored,
} from "@jrnxf/agents/chat/protocol"
import { describe, expect, test } from "bun:test"

import { mapRun, runs } from "./support/sdk-runs"

describe("a recorded run has an event that the schema refuses", () => {
  for (const [run, parts] of runs()) {
    for (const trusted of [true, false]) {
      test(`${run}, ${trusted ? "on the host" : "in the sandbox"}`, () => {
        const events = mapRun(parts, trusted)
        expect(events.length).toBeGreaterThan(0)
        const refused = events.flatMap((event): unknown[] => {
          if (isStored(event)) {
            const check = checkEvent(event)
            return check.status === "known" ? [] : [{ event, check }]
          }
          const parsed = deltaEventSchema.safeParse(event)
          return parsed.success ? [] : [{ event, check: parsed.error }]
        })
        expect(refused).toEqual([])
      })
    }
  }
})

test("a new event type from a newer runner breaks an older reader", () => {
  const event = {
    type: "thread.fork",
    seq: 12,
    thread: "0b9f5c1e-8c0e-4f43-9a51-3f1f1d6c2a10",
    at: { seq: 11 },
  }
  expect<unknown>(checkEvent(event)).toEqual({ status: "unknown", event })

  // A type that is also a member of every object is still unknown.
  for (const type of [
    "constructor",
    "toString",
    "__proto__",
    "hasOwnProperty",
  ]) {
    const named = { type, seq: 14 }
    expect<unknown>(checkEvent(named)).toEqual({
      status: "unknown",
      event: named,
    })
  }

  // A known event with a field from a newer runner keeps that field.
  const steer = { type: "steer.read", id: "s1", seq: 13, by: "phone" }
  expect<unknown>(checkEvent(steer)).toEqual({ status: "known", event: steer })

  // A new way to link a pull request keeps the event and its extra fields.
  const link = {
    type: "pr.link" as const,
    repository: "example/app",
    number: 421,
    url: "https://github.com/example/app/pull/421",
    title: "Fix the start list",
    by: "import",
    seq: 14,
  }
  expect(checkEvent(link)).toEqual({
    status: "known",
    event: { ...link, by: "unknown" },
  })
})

// Bug: an old log with an anchor kind from a newer app fails to load, or
// loses the note (notes spec rule 3, "done when" item 3).
test("a note with an unknown anchor kind fails to parse", () => {
  const note = {
    id: "n1",
    text: "Make this bigger.",
    on: { kind: "shape", frame: 3, label: "Logo" },
  }
  const event = { type: "user.message", text: "Look.", notes: [note], seq: 2 }
  expect<unknown>(checkEvent(event)).toEqual({ status: "known", event })

  // A known kind with a wrong shape never reads as an unknown kind.
  const broken = { ...note, on: { kind: "text", seq: 4 } }
  const wrong = { ...event, notes: [broken] }
  expect(checkEvent(wrong).status).not.toBe("known")
})
