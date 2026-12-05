import { describe, expect, test } from "bun:test"

import { escapedInput, slashRule } from "./slash"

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

// Bug: the rule changed and stored an input that the prompt of the agent puts
// in the middle of its text, such as a file path.
describe("the escape of a first input", () => {
  const skills = new Set(["marker"])
  const context = { now: new Date(0), runNumber: 1 }
  const chat = { prompt: ({ input }: { input: unknown }) => String(input) }
  const task = {
    prompt: ({ input }: { input: unknown }) => `Read ${String(input)}.`,
  }
  const ownSlash = { prompt: () => "/marker go" }

  test.each([
    ["a chat", chat, "/clear", " /clear"],
    ["a chat", chat, "/marker go", "/marker go"],
    ["a prompt with the input inside", task, "/srv/app.yml", "/srv/app.yml"],
    ["a prompt with its own slash", ownSlash, "/clear", "/clear"],
  ])("%s keeps %j as %j", (_name, agent, input, kept) => {
    expect(escapedInput(agent, { ...context, input }, skills)).toBe(kept)
  })
})
