// The bug: a ticket retry preselects a weaker model than the failed attempt,
// or stops at the strongest model with the same effort, so the retry does
// the same work again (model pick spec 7).

import { expect, test } from "bun:test"

import { stepUp } from "./step-up"

import type { Agent } from "../define"

// Written out of price order on purpose: the order comes from the prices.
const agent = {
  id: "builder",
  model: "claude-opus-5-5",
  workspace: { models: ["claude-fable-5-2", "claude-sonnet-5-5"] },
} as unknown as Agent

test("a retry steps up by price, then by effort at the strongest model, and stops at max", () => {
  expect(stepUp(agent, "claude-sonnet-5-5", "medium")).toEqual({
    model: "claude-opus-5-5",
    effort: "medium",
  })
  expect(stepUp(agent, "opus", "low")).toEqual({
    model: "claude-fable-5-2",
    effort: "low",
  })
  expect(stepUp(agent, "claude-fable-5-2", "high")).toEqual({
    model: "claude-fable-5-2",
    effort: "xhigh",
  })
  expect(stepUp(agent, "claude-fable-5-2", "max")).toEqual({
    model: "claude-fable-5-2",
    effort: "max",
  })
})
