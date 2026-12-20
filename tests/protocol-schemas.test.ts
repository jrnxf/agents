// The run-time schemas of the chat protocol (thread protocol spec 5.10 and
// 9). Each recording maps to events that pass them, and a reader keeps an
// event of a type that it does not know (spec rule 7).

import {
  checkEvent,
  deltaEventSchema,
  isStored,
  type ModelSpendEvent,
  type PlatformEvent,
} from "@jrnxf/agents/chat/protocol"
import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import {
  createEventMapper,
  type MapperState,
} from "@/platform/runtime/map-events"

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"

const fixtureDir = join(import.meta.dir, "fixtures", "sdk")

// The recordings by run: `ask-two` plays `.start`, `.resume`, `.resume-2`.
function runs(): Map<string, string[]> {
  const byRun = new Map<string, string[]>()
  for (const file of readdirSync(fixtureDir).toSorted()) {
    if (!file.endsWith(".jsonl")) continue
    const name = file.slice(0, -".jsonl".length)
    const run = name.replace(/\.(start|resume(-\d+)?)$/, "")
    byRun.set(run, [...(byRun.get(run) ?? []), name])
  }
  for (const parts of byRun.values()) {
    const rank = (name: string) =>
      name.endsWith(".start") ? 0 : Number(/resume-(\d+)$/.exec(name)?.[1] ?? 1)
    parts.sort((a, b) => rank(a) - rank(b))
  }
  return byRun
}

// Maps the streams of one run as the fake runner does: each SDK message
// through the mapper, each spend line of the proxy as a line of the service,
// and the state of the mapper on to the next stream.
function mapRun(parts: string[], trusted: boolean): PlatformEvent[] {
  const events: PlatformEvent[] = []
  let state: MapperState | undefined
  for (const part of parts) {
    const mapper = createEventMapper({ state, now: () => 1_000, trusted })
    const lines = readFileSync(join(fixtureDir, `${part}.jsonl`), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as SDKMessage | ModelSpendEvent)
    for (const line of lines) {
      if (line.type === "model.spend") events.push(mapper.record(line))
      else events.push(...mapper.map(line))
    }
    state = mapper.state()
  }
  return events
}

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
})
