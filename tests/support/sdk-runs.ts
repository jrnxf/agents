// The recordings under `tests/fixtures/sdk`, grouped by run and mapped to
// platform events as the fake runner maps them. The schema test and the
// measures script share it.
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import {
  createEventMapper,
  type MapperState,
} from "@/platform/runtime/map-events"

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import type {
  ModelSpendEvent,
  PlatformEvent,
} from "@jrnxf/agents/chat/protocol"

const fixtureDir = join(import.meta.dir, "..", "fixtures", "sdk")

function rank(name: string): number {
  return name.endsWith(".start")
    ? 0
    : Number(/resume-(\d+)$/.exec(name)?.[1] ?? 1)
}

/** The recordings by run: `ask-two` plays `.start`, `.resume`, `.resume-2`. */
export function runs(): Map<string, string[]> {
  const byRun = new Map<string, string[]>()
  for (const file of readdirSync(fixtureDir).toSorted()) {
    if (!file.endsWith(".jsonl")) continue
    const name = file.slice(0, -".jsonl".length)
    const run = name.replace(/\.(start|resume(-\d+)?)$/, "")
    byRun.set(run, [...(byRun.get(run) ?? []), name])
  }
  for (const parts of byRun.values()) {
    parts.sort((a, b) => rank(a) - rank(b))
  }
  return byRun
}

/**
 * Maps the streams of one run as the fake runner does: each SDK message
 * through the mapper, each spend line of the proxy as a line of the service,
 * and the state of the mapper on to the next stream.
 */
export function mapRun(parts: string[], trusted: boolean): PlatformEvent[] {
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
