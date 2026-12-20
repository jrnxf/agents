import { expect, test } from "bun:test"

import { filterSkills } from "./run-pick"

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
