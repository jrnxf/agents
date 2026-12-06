import { describe, expect, test } from "bun:test"

import { runNetwork } from "./repository-view"

// The bug: the start form says a run of an agent capped at `limited` gets
// `full`, so the owner thinks the sandbox reaches any host.
describe("runNetwork", () => {
  test("the cap of the agent wins when it is lower", () => {
    expect(runNetwork("full", "limited")).toEqual({
      level: "limited",
      capped: true,
    })
    expect(runNetwork("limited", "none")).toEqual({
      level: "none",
      capped: true,
    })
  })

  test("the repository level holds when the cap is the same or higher", () => {
    expect(runNetwork("limited", "limited")).toEqual({
      level: "limited",
      capped: false,
    })
    expect(runNetwork("none", "full")).toEqual({ level: "none", capped: false })
  })
})
