import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { causeOf, failureClass, runFailureFacts } from "../runs/failure-cause"
import {
  createEventMapper,
  costWeight,
  initialMapperState,
  type MapperState,
} from "./map-events"
import { streamOutcome } from "./runner"

import type { SDKMessage, TerminalReason } from "@anthropic-ai/claude-agent-sdk"
import type {
  ApprovalRequestEvent,
  PlatformEvent,
  RateLimitSampleEvent,
  ResultEvent,
  StepEndEvent,
  StepStartEvent,
  StoredEvent,
  ToolResultEvent,
} from "@jrnxf/agents/chat/protocol"

const fixtureDir = join(import.meta.dir, "..", "..", "tests", "fixtures", "sdk")

function load(name: string): SDKMessage[] {
  return readFileSync(join(fixtureDir, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as SDKMessage)
}

type Played = { streams: PlatformEvent[][]; events: PlatformEvent[] }

// Plays the streams of one recording in order. Each stream gets a new mapper
// from the saved state of the stream before, as after a defer the process
// ends and the resume starts in a new one. The state goes through JSON, so
// the test also proves that it can be stored.
function play(...names: string[]): Played {
  let state: MapperState | undefined
  let clock = 0
  const streams: PlatformEvent[][] = []
  for (const name of names) {
    const mapper = createEventMapper({ state, now: () => (clock += 10) })
    streams.push(load(name).flatMap((message) => mapper.map(message)))
    state = JSON.parse(JSON.stringify(mapper.state())) as MapperState
  }
  return { streams, events: streams.flat() }
}

function stored(events: PlatformEvent[]): StoredEvent[] {
  return events.filter((e): e is StoredEvent => "seq" in e)
}

function ofType<T extends PlatformEvent["type"]>(
  events: PlatformEvent[],
  type: T,
): Extract<PlatformEvent, { type: T }>[] {
  return events.filter(
    (e): e is Extract<PlatformEvent, { type: T }> => e.type === type,
  )
}

function starts(events: PlatformEvent[]): StepStartEvent[] {
  return ofType(events, "step.start")
}

function ends(events: PlatformEvent[]): StepEndEvent[] {
  return ofType(events, "step.end")
}

function results(events: PlatformEvent[]): ResultEvent[] {
  return ofType(events, "result")
}

function approvals(events: PlatformEvent[]): ApprovalRequestEvent[] {
  return ofType(events, "approval.request")
}

function toolResults(events: PlatformEvent[]): ToolResultEvent[] {
  return ofType(events, "tool.result")
}

function stepCostSum(events: PlatformEvent[]): number {
  return ofType(events, "cost")
    .flatMap((e) => e.steps)
    .reduce((sum, s) => sum + s.costUsd, 0)
}

function finalResult(events: PlatformEvent[]): ResultEvent {
  const last = results(events).at(-1)
  if (!last) throw new Error("no result event")
  return last
}

const recordings: string[][] = [
  ["text"],
  ["thinking"],
  ["tool-call"],
  ["defer-allow.start", "defer-allow.resume"],
  ["defer-deny.start", "defer-deny.resume"],
  ["ask-two.start", "ask-two.resume", "ask-two.resume-2"],
  ["ask-three.start", "ask-three.resume", "ask-three.resume-2"],
  ["error-max-turns"],
  ["mirror-error"],
  ["structured-output"],
]

describe("every recording", () => {
  for (const names of recordings) {
    const label = names[0]?.split(".")[0] ?? "?"

    test(`${label}: sequence numbers count up by one across its streams`, () => {
      const { events } = play(...names)
      const seqs = stored(events).map((e) => e.seq)
      expect(seqs).toEqual(seqs.map((_, i) => i + 1))
    })

    test(`${label}: deltas are not stored and have no sequence number`, () => {
      const { events } = play(...names)
      for (const event of events) {
        if (event.type === "text.delta" || event.type === "thinking.delta") {
          expect(event.stored).toBe(false)
          expect("seq" in event).toBe(false)
        } else {
          expect(typeof (event as StoredEvent).seq).toBe("number")
        }
      }
    })

    test(`${label}: steps count up, and each starts and ends one time`, () => {
      const { events } = play(...names)
      const started = starts(events).map((e) => e.step)
      expect(started).toEqual(started.map((_, i) => i + 1))
      const ended = ends(events).map((e) => e.step)
      expect([...ended].toSorted((a, b) => a - b)).toEqual(started)
    })

    test(`${label}: the step costs sum to the run cost`, () => {
      const { events } = play(...names)
      expect(stepCostSum(events)).toBeCloseTo(
        finalResult(events).totalCostUsd ?? Number.NaN,
        12,
      )
    })

    test(`${label}: every step has token counts and a cost`, () => {
      const { events } = play(...names)
      const steps = starts(events).map((e) => e.step)
      const withUsage = ofType(events, "step.usage").map((e) => e.step)
      const withCost = ofType(events, "cost").flatMap((e) =>
        e.steps.map((s) => s.step),
      )
      expect([...new Set(withUsage)].toSorted((a, b) => a - b)).toEqual(steps)
      expect([...new Set(withCost)].toSorted((a, b) => a - b)).toEqual(steps)
    })
  }
})

describe("text turn", () => {
  const { events } = play("text")
  const result = finalResult(events)

  test("run start holds the model and the init tool list", () => {
    expect(ofType(events, "run.start")).toEqual([
      expect.objectContaining({
        type: "run.start",
        model: "claude-haiku-5-5",
        tools: [],
        resumed: false,
      }),
    ])
  })

  test("one text step, whose deltas join to its stored text", () => {
    expect(starts(events)).toEqual([
      expect.objectContaining({ step: 1, kind: "text" }),
    ])
    const deltas = ofType(events, "text.delta")
    expect(deltas.length).toBe(19)
    const end = ends(events)[0]
    expect(end).toMatchObject({ step: 1, kind: "text", status: "done" })
    expect(deltas.map((d) => d.text).join("")).toBe(end?.text ?? "")
    expect(end?.text).toBe(result.text ?? "")
  })

  test("the result is a success with the cost of the query", () => {
    expect(result).toMatchObject({
      status: "success",
      stopReason: "end_turn",
      terminalReason: "completed",
      totalCostUsd: 0.0002849,
      costIsEstimate: true,
    })
    expect(result.usage).toEqual({
      inputTokens: 1178,
      outputTokens: 83,
      cacheReadTokens: 0,
      cacheCreationTokens: 628,
      thinkingTokens: 0,
    })
  })

  test("the step usage comes from the stream, not the run totals", () => {
    expect(ofType(events, "step.usage")).toEqual([
      expect.objectContaining({
        step: 1,
        inputTokens: 2,
        outputTokens: 65,
        cacheReadTokens: 0,
        cacheCreationTokens: 628,
        thinkingTokens: 0,
      }),
    ])
  })

  test("the step duration comes from the clock", () => {
    let clock = 1_000
    const mapper = createEventMapper({ now: () => clock })
    const timed = load("text").flatMap((message) => {
      const mapped = mapper.map(message)
      // The only time that passes is between the start of a step and its end.
      if (mapped.some((event) => event.type === "step.start")) clock += 250
      return mapped
    })
    expect(ends(timed)[0]?.durationMs).toBe(250)
  })
})

describe("thinking", () => {
  const { events } = play("thinking")

  test("a thinking step, then a text step", () => {
    expect(starts(events).map((e) => [e.step, e.kind])).toEqual([
      [1, "thinking"],
      [2, "text"],
    ])
    expect(ofType(events, "thinking.delta").length).toBe(6)
    expect(ends(events)[0]?.text?.length).toBeGreaterThan(0)
  })

  test("the thinking tokens go to the thinking step, and the result holds them", () => {
    const usage = ofType(events, "step.usage")
    expect(
      usage.map((u) => [u.step, u.outputTokens, u.thinkingTokens]),
    ).toEqual([
      [1, 16, 16],
      [2, 3, 0],
    ])
    // The prompt is read once for the call, so its tokens go to the first step.
    expect(usage.map((u) => u.cacheCreationTokens)).toEqual([639, 0])
    // The result holds the reply and the thinking tokens of the run.
    expect(finalResult(events)).toMatchObject({
      status: "success",
      text: "391",
      totalCostUsd: 0.0002662,
    })
    expect(finalResult(events).usage.thinkingTokens).toBe(16)
  })
})

describe("tool call", () => {
  const { events } = play("tool-call")

  test("a tool step with its input and result, then a text step", () => {
    expect(starts(events)).toEqual([
      expect.objectContaining({
        step: 1,
        kind: "tool",
        toolName: "mcp__demo__read_note",
        toolUseId: "toolu_fixture_01",
      }),
      expect.objectContaining({ step: 2, kind: "text" }),
    ])
    expect(ofType(events, "tool.input")).toEqual([
      expect.objectContaining({
        step: 1,
        toolUseId: "toolu_fixture_01",
        input: { name: "groceries" },
      }),
    ])
    expect(toolResults(events)).toEqual([
      expect.objectContaining({
        step: 1,
        isError: false,
        output: "Note groceries: eggs, milk, bread.",
      }),
    ])
  })

  test("the tool step ends at its result, after the model call ends", () => {
    const types = stored(events).map((e) =>
      e.type === "step.end" || e.type === "step.usage"
        ? `${e.type}:${e.step}`
        : e.type,
    )
    expect(types.indexOf("step.end:1")).toBeGreaterThan(
      types.indexOf("step.usage:1"),
    )
    expect(types.indexOf("step.end:1")).toBe(types.indexOf("tool.result") + 1)
  })

  test("two model calls, so two usage events and one cost event", () => {
    expect(ofType(events, "step.usage").map((u) => u.step)).toEqual([1, 2])
    expect(ofType(events, "cost")).toEqual([
      expect.objectContaining({
        queryCostUsd: 0.00051301,
        totalCostUsd: 0.00051301,
        estimate: true,
      }),
    ])
  })
})

describe("defer, then resume with allow", () => {
  const { streams, events } = play("defer-allow.start", "defer-allow.resume")
  const [start = [], resume = []] = streams

  test("the defer becomes an approval request and a deferred result", () => {
    expect(approvals(start)).toEqual([
      expect.objectContaining({
        step: 1,
        toolName: "mcp__demo__save_note",
        toolUseId: "toolu_fixture_01",
        input: {
          title: "trip",
          body: "pack the tent",
          reason:
            'User asked me to save a note titled "trip" with the body "pack the tent".',
        },
      }),
    ])
    expect(results(start)).toEqual([
      expect.objectContaining({
        status: "deferred",
        terminalReason: "tool_deferred",
      }),
    ])
    expect(ends(start)).toEqual([])
  })

  test("the tool_deferred_unavailable result of the resume is not the end", () => {
    expect(results(resume)).toEqual([
      expect.objectContaining({
        status: "success",
        terminalReason: "completed",
        text: 'I saved the note "trip" with the body "pack the tent."',
      }),
    ])
  })

  test("the resume ends the waiting step with the tool result", () => {
    expect(toolResults(resume)).toEqual([
      expect.objectContaining({
        step: 1,
        toolUseId: "toolu_fixture_01",
        isError: false,
        output: "Saved the note trip.",
      }),
    ])
    expect(ends(resume).map((e) => [e.step, e.status])).toEqual([
      [1, "done"],
      [2, "done"],
    ])
  })

  test("the resume continues the numbers and says it is a resume", () => {
    const lastStartSeq = stored(start).at(-1)?.seq ?? 0
    expect(stored(resume)[0]?.seq).toBe(lastStartSeq + 1)
    expect(starts(resume).map((e) => e.step)).toEqual([2])
    expect(ofType(resume, "run.start")[0]?.resumed).toBe(true)
  })

  test("the run cost is the total of the last result, not a sum of results", () => {
    expect(finalResult(events).totalCostUsd).toBe(0.00039894999999999997)
    const [first, second] = ofType(events, "cost").map((e) => e.queryCostUsd)
    expect(first).toBeCloseTo(0.00034008, 12)
    expect(second).toBeCloseTo(0.00005887, 12)
  })
})

// Bug: after a restart cut a Bash call, the resumed run ran more commands
// while the cut call still showed as running. `claude` gives no result for
// it, and only the call that the owner answered runs at a resume.
test("a call that a restart cut off stops at the first model call of the resume", () => {
  const mapper = createEventMapper({
    state: {
      ...initialMapperState,
      nextSeq: 40,
      nextStep: 9,
      waitingTools: [{ step: 8, toolName: "Bash", toolUseId: "toolu_cut" }],
    },
    now: () => 0,
  })
  const events = load("text").flatMap((message) => mapper.map(message))
  const firstStart = events.findIndex((e) => e.type === "step.start")
  const stop = events.findIndex((e) => e.type === "step.end" && e.step === 8)
  expect(ends(events).filter((e) => e.step === 8)).toEqual([
    expect.objectContaining({ status: "stopped" }),
  ])
  expect(stop).toBeGreaterThan(-1)
  expect(stop).toBeLessThan(firstStart)
})

describe("defer, then resume with deny and a note", () => {
  const { streams } = play("defer-deny.start", "defer-deny.resume")
  const resume = streams[1] ?? []

  test("the model gets the denial with the note of the owner", () => {
    const [denied] = toolResults(resume)
    expect(denied).toMatchObject({ step: 1, isError: true })
    expect(denied?.output).toContain(
      "Note from the owner: not now, the trip is cancelled.",
    )
    expect(ends(resume)[0]).toMatchObject({ step: 1, status: "error" })
  })
})

describe("two ask calls in one turn", () => {
  const { streams, events } = play(
    "ask-two.start",
    "ask-two.resume",
    "ask-two.resume-2",
  )
  const [start = [], resume = [], resume2 = []] = streams

  test("the SDK defers only the last call, the earlier one is dropped", () => {
    expect(starts(start).map((e) => [e.step, e.toolName])).toEqual([
      [1, "mcp__demo__save_note"],
      [2, "mcp__demo__send_mail"],
    ])
    expect(approvals(start)).toEqual([
      expect.objectContaining({ step: 2, toolUseId: "toolu_fixture_02" }),
    ])
    expect(ends(start)).toEqual([
      expect.objectContaining({ step: 1, status: "dropped" }),
    ])
  })

  test("the model calls the dropped tool again with a new id", () => {
    expect(toolResults(resume)[0]).toMatchObject({
      step: 2,
      output: "Sent the mail to crew@example.com.",
    })
    expect(starts(resume).map((e) => [e.step, e.kind, e.toolUseId])).toEqual([
      [3, "thinking", undefined],
      [4, "tool", "toolu_fixture_03"],
    ])
    expect(approvals(resume)).toEqual([
      expect.objectContaining({ step: 4, toolName: "mcp__demo__save_note" }),
    ])
  })

  test("the last resume runs the call and ends the run", () => {
    expect(toolResults(resume2)[0]).toMatchObject({
      step: 4,
      output: "Saved the note trip.",
    })
    expect(starts(resume2).map((e) => [e.step, e.kind])).toEqual([[5, "text"]])
    expect(finalResult(events)).toMatchObject({
      status: "success",
      text: "done",
      totalCostUsd: 0.00062107,
    })
  })
})

describe("three ask calls in one turn", () => {
  const { streams, events } = play(
    "ask-three.start",
    "ask-three.resume",
    "ask-three.resume-2",
  )
  const [start = [], resume = [], resume2 = []] = streams

  test("each stream asks for one approval, at the last call of its turn, and drops the calls before it", () => {
    const asked = (stream: PlatformEvent[]) =>
      approvals(stream).map((e) => [e.step, e.toolName, e.toolUseId])
    expect(asked(start)).toEqual([
      [3, "mcp__demo__add_event", "toolu_fixture_03"],
    ])
    expect(asked(resume)).toEqual([
      [6, "mcp__demo__send_mail", "toolu_fixture_05"],
    ])
    expect(asked(resume2)).toEqual([])
    expect(ends(start).map((e) => [e.step, e.status])).toEqual([
      [1, "dropped"],
      [2, "dropped"],
    ])
    expect(
      ends(resume)
        .filter((e) => e.status === "dropped")
        .map((e) => e.step),
    ).toEqual([5])
  })

  test("the last resume runs the waiting call and the matched one", () => {
    expect(toolResults(resume2).map((e) => [e.step, e.output])).toEqual([
      [6, "Sent the mail to crew@example.com."],
      [7, "Saved the note trip."],
    ])
    expect(finalResult(events)).toMatchObject({
      status: "success",
      text: "done",
      totalCostUsd: 0.0010044900000000002,
    })
  })
})

describe("defer with an open text block", () => {
  test("the text step ends as stopped, as it does at a result with no defer", () => {
    // The text of a model call that the defer cuts off: its block has no stop.
    const open = load("text").slice(0, 5)
    const deferred = load("defer-allow.start").at(-1)
    if (!deferred) throw new Error("no deferred result")
    const mapper = createEventMapper({ now: () => 1_000 })
    const events = [...open, deferred].flatMap((m) => mapper.map(m))
    expect(ends(events)).toEqual([
      expect.objectContaining({ kind: "text", status: "stopped" }),
    ])
    const types = events.map((e) => e.type)
    expect(types.indexOf("step.end")).toBeLessThan(types.indexOf("result"))
  })
})

describe("error result", () => {
  const { events } = play("error-max-turns")

  test("the result is an error with the SDK errors", () => {
    expect(finalResult(events)).toMatchObject({
      status: "error",
      subtype: "error_max_turns",
      terminalReason: "max_turns",
      errors: ["Reached maximum number of turns (1)"],
      text: null,
    })
  })

  test("the tool ran before the limit, so its step is done", () => {
    expect(ends(events)).toEqual([
      expect.objectContaining({ step: 1, kind: "tool", status: "done" }),
    ])
  })
})

// The outcome of a stream whose one frame is a success result that is an
// error, as `claude` 2.1.332 ends a run that an error of the API stopped.
function errorResultOutcome(
  text: string,
  terminalReason: TerminalReason,
  status: number | null = null,
) {
  const frame = load("text").find((message) => message.type === "result")
  if (frame?.type !== "result" || frame.subtype !== "success") {
    throw new Error("no success result frame")
  }
  const ended: SDKMessage = {
    ...frame,
    is_error: true,
    result: text,
    stop_reason: "stop_sequence",
    terminal_reason: terminalReason,
    api_error_status: status,
  }
  return streamOutcome({
    sessionId: null,
    mapperState: initialMapperState,
    undeliveredSteers: [],
    failure: null,
    interrupted: false,
    lastResult: finalResult(createEventMapper({ now: () => 0 }).map(ended)),
    deferred: [],
    thrown: null,
  })
}

// Bug: a revoked plan token shows as a schema failure, and the owner cannot
// see the cause.
test("an error of the model API fails the run with its own kind and the API text", () => {
  const apiError =
    "Failed to authenticate. API Error: 401 OAuth token revoked. Please log in again or contact your administrator."
  expect(errorResultOutcome(apiError, "api_error")).toMatchObject({
    status: "failed",
    failure: { kind: "model_api", message: apiError },
  })
})

// Bug: a prompt that is too long says "The run ended with success.", and the
// owner cannot see the cause.
test("a prompt that is too long stays a result failure, with the text of the result", () => {
  const tooLong = "Prompt is too long"
  expect(errorResultOutcome(tooLong, "prompt_too_long")).toMatchObject({
    status: "failed",
    failure: {
      kind: "result",
      message: "The run ended with an error: Prompt is too long",
    },
  })
})

// The frames of the model API failure fix: what `claude` 2.1.332 sends for
// each status, in a run with no sandbox, where no proxy record exists.
// Bug: the run page must guess the next action from the error text.
test.each([
  { status: 401, reason: "api_error", errorType: null, class: "credential" },
  { status: 402, reason: "api_error", errorType: null, class: "credential" },
  { status: 429, reason: "api_error", errorType: null, class: "unreachable" },
  { status: 529, reason: "api_error", errorType: null, class: "unreachable" },
  {
    status: 400,
    reason: "prompt_too_long",
    errorType: "prompt_too_long",
    class: "input",
  },
] as const)(
  "a $status result with terminal reason $reason gives the class $class",
  (frame) => {
    const outcome = errorResultOutcome("API Error", frame.reason, frame.status)
    if (outcome.status !== "failed") throw new Error("the run did not fail")
    const cause = causeOf({
      kind: outcome.failure.kind,
      facts: runFailureFacts(outcome.failure),
      sandboxed: false,
      failedRequest: null,
    })
    expect(cause).toMatchObject({
      layer: "model_api",
      status: frame.status,
      errorType: frame.errorType,
    })
    expect(failureClass(cause)).toBe(frame.class)
  },
)

describe("mirror error", () => {
  const { events } = play("mirror-error")

  test("each mirror_error message becomes an event", () => {
    expect(ofType(events, "mirror_error")).toEqual([
      expect.objectContaining({
        error: "the fixture store drops every append",
      }),
      expect.objectContaining({
        error: "the fixture store drops every append",
      }),
    ])
    expect(finalResult(events).status).toBe("success")
  })
})

describe("steer", () => {
  test("a steer event gets the next seq number, and the numbers go on", () => {
    const mapper = createEventMapper({ now: () => 0 })
    const messages = load("text")
    const head = messages.slice(0, 2).flatMap((m) => mapper.map(m))
    const queued = mapper.record({
      type: "steer",
      id: "steer-01",
      text: "Make it short.",
    })
    const read = mapper.record({ type: "steer.read", id: "steer-01" })
    const removed = mapper.record({ type: "steer.remove", id: "steer-02" })
    const tail = messages.slice(2).flatMap((m) => mapper.map(m))
    const lastSeq = stored(head).at(-1)?.seq ?? 0
    expect(queued).toEqual({
      type: "steer",
      id: "steer-01",
      text: "Make it short.",
      seq: lastSeq + 1,
    })
    expect(read).toEqual({
      type: "steer.read",
      id: "steer-01",
      seq: lastSeq + 2,
    })
    expect(removed).toEqual({
      type: "steer.remove",
      id: "steer-02",
      seq: lastSeq + 3,
    })
    expect(stored(tail)[0]?.seq).toBe(lastSeq + 4)
    expect(mapper.state().nextSeq).toBe((stored(tail).at(-1)?.seq ?? 0) + 1)
  })
})

describe("structured output", () => {
  const { events } = play("structured-output")

  test("the SDK gives the output through a tool call, and the result holds it", () => {
    expect(starts(events).map((e) => [e.step, e.kind, e.toolName])).toEqual([
      [1, "thinking", undefined],
      [2, "tool", "StructuredOutput"],
    ])
    expect(finalResult(events).structuredOutput).toEqual({
      sentence: expect.any(String),
      label: "Sea weather",
    })
  })
})

// Bug: the stream of a sandbox run comes from the sandbox, and its claimed
// cost and plan windows went into the cost, the budget and the pause of
// the run (M4 6.11). The model proxy gives them.
test("a stream from the sandbox gives no tokens, no cost and no plan sample", () => {
  const mapper = createEventMapper({ now: () => 0, trusted: false })
  const events = load("tool-call").flatMap((message) => mapper.map(message))
  expect(ofType(events, "step.usage")).toEqual([])
  expect(ofType(events, "cost")).toEqual([])
  expect(ofType(events, "rate_limit.sample")).toEqual([])
  expect(results(events).map((e) => e.totalCostUsd)).toEqual([null])
  expect(results(events).map((e) => e.usage.outputTokens)).toEqual([0])
})

// Bug: the mapper dropped each frame of a subagent, so the run page showed
// an Agent call with nothing of what its subagent did (M4 8, E6).
describe("a subagent in the sandbox", () => {
  const mapper = createEventMapper({ now: () => 0, trusted: false })
  const events = load("sandbox-builtins").flatMap((message) =>
    mapper.map(message),
  )
  const agentCall = "toolu_fixture_07"

  test("its calls are steps under the Agent call, each with its input and result", () => {
    const children = starts(events).filter(
      (e) => e.parentToolUseId === agentCall,
    )
    expect(children.map((e) => [e.kind, e.toolName])).toEqual([
      ["tool", "Glob"],
      ["tool", "Bash"],
    ])
    // A model call of the subagent is no turn of the main model.
    expect(children.map((e) => e.turn)).toEqual([undefined, undefined])
    const ids = children.flatMap((e) =>
      e.kind === "tool" ? [e.toolUseId] : [],
    )
    const inputs = ofType(events, "tool.input").map((e) => e.toolUseId)
    expect(ids.every((id) => inputs.includes(id))).toBe(true)
    const results = toolResults(events)
    for (const id of ids) {
      expect(results.find((e) => e.toolUseId === id)?.step).not.toBeNull()
    }
  })

  // Bug: a frame came again or named a parent that is no call of the run,
  // and the run page showed a call two times or a step under nothing.
  test("a frame that comes again, or whose parent is no call of the run, opens no step", () => {
    const fresh = createEventMapper({ now: () => 0, trusted: false })
    const frames = load("sandbox-builtins")
    const child = frames.find(
      (m) =>
        m.type === "assistant" &&
        m.parent_tool_use_id === agentCall &&
        m.message.content.some((c) => c.type === "tool_use"),
    )
    if (child?.type !== "assistant") {
      throw new Error("no subagent call in fixture")
    }
    const until = frames.indexOf(child)
    const mapped = frames
      .slice(0, until + 1)
      .flatMap((message) => fresh.map(message))
    const opened = starts(mapped).length
    expect(starts(fresh.map(child))).toEqual([])
    expect(opened).toBeGreaterThan(0)
    const renamed = (parent: string) =>
      ({
        ...child,
        uuid: `${child.uuid}-${parent}`,
        parent_tool_use_id: parent,
        message: {
          ...child.message,
          content: child.message.content.map((c) =>
            c.type === "tool_use" ? { ...c, id: `${c.id}_${parent}` } : c,
          ),
        },
      }) as SDKMessage
    expect(fresh.map(renamed("toolu_not_of_run"))).toEqual([])
    expect(starts(fresh.map(renamed(agentCall))).length).toBeGreaterThan(0)
    // A text frame of a subagent has no call id, so it comes again by uuid.
    const said = {
      ...child,
      uuid: `${child.uuid}-text`,
      message: { ...child.message, content: [{ type: "text", text: "Done." }] },
    } as SDKMessage
    expect(starts(fresh.map(said)).length).toBe(1)
    expect(starts(fresh.map(said))).toEqual([])
  })

  // The fixture with its Agent call in the background.
  function backgroundFrames(): SDKMessage[] {
    return load("sandbox-builtins").map((m) =>
      m.type === "assistant" && m.parent_tool_use_id === null
        ? {
            ...m,
            message: {
              ...m.message,
              content: m.message.content.map((c) =>
                c.type === "tool_use" && c.id === agentCall
                  ? {
                      ...c,
                      input: {
                        ...(c.input as Record<string, unknown>),
                        run_in_background: true,
                      },
                    }
                  : c,
              ),
            },
          }
        : m,
    )
  }

  // Bug: a background Agent call of a subagent was in the saved list, so
  // the resume told the main model about an Agent call that it never made.
  test("the saved state lists no background Agent call of a subagent", () => {
    const nested = load("sandbox-builtins").map((m) =>
      m.type === "assistant" && m.parent_tool_use_id === agentCall
        ? ({
            ...m,
            message: {
              ...m.message,
              content: m.message.content.map((c) =>
                c.type === "tool_use"
                  ? {
                      ...c,
                      name: "Agent",
                      input: { prompt: "go", run_in_background: true },
                    }
                  : c,
              ),
            },
          } as SDKMessage)
        : m,
    )
    const fresh = createEventMapper({ now: () => 0, trusted: false })
    const mapped = nested.flatMap((message) => fresh.map(message))
    expect(
      ofType(mapped, "tool.input").some(
        (e) => e.toolName === "Agent" && e.input.run_in_background === true,
      ),
    ).toBe(true)
    expect(fresh.state().backgroundAgents).toBeUndefined()
  })

  // Maps the fixture up to the first result of a call of the subagent, then
  // the result of the Agent call. Gives the status of the open child call.
  function cutChild(opts: {
    resume?: boolean
    background?: boolean
    /** Ends the subagent with its task_notification, not the Agent result. */
    notified?: boolean
    /** Maps the last result of the main turn before that end. */
    mainEnds?: boolean
    /** Ends the stream before the subagent ends. */
    streamEnds?: boolean
  }) {
    const frames =
      opts.background === true ? backgroundFrames() : load("sandbox-builtins")
    const childResult = frames.findIndex(
      (m) =>
        m.type === "user" &&
        m.parent_tool_use_id === agentCall &&
        Array.isArray(m.message.content) &&
        m.message.content.some((c) => c.type === "tool_result"),
    )
    const agentResult = frames.find(
      (m) =>
        m.type === "user" &&
        Array.isArray(m.message.content) &&
        m.message.content.some(
          (c) => c.type === "tool_result" && c.tool_use_id === agentCall,
        ),
    )
    if (childResult < 0 || agentResult === undefined) {
      throw new Error("no subagent result in fixture")
    }
    let fresh = createEventMapper({ now: () => 0, trusted: false })
    const mapped = frames
      .slice(0, childResult)
      .flatMap((message) => fresh.map(message))
    const child = starts(mapped).find((e) => e.parentToolUseId === agentCall)
    expect(child).toBeDefined()
    if (opts.resume === true) {
      fresh = createEventMapper({
        now: () => 0,
        trusted: false,
        state: fresh.state(),
      })
    }
    if (opts.mainEnds === true) {
      const result = frames.findLast((m) => m.type === "result")
      if (result === undefined) throw new Error("no result in fixture")
      const cut = ends(fresh.map(result)).find((e) => e.step === child?.step)
      if (cut !== undefined) return `${cut.status} at the main result`
    }
    if (opts.streamEnds === true) {
      return ends(fresh.endBackground()).find((e) => e.step === child?.step)
        ?.status
    }
    const end = opts.notified === true ? notification(agentCall) : agentResult
    return ends(fresh.map(end)).find((e) => e.step === child?.step)?.status
  }

  // The frame of `claude` 2.1.332 at the end of a background task, as the
  // live check recorded it (tests/live/background-subagent.live.ts).
  function notification(toolUseId: string): SDKMessage {
    return {
      type: "system",
      subtype: "task_notification",
      task_id: "a93def8896c0afa76",
      tool_use_id: toolUseId,
      status: "completed",
      output_file: "",
      summary: "done",
      uuid: "00000000-0000-4000-8000-0000000000aa",
      session_id: "00000000-0000-4000-8000-000000000001",
    } as SDKMessage
  }

  // Bug: an Agent call that ended before a call of its subagent had its
  // result left that call running under it, and at a pause it waited.
  test("an Agent call that ends stops the open calls of its subagent", () => {
    expect(cutChild({})).toBe("stopped")
  })

  // Bug: the saved state of a pause lost the parent of a call, so after the
  // resume the end of the Agent call left that call open.
  test("an Agent call that ends after a resume stops the open calls of its subagent", () => {
    expect(cutChild({ resume: true })).toBe("stopped")
  })

  // Bug: a background Agent call gives its result at the start, while its
  // subagent still runs, so its result must not stop the calls under it.
  test("the result of a background Agent call stops no call of its subagent", () => {
    expect(cutChild({ background: true })).toBeUndefined()
  })

  // Bug: the open calls of a background subagent ran on under it after the
  // subagent ended, and at a pause they waited.
  test("the end of a background subagent stops its open calls", () => {
    expect(cutChild({ background: true, notified: true })).toBe("stopped")
  })

  // Bug: the result of the main turn stopped the open calls of a background
  // subagent that still worked, so its Bash call lost its live output.
  test("the result of the main turn stops no call of a background subagent", () => {
    expect(cutChild({ background: true, notified: true, mainEnds: true })).toBe(
      "stopped",
    )
  })

  // Bug: a call of a background subagent that the end of `claude` cut ran on
  // under a run that had ended.
  test("the end of the stream stops the open calls of a background subagent", () => {
    expect(
      cutChild({ background: true, mainEnds: true, streamEnds: true }),
    ).toBe("stopped")
  })

  // Bug: after a resume, the frames of a background subagent mapped to no
  // step, as the mapper did not know its Agent call.
  test("after a resume, the calls of a background subagent still map", () => {
    expect(cutChild({ background: true, resume: true })).toBeUndefined()
    expect(cutChild({ background: true, resume: true, notified: true })).toBe(
      "stopped",
    )
  })

  // Bug: the run clock stopped at the result of the main turn while a
  // background subagent still worked, as the stream said nothing of it.
  test("the count of live background subagents follows their start and end", () => {
    const counts = (events: PlatformEvent[]) =>
      ofType(events, "background.agents").map((e) => e.count)
    const frames = backgroundFrames()
    // The fixture ends the subagent with its task_notification.
    const notified = createEventMapper({ now: () => 0, trusted: false })
    expect(counts(frames.flatMap((m) => notified.map(m)))).toEqual([1, 0])
    // A notification that comes again changes nothing.
    expect(counts(notified.map(notification(agentCall)))).toEqual([])
    expect(counts(notified.endBackground())).toEqual([])
    // The end of `claude` ends a subagent with no notification.
    const end = frames.findIndex(
      (m) => m.type === "system" && m.subtype === "task_notification",
    )
    const cut = createEventMapper({ now: () => 0, trusted: false })
    expect(counts(frames.slice(0, end).flatMap((m) => cut.map(m)))).toEqual([1])
    expect(counts(cut.endBackground())).toEqual([0])
  })

  // Bug: a background Agent call that failed (a denial or bad input) starts
  // no subagent and gets no notification, so the clock ran to the end.
  test("a background Agent call that fails counts no live subagent", () => {
    const counts = (events: PlatformEvent[]) =>
      ofType(events, "background.agents").map((e) => e.count)
    const frames = backgroundFrames()
    const call = frames.findIndex(
      (m) =>
        m.type === "assistant" &&
        m.message.content.some(
          (c) => c.type === "tool_use" && c.id === agentCall,
        ),
    )
    const failed = {
      type: "user",
      parent_tool_use_id: null,
      session_id: "00000000-0000-4000-8000-000000000001",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: agentCall,
            is_error: true,
            content: "denied",
          },
        ],
      },
    } as SDKMessage
    const fresh = createEventMapper({ now: () => 0, trusted: false })
    const mapped = [...frames.slice(0, call + 1), failed].flatMap((m) =>
      fresh.map(m),
    )
    expect(counts(mapped)).toEqual([1, 0])
    expect(counts(fresh.endBackground())).toEqual([])
  })

  test("the steps of the main loop have no parent, and each step ends", () => {
    const top = starts(events).filter((e) => e.parentToolUseId === undefined)
    expect(top.map((e) => e.toolName).filter(Boolean)).toEqual([
      "Glob",
      "Grep",
      "Read",
      "Edit",
      "Write",
      "Skill",
      "Agent",
      "Bash",
      "Bash",
    ])
    const started = starts(events).map((e) => e.step)
    expect(started).toEqual(started.map((_, i) => i + 1))
    expect(
      ends(events)
        .map((e) => e.step)
        .toSorted((a, b) => a - b),
    ).toEqual(started)
  })
})

describe("rate-limit sample", () => {
  const base = {
    type: "rate_limit_event",
    uuid: "00000000-0000-4000-8000-000000000001",
    session_id: "00000000-0000-4000-8000-000000000002",
  }

  function sample(info: Record<string, unknown>): RateLimitSampleEvent[] {
    const mapper = createEventMapper({ now: () => 0 })
    const message = { ...base, rate_limit_info: info } as SDKMessage
    return ofType(mapper.map(message), "rate_limit.sample")
  }

  test("the typed utilization comes first", () => {
    const events = sample({
      status: "allowed",
      rateLimitType: "seven_day",
      utilization: 0.5,
      resetsAt: 100,
      unifiedWindows: { seven_day: { utilization: 0.4, resetsAt: 200 } },
    })
    expect(events).toEqual([
      expect.objectContaining({
        window: "seven_day",
        utilization: 0.5,
        resetsAt: 100,
      }),
    ])
  })

  test("each window of unifiedWindows gives a sample", () => {
    const events = sample({
      status: "allowed",
      unifiedWindows: {
        five_hour: { utilization: 0.1, resetsAt: 10, status: "allowed" },
        seven_day: { utilization: 0.2, resetsAt: 20, status: "allowed" },
      },
    })
    expect(events.map((e) => [e.window, e.utilization, e.resetsAt])).toEqual([
      ["five_hour", 0.1, 10],
      ["seven_day", 0.2, 20],
    ])
  })

  test("no value gives a sample with no utilization", () => {
    expect(sample({ status: "allowed" })).toEqual([
      expect.objectContaining({ window: null, utilization: null }),
    ])
  })
})

// The per-step cost splits the real cost of a query by token weight. This
// test checks the weights against the recorded costs: one price per token
// times the weights must give the costUSD of each recorded model.
describe("cost weights", () => {
  test("one unit price explains the cost of every recording", () => {
    const units: number[] = []
    for (const names of recordings) {
      for (const message of names.flatMap(load)) {
        if (message.type !== "result") continue
        for (const usage of Object.values(message.modelUsage)) {
          if (usage.costUSD === 0) continue
          // The SDK prices a write with no stated lifetime at the 5-minute rate.
          const oneHour = usage.cacheCreationEphemeral1hInputTokens ?? 0
          const weight = costWeight({
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cacheReadTokens: usage.cacheReadInputTokens,
            cacheWrite5mTokens: usage.cacheCreationInputTokens - oneHour,
            cacheWrite1hTokens: oneHour,
          })
          units.push(usage.costUSD / weight)
        }
      }
    }
    expect(units.length).toBeGreaterThan(10)
    for (const unit of units) expect(unit).toBeCloseTo(units[0] ?? 0, 15)
  })
})
