import { describe, expect, test } from "bun:test"

import { slashRule } from "./slash"

// Bug: "a message /clear wipes the session of the run" (interactive session
// spec 9). `claude` runs a leading `/name` as a command, and /clear starts a
// new session.
describe("the slash rule", () => {
  const skills = new Set(["marker", "clear"])

  test.each([
    ["/marker do it", "/marker do it"],
    ["/clear", " /clear"],
    ["/compact now", " /compact now"],
    ["/nosuch do it", " /nosuch do it"],
    // A skill with the name of a built-in command runs the built-in one.
    ["/clear the cache", " /clear the cache"],
    ["\n/clear", " /clear"],
    [" /clear", " /clear"],
    ["Run /clear", "Run /clear"],
  ])("sends %j as %j", (text, sent) => {
    expect(slashRule(text, skills)).toBe(sent)
  })
})
