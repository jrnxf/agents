import { expect, test } from "bun:test"

import { memoryStorage } from "./threads"
import { trustMarks } from "./trust"

// The risk: the hooks of a repository run on the first turn of a folder
// that the owner never trusted, or a folder inside a trusted one asks again.
test("a thread starts in a folder the owner never trusted", () => {
  const marks = trustMarks(memoryStorage())
  expect(marks.needsTrust("/home/user/code/app")).toBe(true)

  marks.trust("/home/user/code/")
  expect(marks.needsTrust("/home/user/code")).toBe(false)
  expect(marks.needsTrust("/home/user/code/app")).toBe(false)
  // A sibling with the same start of its name is not inside.
  expect(marks.needsTrust("/home/user/codex")).toBe(true)
  expect(marks.needsTrust("/home/user")).toBe(true)
  // A `..` that leaves the trusted folder is not inside it.
  expect(marks.needsTrust("/home/user/code/../secrets")).toBe(true)
  expect(marks.needsTrust("/home/user/code/app/../web")).toBe(false)
})
