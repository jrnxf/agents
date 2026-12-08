// The rules that every adapter of the Runner interface (runner.ts) keeps,
// declared one time. fake-runner.test.ts and sdk-runner.test.ts both call
// runnerContract, so one assertion proves a rule for the fake runner and for
// the SDK runner, and the two cannot drift apart.
//
// Bug: the fake runner reads a steer or ends an interrupt at a different
// point than the real runner, so the test files and the browser suite that
// run on the fake pass on a behaviour that the real runner does not have.
//
// A case sees only the interface: the events of the handle, the outcome,
// steer, removeSteer and interrupt. What one adapter does behind it (the
// playback of the fake, what the SDK runner tells the CLI) stays in the test
// file of that adapter.

import {
  isStored,
  type PlatformEvent,
  type ResultEvent,
} from "@jrnxf/agents/chat/protocol"
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import {
  createEventMapper,
  type EventMapper,
  type MapperState,
} from "./map-events"
import {
  RunNotLiveError,
  type RunHandle,
  type RunOutcome,
  type Runner,
  type StartRunInput,
} from "./runner"

/**
 * What the model does in a case, as a recording of tests/fixtures/sdk, and
 * where its stream stands still. A real child does not wait for the reader
 * of its events. So a scenario of a case that acts on a live run names the
 * point that the stream does not pass before the act arrived.
 */
export type Scenario =
  /** `text`: the model answers in one call. */
  | "answer"
  /** `text`: the last result comes when a steer is in the queue. */
  | "answer-steered-late"
  /** `text`: the stream stops after the first text, until an interrupt. */
  | "answer-cut"
  /**
   * `tool-call`: a tool call, then an answer. The second model call takes
   * the steer that came during the tool call.
   */
  | "tool-steered"
  /** `tool-call`: the second model call starts when the steer was removed. */
  | "tool-steer-removed"
  /**
   * `defer-allow.start`, then `defer-allow.resume`: a write tool waits for
   * the owner, who allows it.
   */
  | "defer"

/** Turns a scenario into a runner that is ready to play it. */
export type RunnerDriver = (scenario: Scenario) => {
  /**
   * Its clock stands still, so a step has no duration, as in the events
   * that the contract expects.
   */
  runner: Runner
  /** The input of the start. The resume adds the saved state to it. */
  input: StartRunInput
}

const fixtureDir = join(import.meta.dir, "..", "..", "tests", "fixtures", "sdk")
const fixtureSession = "00000000-0000-4000-8000-000000000001"

// The message type of the mapper, so that this file needs no SDK import.
type SdkMessage = Parameters<EventMapper["map"]>[0]

// The events of a recording, as the mapper gives them with nothing between.
function mapped(name: string, state?: MapperState): PlatformEvent[] {
  const mapper = createEventMapper({ state, now: () => 0 })
  return readFileSync(join(fixtureDir, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap((line) => mapper.map(JSON.parse(line) as SdkMessage))
}

// Reads every event, and calls `onEvent` on each one as it comes.
async function drain(
  handle: RunHandle,
  onEvent: (event: PlatformEvent) => void = () => {},
): Promise<{ events: PlatformEvent[]; outcome: RunOutcome }> {
  const events: PlatformEvent[] = []
  for await (const event of handle.events) {
    events.push(event)
    onEvent(event)
  }
  return { events, outcome: await handle.outcome }
}

function lastResult(events: PlatformEvent[]): ResultEvent & { seq: number } {
  const last = events
    .filter(
      (event): event is ResultEvent & { seq: number } =>
        isStored(event) && event.type === "result",
    )
    .at(-1)
  if (!last) throw new Error("no result event")
  return last
}

const steerTypes = new Set(["steer", "steer.read", "steer.remove"])

function steerEvents(events: PlatformEvent[]): PlatformEvent[] {
  return events.filter((event) => steerTypes.has(event.type))
}

// The events that the recording gives: no steer events, with the seq numbers
// that the events have when no steer is in the stream, and no live tool
// output, which the tool handler sends and the recording does not hold.
function asRecorded(events: PlatformEvent[]): PlatformEvent[] {
  let removed = 0
  return events.flatMap((event): PlatformEvent[] => {
    if (event.type === "tool.output") return []
    if (steerTypes.has(event.type)) {
      removed++
      return []
    }
    return isStored(event) ? [{ ...event, seq: event.seq - removed }] : [event]
  })
}

/**
 * Declares the tests of the contract for one adapter. Call it at the top
 * level of the test file of the adapter.
 */
// Each case has a 10 s limit. A case of the SDK runner starts a child, and on a
// busy machine the start alone takes 3 s to 5 s, over the 5 s default of Bun.
// The grace time of 60 s in the drivers stays far above the limit.
export function runnerContract(name: string, driver: RunnerDriver): void {
  describe(`${name} as a Runner`, () => {
    test("a start passes on the mapped events of the stream and finishes with its result", async () => {
      const { runner, input } = driver("answer")
      const { events, outcome } = await drain(runner.start(input))
      const expected = mapped("text")
      expect(events).toEqual(expected)
      expect(outcome.status).toBe("finished")
      expect(outcome.sessionId).toBe(fixtureSession)
      expect(outcome.result).toEqual(lastResult(expected))
      expect(outcome.mapperState.nextSeq).toBe(lastResult(expected).seq + 1)
    }, 10_000)

    test("a defer ends the stream, and the resume goes on with the numbers of the saved state", async () => {
      const { runner, input } = driver("defer")
      const first = await drain(runner.start(input))
      expect(first.events).toEqual(mapped("defer-allow.start"))
      expect(first.outcome.status).toBe("deferred")
      if (first.outcome.status !== "deferred") return
      expect(first.outcome.sessionId).toBe(fixtureSession)
      expect(first.outcome.result.status).toBe("deferred")
      expect(first.outcome.deferred).toEqual([
        {
          toolName: "demo.save_note",
          toolUseId: "toolu_fixture_01",
          // The reason is free text of the model, so a new recording may
          // change it.
          input: {
            title: "trip",
            body: "pack the tent",
            reason: expect.any(String),
          },
        },
      ])

      // The state goes through JSON, as the service stores it with the run.
      const saved = JSON.parse(
        JSON.stringify(first.outcome.mapperState),
      ) as MapperState
      const second = await drain(
        runner.resume({
          ...input,
          sessionId: first.outcome.sessionId ?? "",
          mapperState: saved,
          decide: () => ({ decision: "allow" }),
        }),
      )
      // The seq and step numbers of the resume start where the saved state
      // stopped.
      expect(second.events).toEqual(mapped("defer-allow.resume", saved))
      expect(second.outcome.status).toBe("finished")
      expect(second.outcome.sessionId).toBe(fixtureSession)
    }, 10_000)

    test("a steer during a tool call is queued at once and read before the next model call, with no gap in the seq numbers", async () => {
      const { runner, input } = driver("tool-steered")
      const handle = runner.start(input)
      let id = ""
      const { events, outcome } = await drain(handle, (event) => {
        if (event.type === "tool.input" && id === "") {
          id = handle.steer("Also add the weather.").id
        }
      })
      expect(outcome.status).toBe("finished")
      expect(steerEvents(events)).toEqual([
        {
          type: "steer",
          id,
          text: "Also add the weather.",
          seq: expect.any(Number),
        },
        { type: "steer.read", id, seq: expect.any(Number) },
      ])
      const types = events.map((event) => event.type)
      expect(types.indexOf("steer")).toBeGreaterThan(
        types.indexOf("tool.input"),
      )
      // The tool call ends first, and the model call that follows has the
      // steer.
      const read = types.indexOf("steer.read")
      expect(types.indexOf("tool.result")).toBeLessThan(read)
      expect(types.lastIndexOf("step.start")).toBeGreaterThan(read)
      // The steer events take two seq numbers, and the rest of the stream is
      // the recording as it was.
      expect(asRecorded(events)).toEqual(mapped("tool-call"))
      const seqs = events.filter(isStored).map((event) => event.seq)
      expect(seqs).toEqual(seqs.map((_, i) => i + 1))
      expect(outcome.mapperState.nextSeq).toBe(seqs.length + 1)
      expect(outcome.undeliveredSteers).toEqual([])
      expect(() => handle.steer("too late")).toThrow(RunNotLiveError)
    }, 10_000)

    test("a steer that no model call follows is not delivered, and the outcome names it", async () => {
      const { runner, input } = driver("answer-steered-late")
      const handle = runner.start(input)
      let id = ""
      const { events, outcome } = await drain(handle, (event) => {
        if (event.type === "text.delta" && id === "") {
          id = handle.steer("Make it short.").id
        }
      })
      expect(outcome.status).toBe("finished")
      expect(steerEvents(events)).toEqual([
        { type: "steer", id, text: "Make it short.", seq: expect.any(Number) },
      ])
      expect(outcome.undeliveredSteers).toEqual([
        { id, text: "Make it short." },
      ])
      expect(asRecorded(events)).toEqual(mapped("text"))
      expect(() => handle.steer("too late")).toThrow(RunNotLiveError)
      expect(await handle.removeSteer(id)).toBe("dropped")
    }, 10_000)

    test("a queued steer can be removed before the read, and the run goes on without it", async () => {
      const { runner, input } = driver("tool-steer-removed")
      const handle = runner.start(input)
      let id = ""
      const removal: { current: Promise<unknown> | null } = { current: null }
      const { events, outcome } = await drain(handle, (event) => {
        if (event.type === "tool.input" && id === "") {
          id = handle.steer("Never mind.").id
          removal.current = handle.removeSteer(id)
        }
      })
      expect(await removal.current).toBe("removed")
      expect(outcome.status).toBe("finished")
      expect(steerEvents(events)).toEqual([
        { type: "steer", id, text: "Never mind.", seq: expect.any(Number) },
        { type: "steer.remove", id, seq: expect.any(Number) },
      ])
      expect(asRecorded(events)).toEqual(mapped("tool-call"))
      expect(outcome.undeliveredSteers).toEqual([])
      // A second remove gets the same answer.
      expect(await handle.removeSteer(id)).toBe("removed")
      expect(await handle.removeSteer("no-such-steer")).toBe("not_found")
    }, 10_000)

    test("a steer that the model read cannot be removed", async () => {
      const { runner, input } = driver("tool-steered")
      const handle = runner.start(input)
      let id = ""
      const removal: { current: Promise<unknown> | null } = { current: null }
      const { events } = await drain(handle, (event) => {
        if (event.type === "tool.input" && id === "") {
          id = handle.steer("Also the sea.").id
        }
        if (event.type === "steer.read") {
          removal.current = handle.removeSteer(id)
        }
      })
      expect(await removal.current).toBe("read")
      expect(events.some((event) => event.type === "steer.remove")).toBe(false)
    }, 10_000)

    test("an interrupt does not drop a queued steer: the outcome names it", async () => {
      const { runner, input } = driver("answer-cut")
      const handle = runner.start(input)
      let id = ""
      let interrupting: Promise<void> | null = null
      const { outcome } = await drain(handle, (event) => {
        if (event.type === "text.delta" && id === "") {
          id = handle.steer("Stop and say hi.").id
          interrupting = handle.interrupt()
        }
      })
      await interrupting
      expect(outcome.status).toBe("interrupted")
      expect(outcome.undeliveredSteers).toEqual([
        { id, text: "Stop and say hi." },
      ])
      expect(await handle.removeSteer(id)).toBe("dropped")
    }, 10_000)

    test("two interrupts at once give the same promise", async () => {
      const { runner, input } = driver("answer-cut")
      const handle = runner.start(input)
      let first: Promise<void> | null = null
      let second: Promise<void> | null = null
      const { outcome } = await drain(handle, (event) => {
        if (event.type === "text.delta" && first === null) {
          first = handle.interrupt()
          second = handle.interrupt()
        }
      })
      expect(first).not.toBeNull()
      expect(second).toBe(first)
      await first
      expect(outcome.status).toBe("interrupted")
    }, 10_000)

    test("an interrupt ends the run as interrupted, with the open step stopped and a result that says why", async () => {
      const { runner, input } = driver("answer-cut")
      const handle = runner.start(input)
      let interrupting: Promise<void> | null = null
      const { events, outcome } = await drain(handle, (event) => {
        if (event.type === "text.delta" && interrupting === null) {
          interrupting = handle.interrupt()
        }
      })
      await interrupting
      expect(outcome.status).toBe("interrupted")
      expect(outcome.sessionId).toBe(fixtureSession)
      expect(events.filter((event) => event.type === "step.end")).toEqual([
        expect.objectContaining({ kind: "text", status: "stopped" }),
      ])
      expect(outcome.result).toMatchObject({
        status: "error",
        subtype: "error_during_execution",
        terminalReason: "aborted_streaming",
      })
      expect(outcome.result).toEqual(lastResult(events))
      expect(() => handle.steer("too late")).toThrow(RunNotLiveError)
    }, 10_000)
  })
}
