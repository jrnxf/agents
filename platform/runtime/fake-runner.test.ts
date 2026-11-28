// The fake runner plays the recordings of tests/fixtures/sdk through the
// mapper of the SDK runner, so the service, the e2e tests and the UI can run
// with no model and no claude process.

import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"

import {
  defineAgent,
  defineTool,
  manual,
  type AgentDefinition,
} from "@/platform/define"

import { isStored, type PlatformEvent, type ResultEvent } from "./events"
import { createFakeRunner, type FakeRunnerDeps } from "./fake-runner"
import { createEventMapper, type MapperState } from "./map-events"
import {
  RunNotLiveError,
  type RunHandle,
  type RunOutcome,
  type ToolCall,
} from "./runner"

const fixtureDir = join(import.meta.dir, "..", "..", "tests", "fixtures", "sdk")
const fixtureSession = "00000000-0000-4000-8000-000000000001"
const now = () => 1_000
const context = { now: new Date("2026-11-28T07:00:00Z"), input: null }

function load(name: string): SDKMessage[] {
  return readFileSync(join(fixtureDir, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as SDKMessage)
}

function mapped(name: string, state?: MapperState): PlatformEvent[] {
  const mapper = createEventMapper({ state, now })
  return load(name).flatMap((message) => mapper.map(message))
}

// The tools of the recordings (scripts/record-sdk.ts). The fake runs no
// handler, so each one only returns.
const demoTool = (name: string, effect: "read" | "write") =>
  defineTool({
    name,
    description: `The ${name} tool.`,
    effect,
    input: z.object({ name: z.string() }),
    handler: async () => "done",
  })

const base: AgentDefinition = {
  id: "demo-agent",
  description: "An agent for the tests",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [
    demoTool("demo.add_event", "write"),
    demoTool("demo.read_note", "read"),
    demoTool("demo.save_note", "write"),
    demoTool("demo.send_mail", "write"),
  ],
  limits: { maxTurns: 6 },
  title: () => "Demo",
  prompt: () => "Read the note groceries.",
}
const demoAgent = defineAgent(base)
const plainAgent = defineAgent({ ...base, id: "plain-agent", tools: [] })

function runner(deps: Partial<FakeRunnerDeps> = {}) {
  return createFakeRunner({ recordings: "text", now, ...deps })
}

async function drain(
  handle: RunHandle,
  onEvent: (event: PlatformEvent) => void = () => {}
): Promise<{ events: PlatformEvent[]; outcome: RunOutcome }> {
  const events: PlatformEvent[] = []
  for await (const event of handle.events) {
    events.push(event)
    onEvent(event)
  }
  return { events, outcome: await handle.outcome }
}

function lastResult(events: PlatformEvent[]): ResultEvent {
  const last = events.filter((event) => event.type === "result").at(-1)
  if (last?.type !== "result") throw new Error("no result event")
  return last
}

// The events without the steer events, with the seq numbers that they have
// when no steer is in the stream.
const steerTypes = new Set(["steer", "steer.read", "steer.remove"])

function withoutSteers(events: PlatformEvent[]): PlatformEvent[] {
  let removed = 0
  return events.flatMap((event): PlatformEvent[] => {
    if (steerTypes.has(event.type)) {
      removed++
      return []
    }
    return isStored(event) ? [{ ...event, seq: event.seq - removed }] : [event]
  })
}

describe("FakeRunner", () => {
  test("a recording plays through the mapper of the SDK runner and finishes", async () => {
    const { events, outcome } = await drain(
      runner({ recordings: "text" }).start({
        agent: plainAgent,
        run: { id: "run-0001" },
        context,
      })
    )
    const expected = mapped("text")
    expect(events).toEqual(expected)
    expect(events.some((event) => event.type === "text.delta")).toBe(true)
    expect(outcome.status).toBe("finished")
    expect(outcome.sessionId).toBe(fixtureSession)
    if (outcome.status === "finished") {
      expect(outcome.result).toEqual(lastResult(expected))
    }
    const last = expected.at(-1)
    expect(last && isStored(last) ? outcome.mapperState.nextSeq : 0).toBe(
      last && isStored(last) ? last.seq + 1 : -1
    )
  })

  test("the decider sees each call of an agent tool in the recording", async () => {
    const calls: ToolCall[] = []
    const { outcome } = await drain(
      runner({ recordings: "tool-call" }).start({
        agent: demoAgent,
        run: { id: "run-0002" },
        context,
        decide: (call) => {
          calls.push(call)
          return { decision: "allow" }
        },
      })
    )
    expect(outcome.status).toBe("finished")
    expect(calls).toEqual([
      {
        toolName: "demo.read_note",
        toolUseId: "toolu_fixture_01",
        input: { name: "groceries" },
      },
    ])
  })

  test("a defer ends the stream, and each resume plays the next recording from the saved state", async () => {
    const fake = runner({
      recordings: {
        start: "ask-two.start",
        resumes: ["ask-two.resume", "ask-two.resume-2"],
      },
    })
    const run = { id: "run-0003" }
    const first = await drain(fake.start({ agent: demoAgent, run, context }))
    expect(first.events).toEqual(mapped("ask-two.start"))
    expect(first.outcome.status).toBe("deferred")
    if (first.outcome.status !== "deferred") return
    // The policy of the agent asks for both write tools, so both wait for
    // the owner, also the call that the SDK dropped.
    expect(first.outcome.deferred.map((call) => call.toolUseId)).toEqual([
      "toolu_fixture_01",
      "toolu_fixture_02",
    ])
    expect(first.outcome.result.status).toBe("deferred")

    // The state goes through JSON, as the service stores it with the run.
    const savedFirst = JSON.parse(
      JSON.stringify(first.outcome.mapperState)
    ) as MapperState
    const second = await drain(
      fake.resume({
        agent: demoAgent,
        run,
        context,
        sessionId: first.outcome.sessionId ?? "",
        mapperState: savedFirst,
        decide: () => ({ decision: "defer" }),
      })
    )
    expect(second.events).toEqual(mapped("ask-two.resume", savedFirst))
    expect(second.outcome.status).toBe("deferred")

    const third = await drain(
      fake.resume({
        agent: demoAgent,
        run,
        context,
        sessionId: second.outcome.sessionId ?? "",
        mapperState: second.outcome.mapperState,
      })
    )
    expect(third.events).toEqual(
      mapped("ask-two.resume-2", second.outcome.mapperState)
    )
    expect(third.outcome.status).toBe("finished")
    expect(third.outcome.sessionId).toBe(fixtureSession)
  })

  test("a resume asks the decider about the replayed deferred call first", async () => {
    const fake = runner({
      recordings: { start: "ask-two.start", resumes: ["ask-two.resume"] },
    })
    const run = { id: "run-0005" }
    const first = await drain(fake.start({ agent: demoAgent, run, context }))
    const calls: ToolCall[] = []
    const second = await drain(
      fake.resume({
        agent: demoAgent,
        run,
        context,
        sessionId: first.outcome.sessionId ?? "",
        mapperState: first.outcome.mapperState,
        decide: (call) => {
          calls.push(call)
          return { decision: "defer" }
        },
      })
    )
    // The SDK runs the PreToolUse hook again for the call that it replays,
    // with the same tool use id. Then the model makes its next call.
    expect(calls.map((call) => [call.toolName, call.toolUseId])).toEqual([
      ["demo.send_mail", "toolu_fixture_02"],
      ["demo.save_note", "toolu_fixture_03"],
    ])
    expect(calls[0]?.input).toEqual({
      to: "crew@example.com",
      subject: "trip",
      reason: "User asked me to email the crew about the trip.",
    })
    if (second.outcome.status !== "deferred") throw new Error("No defer.")
    expect(second.outcome.deferred.map((call) => call.toolUseId)).toEqual([
      "toolu_fixture_02",
      "toolu_fixture_03",
    ])
  })

  test("a function chooses the recordings for each agent", async () => {
    const fake = runner({
      recordings: (agent) =>
        agent.id === demoAgent.id ? { start: "tool-call" } : { start: "text" },
    })
    const demo = await drain(
      fake.start({ agent: demoAgent, run: { id: "run-0004" }, context })
    )
    const plain = await drain(
      fake.start({ agent: plainAgent, run: { id: "run-0005" }, context })
    )
    expect(demo.events).toEqual(mapped("tool-call"))
    expect(plain.events).toEqual(mapped("text"))
  })

  test("a resume with no recording left fails at start", async () => {
    const { events, outcome } = await drain(
      runner({ recordings: { start: "defer-allow.start" } }).resume({
        agent: demoAgent,
        run: { id: "run-0006" },
        context,
        sessionId: fixtureSession,
        mapperState: createEventMapper({ now }).state(),
      })
    )
    expect(events).toEqual([])
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") return
    expect(outcome.failure.kind).toBe("start")
    expect(outcome.failure.message).toContain("run-0006")
  })

  test("a recording that does not exist fails at start", async () => {
    const { events, outcome } = await drain(
      runner({ recordings: "no-such-recording" }).start({
        agent: plainAgent,
        run: { id: "run-0007" },
        context,
      })
    )
    expect(events).toEqual([])
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") return
    expect(outcome.failure.kind).toBe("start")
    expect(outcome.failure.message).toContain("no-such-recording")
  })

  test("the run fails at start when the tools of the recording differ from the agent", async () => {
    const { events, outcome } = await drain(
      runner({ recordings: "tool-call" }).start({
        agent: plainAgent,
        run: { id: "run-0008" },
        context,
      })
    )
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") return
    expect(outcome.failure).toMatchObject({
      kind: "init_tools",
      missing: [],
      extra: [
        "mcp__demo__add_event",
        "mcp__demo__read_note",
        "mcp__demo__save_note",
        "mcp__demo__send_mail",
      ],
    })
    expect(outcome.result).toBeNull()
    expect(events.map((event) => event.type)).toEqual(["run.start"])
  })

  test("a steer during a tool call is queued at once, read before the next model call, and the run goes on", async () => {
    const handle = runner({ recordings: "tool-call" }).start({
      agent: demoAgent,
      run: { id: "run-0009" },
      context,
    })
    let steered: { id: string } | null = null
    const { events, outcome } = await drain(handle, (event) => {
      if (event.type === "tool.input") {
        steered = handle.steer("Also add the weather.")
      }
    })
    expect(outcome.status).toBe("finished")
    const id = (steered as { id: string } | null)?.id ?? ""
    expect(events.filter((event) => steerTypes.has(event.type))).toEqual([
      {
        type: "steer",
        id,
        text: "Also add the weather.",
        seq: expect.any(Number),
      },
      { type: "steer.read", id, seq: expect.any(Number) },
    ])
    const types = events.map((event) => event.type)
    expect(types.indexOf("steer")).toBeGreaterThan(types.indexOf("tool.input"))
    const read = types.indexOf("steer.read")
    expect(types.indexOf("tool.result")).toBeLessThan(read)
    expect(types.lastIndexOf("step.start")).toBeGreaterThan(read)
    // The steer events take two seq numbers, and the rest of the stream is
    // the recording as it was.
    expect(withoutSteers(events)).toEqual(mapped("tool-call"))
    const seqs = events.filter(isStored).map((event) => event.seq)
    expect(seqs).toEqual(seqs.map((_, i) => i + 1))
    expect(outcome.mapperState.nextSeq).toBe(seqs.length + 1)
    expect(outcome.undeliveredSteers).toEqual([])
    expect(() => handle.steer("too late")).toThrow(RunNotLiveError)
  })

  test("a steer with no model call after it is queued and reported as not delivered, as in the SDK runner", async () => {
    const handle = runner({ recordings: "text" }).start({
      agent: plainAgent,
      run: { id: "run-0010" },
      context,
    })
    let steered: { id: string } | null = null
    const { events, outcome } = await drain(handle, (event) => {
      if (event.type === "text.delta" && steered === null) {
        steered = handle.steer("Make it short.")
      }
    })
    const id = (steered as { id: string } | null)?.id ?? ""
    expect(outcome.status).toBe("finished")
    expect(events.filter((event) => steerTypes.has(event.type))).toEqual([
      { type: "steer", id, text: "Make it short.", seq: expect.any(Number) },
    ])
    expect(outcome.undeliveredSteers).toEqual([{ id, text: "Make it short." }])
    expect(withoutSteers(events)).toEqual(mapped("text"))
    expect(await handle.removeSteer(id)).toBe("dropped")
  })

  test("a queued steer can be removed before the read, and the model never gets it", async () => {
    const handle = runner({ recordings: "tool-call" }).start({
      agent: demoAgent,
      run: { id: "run-0017" },
      context,
    })
    let id = ""
    const removal: { current: Promise<unknown> | null } = { current: null }
    const again: { current: Promise<unknown> | null } = { current: null }
    const { events, outcome } = await drain(handle, (event) => {
      if (event.type === "tool.input" && id === "") {
        id = handle.steer("Never mind.").id
        removal.current = handle.removeSteer(id)
        again.current = removal.current.then(() => handle.removeSteer(id))
      }
    })
    expect(await removal.current).toBe("removed")
    expect(await again.current).toBe("removed")
    expect(events.filter((event) => steerTypes.has(event.type))).toEqual([
      { type: "steer", id, text: "Never mind.", seq: expect.any(Number) },
      { type: "steer.remove", id, seq: expect.any(Number) },
    ])
    expect(withoutSteers(events)).toEqual(mapped("tool-call"))
    expect(outcome.undeliveredSteers).toEqual([])
    expect(await handle.removeSteer("no-such-steer")).toBe("not_found")
  })

  test("a steer that the model read cannot be removed", async () => {
    const handle = runner({ recordings: "tool-call" }).start({
      agent: demoAgent,
      run: { id: "run-0018" },
      context,
    })
    let id = ""
    const removal: { current: Promise<unknown> | null } = { current: null }
    const { events } = await drain(handle, (event) => {
      if (event.type === "tool.input" && id === "") {
        id = handle.steer("Also the sea.").id
      }
      if (event.type === "steer.read") removal.current = handle.removeSteer(id)
    })
    expect(await removal.current).toBe("read")
    expect(events.some((event) => event.type === "steer.remove")).toBe(false)
  })

  test("an interrupt does not drop a queued steer: the outcome names it", async () => {
    const handle = runner({ recordings: "tool-call" }).start({
      agent: demoAgent,
      run: { id: "run-0015" },
      context,
    })
    let steered: { id: string } | null = null
    let interrupt: Promise<void> | null = null
    const { outcome } = await drain(handle, (event) => {
      if (event.type === "tool.input" && steered === null) {
        steered = handle.steer("Stop and say hi.")
        interrupt = handle.interrupt()
      }
    })
    await interrupt
    expect(outcome.status).toBe("interrupted")
    expect(outcome.undeliveredSteers).toEqual([
      {
        id: (steered as { id: string } | null)?.id ?? "",
        text: "Stop and say hi.",
      },
    ])
  })

  test("two interrupts at once give the same promise", async () => {
    const handle = runner({ recordings: "text", delayMs: 60_000 }).start({
      agent: plainAgent,
      run: { id: "run-0016" },
      context,
    })
    let first: Promise<void> | null = null
    let second: Promise<void> | null = null
    const { outcome } = await drain(handle, (event) => {
      if (event.type === "run.start") {
        first = handle.interrupt()
        second = handle.interrupt()
      }
    })
    expect(first).not.toBeNull()
    expect(second).toBe(first)
    expect(outcome.status).toBe("interrupted")
  })

  test("an interrupt stops the playback and ends the run as interrupted", async () => {
    const handle = runner({ recordings: "text" }).start({
      agent: plainAgent,
      run: { id: "run-0011" },
      context,
    })
    let interrupt: Promise<void> | null = null
    const { events, outcome } = await drain(handle, (event) => {
      if (event.type === "text.delta" && interrupt === null) {
        interrupt = handle.interrupt()
      }
    })
    await interrupt
    expect(outcome.status).toBe("interrupted")
    expect(outcome.sessionId).toBe(fixtureSession)
    const full = mapped("text")
    const deltas = (list: PlatformEvent[]) =>
      list.filter((event) => event.type === "text.delta").length
    expect(deltas(events)).toBe(1)
    expect(deltas(full)).toBeGreaterThan(1)
    // The open text step ends as stopped, and the result says why.
    expect(events.filter((event) => event.type === "step.end")).toEqual([
      expect.objectContaining({ kind: "text", status: "stopped" }),
    ])
    expect(outcome.result).toMatchObject({
      status: "error",
      subtype: "error_during_execution",
      terminalReason: "aborted_streaming",
      totalCostUsd: 0,
    })
    expect(outcome.result).toEqual(lastResult(events))
    expect(() => handle.steer("too late")).toThrow(RunNotLiveError)
    await handle.interrupt()
  })

  test("an interrupt after the end changes nothing", async () => {
    const handle = runner({ recordings: "text" }).start({
      agent: plainAgent,
      run: { id: "run-0012" },
      context,
    })
    const { outcome } = await drain(handle)
    await handle.interrupt()
    expect(outcome.status).toBe("finished")
    expect(await handle.outcome).toEqual(outcome)
  })

  test("a delay spaces the messages, and an interrupt does not wait for it", async () => {
    const lines = load("text").length
    const delayMs = 10
    const slow = runner({ recordings: "text", delayMs })
    const started = performance.now()
    const { outcome } = await drain(
      slow.start({ agent: plainAgent, run: { id: "run-0013" }, context })
    )
    expect(outcome.status).toBe("finished")
    // A timer never fires early by a whole millisecond, so this lower bound
    // holds on a slow machine too.
    expect(performance.now() - started).toBeGreaterThanOrEqual(
      (lines - 1) * (delayMs - 1)
    )

    const stuck = runner({ recordings: "text", delayMs: 60_000 })
    const handle = stuck.start({
      agent: plainAgent,
      run: { id: "run-0014" },
      context,
    })
    const cut = performance.now()
    const drained = drain(handle, (event) => {
      if (event.type === "run.start") void handle.interrupt()
    })
    expect((await drained).outcome.status).toBe("interrupted")
    expect(performance.now() - cut).toBeLessThan(1_000)
  })

  test("a delta delay spaces the text and thinking deltas only", async () => {
    const deltas = load("text").filter(
      (m) =>
        m.type === "stream_event" &&
        m.event.type === "content_block_delta" &&
        (m.event.delta.type === "text_delta" ||
          m.event.delta.type === "thinking_delta")
    ).length
    expect(deltas).toBeGreaterThan(3)
    const deltaDelayMs = 20
    const started = performance.now()
    const { outcome } = await drain(
      runner({ recordings: "text", delayMs: 0, deltaDelayMs }).start({
        agent: plainAgent,
        run: { id: "run-0015" },
        context,
      })
    )
    expect(outcome.status).toBe("finished")
    const elapsed = performance.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(deltas * (deltaDelayMs - 1))
    // The other messages have no delay, so the run is far from one delay for
    // each line.
    expect(elapsed).toBeLessThan(load("text").length * deltaDelayMs)
  })

  test("the module loads no part of the Agent SDK", () => {
    const transpiler = new Bun.Transpiler({ loader: "ts" })
    const seen = new Set<string>()
    const packages = new Set<string>()
    const visit = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      // scanImports drops type-only imports, as the runtime does.
      for (const { path } of transpiler.scanImports(
        readFileSync(file, "utf8")
      )) {
        if (!path.startsWith(".")) {
          packages.add(path)
          continue
        }
        const target = resolve(dirname(file), path)
        const candidates = [`${target}.ts`, join(target, "index.ts")]
        const found = candidates.find((candidate) => {
          try {
            readFileSync(candidate)
            return true
          } catch {
            return false
          }
        })
        if (!found) throw new Error(`cannot resolve ${path} from ${file}`)
        visit(found)
      }
    }
    visit(join(import.meta.dir, "fake-runner.ts"))
    expect(seen.size).toBeGreaterThan(1)
    expect(
      [...packages].filter((name) => name.startsWith("@anthropic-ai/"))
    ).toEqual([])
  })
})
