// The fake driver keeps the driver contract. See ./contract.ts.
import { driverContract, type DriverScenario } from "./contract"
import { makeFakeDriver, type FakeStep, type FakeTurn } from "./fake"

import type { ResultEvent } from "@jrnxf/agents/chat/protocol"

const success: ResultEvent = {
  type: "result",
  status: "success",
  subtype: "success",
  stopReason: "end_turn",
  terminalReason: "completed",
  totalCostUsd: null,
  costIsEstimate: true,
  usage: {
    inputTokens: 1,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    thinkingTokens: 0,
  },
  text: "Hi.",
  structuredOutput: null,
  errors: [],
}

const sessionId = "00000000-0000-4000-8000-000000000001"

const answer = (resumed: boolean): FakeStep[] => [
  { kind: "saved", data: { session: sessionId } },
  {
    kind: "event",
    event: {
      type: "run.start",
      model: "fake",
      tools: [],
      sessionId,
      resumed,
    },
  },
  { kind: "event", event: { type: "step.start", step: 1, kind: "text" } },
  {
    kind: "live",
    delta: { type: "text.delta", step: 1, text: "Hi.", stored: false },
  },
  {
    kind: "event",
    event: {
      type: "step.end",
      step: 1,
      kind: "text",
      status: "done",
      durationMs: 0,
      text: "Hi.",
    },
  },
]

const toolHeld: FakeStep[] = [
  { kind: "saved", data: { session: sessionId } },
  {
    kind: "event",
    event: {
      type: "step.start",
      step: 1,
      kind: "tool",
      toolName: "Read",
      toolUseId: "t1",
    },
  },
  {
    kind: "event",
    event: {
      type: "tool.input",
      step: 1,
      toolName: "Read",
      toolUseId: "t1",
      input: {},
    },
  },
  { kind: "hold" },
  {
    kind: "event",
    event: {
      type: "tool.result",
      step: 1,
      toolUseId: "t1",
      isError: false,
      output: "ok",
    },
  },
  {
    kind: "event",
    event: {
      type: "step.end",
      step: 1,
      kind: "tool",
      status: "done",
      durationMs: 0,
    },
  },
]

const approvalHeld: FakeStep[] = toolHeld.map((step) =>
  step.kind === "hold"
    ? {
        kind: "approval",
        request: {
          step: 1,
          toolName: "Read",
          toolUseId: "t1",
          input: {},
          reason: null,
          question: "Claude wants to use Read.",
          effect: "",
          fields: [],
          body: null,
          calls: 1,
        },
      }
    : step,
)

const scripts: Record<DriverScenario, FakeTurn> = {
  answer: { steps: answer(false), result: success },
  "tool-held": { steps: toolHeld, result: success },
  silent: { steps: [{ kind: "hold" }], result: success },
  resume: { steps: answer(true), result: success },
  approval: { steps: approvalHeld, result: success },
}

driverContract("the fake driver", (scenario, sink) => {
  const driver = makeFakeDriver({ sink, script: () => scripts[scenario] })
  return {
    driver,
    release: () => driver.release(),
    held: () => driver.held(),
    data: { session: sessionId },
  }
})
