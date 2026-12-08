import { describe, expect, test } from "bun:test"

import { changedPicks, pickCountLine, retryChoices } from "./model-pick-view"

const sonnet = "claude-sonnet-5-5"
const opus = "claude-opus-5-5"
const fable = "claude-fable-5-2"
const models = [sonnet, opus, fable]
const efforts = ["low", "medium", "high", "xhigh", "max"] as const

const line = (c: { model: string; effort: string; note: string | null }) =>
  `${c.model.split("-")[1]} ${c.effort}${c.note === null ? "" : ` (${c.note})`}`

describe("retryChoices", () => {
  // A retry menu that loses the order or the marks sends the owner to the
  // wrong model.
  test("lists each model weakest first and marks the failed attempt and the step-up", () => {
    const choices = retryChoices(
      models,
      efforts,
      { model: sonnet, effort: "medium" },
      { model: opus, effort: "medium" },
    )
    expect(choices.map(line)).toEqual([
      "sonnet medium (as attempt)",
      "sonnet high",
      "opus medium (one step up)",
      "opus high",
      "fable medium",
      "fable high",
    ])
  })

  test("at max on the strongest model nothing is a step up", () => {
    const choices = retryChoices(
      models,
      efforts,
      { model: fable, effort: "max" },
      { model: fable, effort: "max" },
    )
    // Past max there is no step up, so the menu marks the same pick as the
    // failed attempt.
    expect(choices.map(line)).toEqual([
      "sonnet max",
      "opus max",
      "fable max (as attempt)",
    ])
  })
})

describe("pickCountLine", () => {
  test("counts the picks per model, the weakest first", () => {
    expect(
      pickCountLine(models, [
        { model: opus, effort: "high" },
        { model: sonnet, effort: "low" },
        { model: opus, effort: "medium" },
        { model: sonnet, effort: "low" },
      ]),
    ).toBe("2 on Sonnet, 2 on Opus")
    expect(pickCountLine(models, [])).toBeNull()
  })
})

describe("changedPicks", () => {
  // An approval that sends an unchanged or a left-out pick would override
  // the router for no reason.
  test("sends only the changed picks of kept tickets", () => {
    const pinned = new Map([
      [1, { model: sonnet, effort: "low" as const }],
      [2, { model: opus, effort: "high" as const }],
      [3, { model: opus, effort: "high" as const }],
    ])
    const chosen = new Map([
      [1, { model: sonnet, effort: "low" as const }],
      [2, { model: fable, effort: "high" as const }],
      [3, { model: fable, effort: "high" as const }],
    ])
    expect(changedPicks(pinned, chosen, [1, 2])).toEqual({
      "2": { model: fable, effort: "high" },
    })
    expect(changedPicks(pinned, pinned, [1, 2, 3])).toBeNull()
  })
})
