// The mapper with the parts of agents: its price table (budget/prices) and
// the outcome of a run that the runner reads from the mapped result. The
// mapper itself has its tests in chat/server/mapper.test.ts.

import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { costWeight } from "../budget/prices"
import { causeOf, failureClass, runFailureFacts } from "../runs/failure-cause"
import { createEventMapper, initialMapperState } from "./map-events"
import { streamOutcome } from "./runner"

import type { SDKMessage, TerminalReason } from "@anthropic-ai/claude-agent-sdk"
import type { PlatformEvent, ResultEvent } from "@jrnxf/agents/chat/protocol"

const fixtureDir = join(import.meta.dir, "..", "..", "tests", "fixtures", "sdk")

function load(name: string): SDKMessage[] {
  return readFileSync(join(fixtureDir, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as SDKMessage)
}

function finalResult(events: PlatformEvent[]): ResultEvent {
  const last = events.filter((e) => e.type === "result").at(-1)
  if (last?.type !== "result") throw new Error("no result event")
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
