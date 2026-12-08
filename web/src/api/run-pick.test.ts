import { describe, expect, test } from "bun:test"

import { filterSkills, modelLabel } from "./run-pick"

describe("modelLabel", () => {
  // The bug: a dated id shows its date as the version, "Opus 5.20260101".
  test.each([
    ["claude-opus-5-5", "Opus 5.5"],
    ["claude-haiku-4-5-20251001", "Haiku 4.5"],
    ["claude-opus-5-20260101", "Opus 5"],
    ["opus", "opus"],
  ])("%s shows as %s", (id, label) => {
    expect(modelLabel(id)).toBe(label)
  })
})

// The bug: "/tdd" then Enter picked the repository skill "write-tdd-notes",
// not the skill "shared:tdd" of the agent.
test("a skill of the agent starts with the query after its plugin name", () => {
  const skill = (name: string, source: "repository" | "agent") => ({
    name,
    description: "",
    source,
  })
  const skills = [
    skill("write-tdd-notes", "repository"),
    skill("shared:tdd", "agent"),
  ]
  expect(filterSkills(skills, "tdd").map((s) => s.name)).toEqual([
    "shared:tdd",
    "write-tdd-notes",
  ])
})
