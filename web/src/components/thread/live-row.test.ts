import {
  initialThreadLog,
  reduceThreadLog,
  threadTurns,
  type LiveRow,
  type ThreadLog,
} from "@jrnxf/agents/chat/client"
import { expect, test } from "bun:test"

import { GIVE_WAY_MS, holdLive, type LiveHold } from "./live-hold"
import { liveWant, sameWords } from "./live-want"
import { REVEAL_MS } from "@/components/chat/live-timing"

// The bug: a fast call right after a text never showed in the live row. The
// row said "Thinking" when the call opened, and held it 600ms, so a call
// whose input came in that hold and that ran for less than the rest of it
// was lost: the Read after a text in a real turn of seven calls, in 3 of 3
// runs. A wait with no row after the text moved the lost inputs to 1.3s to
// 2.7s after the open, as the 1s clock of the thread view sets when the
// wait ends. So this plays the turn through the view model, the want of
// the row and the hold rule, at each event, clock tick and timer, as the
// view does, for each input time, run length and clock phase.

type Body = { type: string } & Record<string, unknown>
type Event = { at: number; body: Body } | { at: number; delta: string }

const tokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

/**
 * A thought, a text of `textMs`, a Read that opens 3ms after the text ends,
 * gets its input `inputMs` after its open and runs `runMs`, then a thought
 * and the end of the turn.
 */
function turn(textMs: number, inputMs: number, runMs: number) {
  const said = 300 + textMs
  const open = said + 3
  const input = open + inputMs
  const end = input + runMs
  const events: Event[] = [
    { at: 0, body: { type: "user.message", text: "Look at it" } },
    {
      at: 0,
      body: {
        type: "run.start",
        model: "claude-opus-5-5",
        tools: ["Read"],
        sessionId: "s",
        resumed: false,
      },
    },
    { at: 0, body: { type: "step.start", step: 1, kind: "thinking" } },
    {
      at: 300,
      body: {
        type: "step.end",
        step: 1,
        kind: "thinking",
        status: "done",
        durationMs: 300,
      },
    },
    { at: 300, body: { type: "step.start", step: 2, kind: "text" } },
    { at: 300, delta: "I read the file now." },
    {
      at: said,
      body: {
        type: "step.end",
        step: 2,
        kind: "text",
        status: "done",
        durationMs: textMs,
        text: "I read the file now.",
      },
    },
    {
      at: open,
      body: {
        type: "step.start",
        step: 3,
        kind: "tool",
        toolName: "Read",
        toolUseId: "t3",
      },
    },
    {
      at: input,
      body: {
        type: "tool.input",
        step: 3,
        toolName: "Read",
        toolUseId: "t3",
        input: { file_path: "src/a.ts" },
      },
    },
    {
      at: end,
      body: {
        type: "tool.result",
        step: 3,
        toolUseId: "t3",
        isError: false,
        output: "ok",
      },
    },
    {
      at: end,
      body: {
        type: "step.end",
        step: 3,
        kind: "tool",
        status: "done",
        durationMs: runMs,
      },
    },
    { at: end + 3, body: { type: "step.start", step: 4, kind: "thinking" } },
    {
      at: end + 2000,
      body: {
        type: "step.end",
        step: 4,
        kind: "thinking",
        status: "done",
        durationMs: 1997,
      },
    },
    {
      at: end + 2030,
      body: {
        type: "result",
        status: "success",
        subtype: "success",
        stopReason: null,
        terminalReason: null,
        totalCostUsd: null,
        costIsEstimate: true,
        usage: tokens,
        text: null,
        structuredOutput: null,
        errors: [],
      },
    },
  ]
  return { events, said, last: end + 2030 }
}

function apply(log: ThreadLog, event: Event, seq: number): ThreadLog {
  if ("delta" in event) {
    return reduceThreadLog(log, {
      type: "frame",
      frame: { type: "delta", kind: "text", step: 2, text: event.delta },
    })
  }
  const body: Body = { ...event.body, seq, loggedAt: event.at, turnId: "a" }
  return reduceThreadLog(log, {
    type: "frame",
    frame: { type: "event", cursor: `log:${seq}`, event: body },
  })
}

/**
 * What the row draws over time: each change, with its time. The view draws
 * again on each event, on each tick of its 1s clock (at `phase` in each
 * second), and when the timer of the hold wakes, 1ms past its edge.
 */
function play(textMs: number, inputMs: number, runMs: number, phase: number) {
  const { events, said, last } = turn(textMs, inputMs, runMs)
  let log = initialThreadLog()
  let clock = 0
  let prev: LiveHold<LiveRow | null> | null = null
  let wake: number | null = null
  let index = 0
  let tick = phase
  const drawn: { at: number; label: string }[] = []
  for (let at = 0; at <= last + 1000;) {
    while (index < events.length && (events[index]?.at ?? Infinity) <= at) {
      const event = events[index]
      index += 1
      if (event !== undefined) log = apply(log, event, index)
    }
    if (at >= tick) {
      clock = at
      tick += 1000
    }
    const view = threadTurns({ log, now: clock }).at(-1)
    if (view === undefined) throw new Error("no turn")
    const want = liveWant(view)
    const {
      state,
      wakeAt,
    }: { state: LiveHold<LiveRow | null>; wakeAt: number | null } = holdLive(
      prev,
      want,
      at,
      sameWords,
    )
    prev = state
    wake = wakeAt === null ? null : wakeAt + 1
    const { shown } = state
    const label =
      shown.kind === "label" && shown.value !== null
        ? `${shown.value.verb} ${shown.value.argument}`.trim()
        : shown.kind
    if (drawn.at(-1)?.label !== label) drawn.push({ at, label })
    at = Math.min(events[index]?.at ?? Infinity, tick, wake ?? Infinity)
  }
  return { drawn, said }
}

// Value: the model, the want of the row and the hold rule each have tests,
// but the call is lost only by how they meet: the clock of the model, the
// wait after a text, and the holds. One timing passed while the band of
// lost calls only moved, so this sweeps the input time and the clock phase.
test("a call that lasts its reveal always shows, and the row does not leave in the wait after a text", () => {
  const lost: string[] = []
  const short: string[] = []
  const left: string[] = []
  for (const textMs of [277, 2000]) {
    for (const runMs of [33, 97, 196, 354]) {
      for (let inputMs = 100; inputMs <= 3000; inputMs += 25) {
        for (let phase = 0; phase < 1000; phase += 100) {
          const { drawn, said } = play(textMs, inputMs, runMs, phase)
          const name = `text ${textMs}ms, input ${inputMs}ms, run ${runMs}ms, phase ${phase}ms`
          const read = drawn.some(({ label }) => label.startsWith("Read"))
          if (inputMs + runMs > REVEAL_MS && !read) lost.push(name)
          // No label shows for less than one fixation.
          for (const [i, { at, label }] of drawn.entries()) {
            const after = drawn[i + 1]
            if (label === "blank" || label === "end" || after === undefined) {
              continue
            }
            if (after.at - at < GIVE_WAY_MS) short.push(`${name}: ${label}`)
          }
          // The row does not go empty from the end of the text to the end of
          // the turn.
          if (drawn.some(({ at, label }) => at >= said && label === "blank")) {
            left.push(name)
          }
        }
      }
    }
  }
  expect(lost).toEqual([])
  expect(short).toEqual([])
  expect(left).toEqual([])
})
