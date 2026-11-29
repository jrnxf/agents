import { describe, expect, test } from "bun:test"
import { z } from "zod"

import {
  InvalidRunMoveError,
  allowedMoves,
  canMove,
  deriveResult,
  isLiveState,
  isTerminalState,
  runStates,
  transition,
  type RunState,
} from "./lifecycle"

// The moves of spec 5.3, 5.7 and 5.8 as a list. The test keeps its own copy,
// so a change of the table in lifecycle.ts must also change this list.
const allowed: readonly (readonly [RunState, RunState])[] = [
  ["queued", "running"],
  ["queued", "cancelled"],
  ["running", "waiting"],
  ["running", "succeeded"],
  ["running", "failed"],
  ["running", "cancelled"],
  ["waiting", "running"],
  ["waiting", "cancelled"],
]

const failure = { message: "The tool failed.", step: 3 }

function detailFor(to: RunState) {
  return to === "failed" ? { failure } : {}
}

describe("run states", () => {
  test("has the six states of spec 5.3", () => {
    expect([...runStates].sort()).toEqual([
      "cancelled",
      "failed",
      "queued",
      "running",
      "succeeded",
      "waiting",
    ])
  })

  test("splits them into live and terminal", () => {
    expect(runStates.filter(isLiveState).sort()).toEqual([
      "queued",
      "running",
      "waiting",
    ])
    expect(runStates.filter(isTerminalState).sort()).toEqual([
      "cancelled",
      "failed",
      "succeeded",
    ])
  })
})

describe("transition over every pair of states", () => {
  for (const from of runStates) {
    for (const to of runStates) {
      const isAllowed = allowed.some(([a, b]) => a === from && b === to)
      if (isAllowed) {
        test(`${from} -> ${to} is allowed`, () => {
          expect(canMove(from, to)).toBe(true)
          const result = transition(from, to, detailFor(to))
          expect(result.state).toBe(to)
        })
      } else {
        test(`${from} -> ${to} throws`, () => {
          expect(canMove(from, to)).toBe(false)
          expect(() => transition(from, to, detailFor(to))).toThrow(
            InvalidRunMoveError
          )
        })
      }
    }
  }

  test("allowedMoves lists exactly the allowed pairs", () => {
    const listed = runStates.flatMap((from) =>
      allowedMoves[from].map((to) => `${from}>${to}`)
    )
    expect(listed.sort()).toEqual(allowed.map(([a, b]) => `${a}>${b}`).sort())
  })

  test("the error names both states", () => {
    try {
      transition("succeeded", "running")
      throw new Error("did not throw")
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidRunMoveError)
      const message = (error as Error).message
      expect(message).toContain("succeeded")
      expect(message).toContain("running")
      expect(message).toContain("final")
    }
  })

  test("no terminal state has a move out", () => {
    for (const state of runStates.filter(isTerminalState)) {
      expect(allowedMoves[state]).toEqual([])
    }
  })
})

describe("a failed run names its failed step", () => {
  test("keeps the step and the message", () => {
    const result = transition("running", "failed", { failure })
    expect(result.failure).toEqual(failure)
  })

  test("accepts null for a run that failed before its first step", () => {
    const result = transition("running", "failed", {
      failure: { message: "The run could not start.", step: null },
    })
    expect(result.failure?.step).toBeNull()
  })

  test("throws with no failure", () => {
    expect(() => transition("running", "failed")).toThrow(/failed step/)
  })

  test("throws with an empty message", () => {
    expect(() =>
      transition("running", "failed", { failure: { message: " ", step: 1 } })
    ).toThrow(/message/)
  })

  test("throws with a step that is not a positive whole number", () => {
    for (const step of [0, -1, 1.5, Number.NaN]) {
      expect(() =>
        transition("running", "failed", { failure: { message: "x", step } })
      ).toThrow(/step/)
    }
  })

  test("throws when a failure comes with another state", () => {
    expect(() => transition("running", "succeeded", { failure })).toThrow(
      /Only a failed run/
    )
  })

  test("other moves carry no failure", () => {
    expect(transition("queued", "running").failure).toBeNull()
  })
})

describe("deriveResult", () => {
  test("takes the sentence and the fold label from structured output", () => {
    expect(
      deriveResult({
        structuredOutput: {
          sentence: "Digest sent, 4 items",
          foldLabel: "digest sent",
        },
        text: "ignored",
      })
    ).toEqual({
      sentence: "Digest sent, 4 items",
      foldLabel: "digest sent",
      source: "structured",
    })
  })

  test("the fold label is optional", () => {
    expect(
      deriveResult({ structuredOutput: { sentence: "Done" }, text: null })
    ).toEqual({ sentence: "Done", foldLabel: null, source: "structured" })
  })

  test("an unparsable structured output falls back to the first line of the text", () => {
    expect(
      deriveResult({
        structuredOutput: { sentence: 5 },
        text: "\n  Sent the mail.  \nMore detail follows.",
      })
    ).toEqual({ sentence: "Sent the mail.", foldLabel: null, source: "text" })
  })

  test("an empty sentence does not parse", () => {
    expect(
      deriveResult({ structuredOutput: { sentence: "  " }, text: "Text" })
        .source
    ).toBe("text")
  })

  test("with no structured output it uses the text", () => {
    expect(deriveResult({ structuredOutput: null, text: "All good." })).toEqual(
      { sentence: "All good.", foldLabel: null, source: "text" }
    )
  })

  test("cuts a long first line", () => {
    const result = deriveResult({
      structuredOutput: null,
      text: "a".repeat(500),
    })
    expect(result.sentence?.length).toBeLessThanOrEqual(200)
    expect(result.sentence?.endsWith("...")).toBe(true)
  })

  test("with no text it uses the failure message", () => {
    expect(
      deriveResult({
        structuredOutput: null,
        text: null,
        failureMessage: "The run ended with error_max_turns.",
      })
    ).toEqual({
      sentence: "The run ended with error_max_turns.",
      foldLabel: null,
      source: "failure",
    })
  })

  test("a failed run shows its failure before its text", () => {
    expect(
      deriveResult({
        structuredOutput: null,
        text: "I tried.",
        failureMessage: "Tool failed.",
      }).source
    ).toBe("failure")
  })

  test("with nothing to show it returns no sentence", () => {
    expect(deriveResult({ structuredOutput: null, text: null })).toEqual({
      sentence: null,
      foldLabel: null,
      source: "none",
    })
  })

  test("uses the schema of the agent when one is given", () => {
    const schema = z.object({
      sentence: z.string().startsWith("OK"),
      foldLabel: z.string().optional(),
    })
    expect(
      deriveResult({
        structuredOutput: { sentence: "Not ok" },
        text: "fallback",
        schema,
      }).source
    ).toBe("text")
    expect(
      deriveResult({
        structuredOutput: { sentence: "OK, 2 items" },
        text: null,
        schema,
      }).sentence
    ).toBe("OK, 2 items")
  })
})
