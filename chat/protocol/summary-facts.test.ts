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
