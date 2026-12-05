import { expect, test } from "bun:test"

import { toolOutputFormat } from "./tool-output"

// Bug: an old run of a deleted tool (`shell.run`, `fs.edit`) shows its
// command and its diff as plain text, because the agent no longer has the
// tool that stated the format.
test("an old step of a deleted tool keeps its terminal or diff block", () => {
  expect(toolOutputFormat(undefined, "mcp__shell__run")).toBe("terminal")
  expect(toolOutputFormat(undefined, "mcp__fs__edit")).toBe("diff")
  expect(toolOutputFormat(undefined, "mcp__fs__write")).toBe("diff")
  expect(toolOutputFormat(undefined, "mcp__fs__read")).toBe("text")
  expect(toolOutputFormat(undefined, "Bash")).toBe("terminal")
})
