// The risk: the slash menu opens where the agent runs no command (in the
// middle of a message, after a space, or in a path), and a pick there puts
// a dead `/name` in the text.
import { expect, test } from "bun:test"

import { slashQuery } from "./command-menu"

test("the slash menu opens only for a slash at the start of the draft", () => {
  expect(slashQuery("/")).toBe("")
  expect(slashQuery("/re")).toBe("re")
  expect(slashQuery("/docs:check")).toBe("docs:check")
  for (const before of ["hello /re", " /re", "/review x", "/a/b", "￼/re"]) {
    expect(slashQuery(before)).toBeNull()
  }
})
