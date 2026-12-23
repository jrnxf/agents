import { expect, test } from "bun:test"

import { noTokens } from "../drivers/codex/map"
import { recordingSink } from "../drivers/contract"
import { stoppedResult } from "../queue/types"
import { redactedSink } from "./redact"
import { makeTokenRegistry } from "./registry"

import type { DeltaEvent, ResultEvent } from "@jrnxf/agents/chat/protocol"

const success: ResultEvent = {
  type: "result",
  status: "success",
  subtype: "success",
  stopReason: null,
  terminalReason: null,
  totalCostUsd: null,
  costIsEstimate: true,
  usage: noTokens(),
  text: null,
  structuredOutput: null,
  errors: [],
}

// Bug: an agent writes the token of its thread, its driver sends it in two
// live deltas, and each client gets the whole token, as neither delta holds
// all of it to redact. A tail that the sink holds back must still reach the
// client, after a stop as after the end of the step.
test.each([
  ["a text, cut by a stop", "text.delta"],
  ["a command, up to its input", "command.delta"],
] as const)(
  "a token in two live deltas of %s never reaches a client",
  async (_, type) => {
    const registry = makeTokenRegistry()
    const token = registry.issue("thread-a")
    const record = recordingSink()
    const sink = redactedSink(record.sink, {
      urls: { thread: "", pr: "", chat: "" },
      token,
      redact: registry.redact,
    })
    const parts = [
      `curl -H 'Bearer ${token.slice(0, 20)}`,
      `${token.slice(20)}' x`,
    ]
    let at = 0
    for (const text of parts) {
      const delta: DeltaEvent =
        type === "text.delta"
          ? { type, step: 1, text, stored: false }
          : { type, step: 1, toolUseId: "u1", at, text, stored: false }
      sink.live("turn-1", delta)
      at += text.length
    }
    if (type === "command.delta") {
      sink.event("turn-1", {
        type: "tool.input",
        step: 1,
        toolUseId: "u1",
        toolName: "Bash",
        input: {},
      })
    }
    // The result of a stop, as each driver ends a stopped turn.
    sink.ended("turn-1", { result: stoppedResult(success) })
    // What a client shows: the texts joined, and a command delta only where
    // its offset meets the text so far.
    let shown = ""
    for (const call of record.calls) {
      if (call.kind !== "live") continue
      const delta = call.delta
      if (delta.type === "command.delta" && delta.at !== shown.length) continue
      shown += "text" in delta ? delta.text : ""
    }
    expect(shown).toBe("curl -H 'Bearer [redacted]' x")
  },
)

// Bug: an ACP tool output that changes sends a cut, and the sink held back
// the last word of it. That tail went out later with the cut flag too, so
// each client replaced the whole output with the last word.
test("the held tail of a cut tool output adds to it", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token: registry.issue("thread-a"),
    redact: registry.redact,
  })
  const output = (text: string, cut?: true): DeltaEvent => ({
    type: "tool.output",
    step: 1,
    toolUseId: "u1",
    text,
    ...(cut ? { cut } : {}),
    stored: false,
  })
  sink.live("turn-1", output("old output"))
  sink.live("turn-1", output("new output abc", true))
  sink.ended("turn-1", { result: stoppedResult(success) })
  // What a client shows: a cut replaces the output, other parts add to it.
  let shown = ""
  for (const call of record.calls) {
    if (call.kind !== "live" || call.delta.type !== "tool.output") continue
    shown = call.delta.cut === true ? call.delta.text : shown + call.delta.text
  }
  expect(shown).toBe("new output abc")
})

// Bug: a background task named the token of its thread in its command, and
// the task list of the summary sent it to each client (review of PR 600).
test("a task description that holds the token reaches no client", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
    redact: registry.redact,
  })
  const description = `curl -H 'Bearer ${token}' x`
  sink.tasks([{ id: "t1", kind: "shell", description, startedAt: 0 }])
  expect(record.calls.map((c) => c.kind)).toEqual(["tasks"])
  expect(JSON.stringify(record.calls)).not.toContain(token)
})
