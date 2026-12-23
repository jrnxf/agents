import {
  initialRunView,
  RESULT_TOOL,
  type RunView,
  type StreamStep,
} from "@jrnxf/agents/chat/client"
import { describe, expect, test } from "bun:test"

import { liveThinking } from "./end-hold"
import { runTurns } from "@/api/transcript"

import type { ApiRun } from "@platform/http/api-types"

function step(n: number, over: Partial<StreamStep>): StreamStep {
  return {
    step: n,
    kind: "tool",
    status: "done",
    toolName: null,
    toolUseId: `toolu_${n}`,
    parentToolUseId: null,
    text: "",
    input: null,
    partialCommand: null,
    commandShownAt: null,
    output: null,
    format: null,
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt: null,
    turn: null,
    openedAt: null,
    inputAt: null,
    callStartedAt: null,
    resultAt: null,
    usageAt: null,
    durationMs: null,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    ranMs: 0,
    reused: false,
    ...over,
  }
}

const run = { state: "running", resultSentence: null } as ApiRun

/** "Thinking" at a moment of the run: `open` is the step that streams. */
function thinkingAt(steps: StreamStep[], open: number | null): boolean {
  const view: RunView = {
    ...initialRunView(),
    state: "running",
    startedAt: 0,
    steps,
    openStep: open,
  }
  const turns = runTurns({ run, view, now: 20_000 })
  return liveThinking({ view, turns, state: "running" }).thinking
}

const bash = step(1, {
  toolName: "Bash",
  turn: 1,
  startedAt: 0,
  openedAt: 0,
  resultAt: 1_000,
  durationMs: 1_000,
})

function result(status: StreamStep["status"], turn: number): StreamStep {
  return step(3, {
    toolName: RESULT_TOOL,
    turn,
    status,
    startedAt: 3_000,
    openedAt: 3_000,
    resultAt: status === "running" ? null : 4_500,
    durationMs: status === "running" ? null : 1_500,
  })
}

describe("thinking at the end of a run", () => {
  test("a text reply, then a slow result call, never shows Thinking", () => {
    // Seen in a replay: "Thinking" showed for 750ms beside the finished
    // reply while the result call ran.
    const text = step(2, {
      kind: "text",
      toolName: null,
      toolUseId: null,
      turn: 2,
      text: "Done: the change is in.",
      startedAt: 2_000,
      openedAt: 2_000,
      durationMs: 500,
    })
    // Seen in a replay too: 900ms between the text and the result call
    // showed "Thinking" for 133ms beside the reply.
    expect(thinkingAt([bash, text], null)).toBe(false)
    expect(thinkingAt([bash, text, result("running", 2)], 3)).toBe(false)
    expect(thinkingAt([bash, text, result("done", 2)], null)).toBe(false)
    // A failed result call gave no result, so the model works on.
    expect(thinkingAt([bash, text, result("error", 2)], null)).toBe(true)
  })

  test("with no reply text, the result call is thinking until the end", () => {
    // The result sentence of the run row is the reply then, so "Thinking"
    // leaves in the draw that the reply shows.
    expect(thinkingAt([bash, result("running", 2)], 3)).toBe(true)
    expect(thinkingAt([bash, result("done", 2)], null)).toBe(true)
  })
})

test("a thought after a reply text shows Thinking, and an empty text step at the end does not", () => {
  // Seen in a replay of a Codex run: the thought joined the turn of the
  // reply, so "Thinking" showed only for the 137ms after it ended.
  const said = step(1, {
    kind: "text",
    toolName: null,
    toolUseId: null,
    turn: 1,
    text: "The page answered: `HTTP/2 200`",
    startedAt: 0,
    openedAt: 0,
    durationMs: 150,
  })
  const thought = step(2, {
    kind: "thinking",
    toolName: null,
    toolUseId: null,
    turn: 1,
    status: "running",
    startedAt: 2_000,
    openedAt: 2_000,
  })
  expect(thinkingAt([said, thought], 2)).toBe(true)
  // The same run ends with a text step that has no text and a turn of its
  // own: "Thinking" showed for 17ms to 83ms beside the reply.
  const empty = step(2, {
    kind: "text",
    toolName: null,
    toolUseId: null,
    turn: 2,
    startedAt: 200,
    openedAt: 200,
    durationMs: 44,
  })
  expect(thinkingAt([said, empty], null)).toBe(false)
})
