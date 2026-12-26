// The summary facts of a log (thread protocol issue 10).
import { expect, test } from "bun:test"

import { summaryFactsOf, type Entry } from "."

// Bug: a later cancel with no cause kept the cause of an earlier cancel of
// the same turn, so the row named a stop that the last cancel did not have.
test("a later cancel with no cause keeps the cause of an earlier one", () => {
  const turn = "turn-1"
  const entries: Entry[] = [
    { seq: 1, at: 1_000, event: { type: "user.message", text: "a" } },
    {
      seq: 2,
      at: 2_000,
      turn,
      event: { type: "run.cancel", from: "running", step: null, cause: "stop" },
    },
    {
      seq: 3,
      at: 3_000,
      turn,
      event: { type: "run.cancel", from: "running", step: null },
    },
    {
      seq: 4,
      at: 4_000,
      turn,
      event: {
        type: "result",
        status: "error",
        subtype: "error_during_execution",
      },
    },
  ]
  const { lastResult } = summaryFactsOf(entries)
  expect(lastResult).toMatchObject({ turn, cancelled: true, at: 4_000 })
  expect(lastResult).not.toHaveProperty("cause")
})

// Thread protocol issue 16 asked for a sum of `result.totalCostUsd`, but it
// is a running total of the session, so the sum counts each cost again.
test("the spend sums the cost of each query, not the running total", () => {
  // Three queries of $1: the running totals are $1, $2 and $3, and a sum of
  // them would say $6. A call of a subagent, a text and the call of a
  // question card are no steps, as in the folds of the turns.
  const events: Entry["event"][] = [
    { type: "step.start", step: 1, kind: "thinking" },
    {
      type: "step.end",
      step: 1,
      kind: "thinking",
      status: "done",
      durationMs: 1,
      text: "Plan",
    },
    {
      type: "step.start",
      step: 2,
      kind: "tool",
      toolName: "Bash",
      toolUseId: "t1",
    },
    {
      type: "step.start",
      step: 3,
      kind: "tool",
      toolName: "Bash",
      toolUseId: "t2",
      parentToolUseId: "t1",
    },
    { type: "step.start", step: 4, kind: "text" },
    {
      type: "step.start",
      step: 5,
      kind: "tool",
      toolName: "AskUserQuestion",
      toolUseId: "q1",
    },
    {
      type: "question",
      id: "q",
      step: 5,
      toolUseId: "q1",
      questions: [],
      state: "pending",
    },
    ...[1, 2, 3].map((total) => ({
      type: "cost" as const,
      queryCostUsd: 1,
      totalCostUsd: total,
      steps: [],
      estimate: true as const,
    })),
  ]
  const entries = events.map((event, i) => ({ seq: i + 1, at: i, event }))
  expect(summaryFactsOf(entries).spent).toEqual({ usd: 3, steps: 2 })
  expect(summaryFactsOf([]).spent).toEqual({ usd: null, steps: 0 })
})
