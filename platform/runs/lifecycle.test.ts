import { describe, expect, test } from "bun:test"
import { z } from "zod"

import {
  InvalidRunMoveError,
  canMove,
  deriveResult,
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

describe("transition over every pair of states", () => {
  test.each(allowed)("%s -> %s is allowed", (from, to) => {
    expect(canMove(from, to)).toBe(true)
    expect(transition(from, to, detailFor(to)).state).toBe(to)
  })

  test("every other pair of states throws, and a final state has no move out", () => {
    const refused = runStates.flatMap((from) =>
      runStates
        .filter((to) => !allowed.some(([a, b]) => a === from && b === to))
        .map((to) => [from, to] as const)
    )
    // 36 pairs, 8 of them allowed.
    expect(refused).toHaveLength(28)
    for (const [from, to] of refused) {
      expect(canMove(from, to)).toBe(false)
      expect(() => transition(from, to, detailFor(to))).toThrow(
        InvalidRunMoveError
      )
    }
  })
})

describe("a failed run names its failed step", () => {
  test("keeps the step and the message, and accepts a null step for a run that failed before its first step", () => {
    const result = transition("running", "failed", { failure })
    expect(result.failure).toEqual(failure)
    const early = transition("running", "failed", {
      failure: { message: "The run could not start.", step: null },
    })
    expect(early.failure?.step).toBeNull()
  })

  test("throws with no failure", () => {
    expect(() => transition("running", "failed")).toThrow(/failed step/)
  })

  test("throws with an empty message or with a step that is not a positive whole number", () => {
    expect(() =>
      transition("running", "failed", { failure: { message: " ", step: 1 } })
    ).toThrow(/message/)
    for (const step of [0, -1, 1.5, Number.NaN]) {
      expect(() =>
        transition("running", "failed", { failure: { message: "x", step } })
      ).toThrow(/step/)
    }
  })

  test("throws when a failure comes with another state, and other moves carry no failure", () => {
    expect(() => transition("running", "succeeded", { failure })).toThrow(
      /Only a failed run/
    )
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
