// The risk: a file pick puts a path in the text that the agent reads as two
// words, or reads a folder as a file.
import { expect, test } from "bun:test"

import { fileText } from "./file-menu"

test("a file pick puts one path in the text", () => {
  expect(fileText({ path: "runner/queue/types.ts", kind: "file" })).toBe(
    "@runner/queue/types.ts ",
  )
  expect(fileText({ path: "docs/setup guide.md", kind: "file" })).toBe(
    '@"docs/setup guide.md" ',
  )
  expect(fileText({ path: "runner/queue", kind: "folder" })).toBe(
    "@runner/queue/ ",
  )
})
