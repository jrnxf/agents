import { describe, expect, test } from "bun:test"

import { ToolError } from "../define"
import { findClosingKeyword, refuseClosingKeywords } from "./pr"

describe("the closing keyword check of pr.open", () => {
  // Bug: the model writes "fixes #12" for an unrelated issue, and the merge of
  // the pull request closes that issue (ticket loop spec 5.7).
  test("finds a keyword before an issue reference, and nothing else", () => {
    const found = [
      "Closes #12",
      "this fixes #3 for good",
      "Resolved: #7",
      "fix owner/repo#4",
      "CLOSED https://github.com/owner/repo/issues/9",
      "resolves https://github.com/owner/repo/pull/10",
    ]
    const clean = [
      "for #12",
      "see #12",
      "hotfix #3",
      "fix the parser",
      "Close the file before the rename",
      "fixing #5",
    ]
    expect(found.map(findClosingKeyword)).toEqual([
      "Closes #12",
      "fixes #3",
      "Resolved: #7",
      "fix owner/repo#4",
      "CLOSED https://github.com/owner/repo/issues/9",
      "resolves https://github.com/owner/repo/pull/10",
    ])
    expect(clean.map(findClosingKeyword)).toEqual(clean.map(() => null))
  })

  // Bug: a squash merge copies a commit message with "closes #4", and GitHub
  // closes that issue, though the title and the body are clean.
  test("refuses a keyword in a commit message, as an error the model can act on", () => {
    const text = { title: "Parse dates", body: "For #4." }
    expect(() => refuseClosingKeywords(text, ["Parse dates"])).not.toThrow()
    expect(() =>
      refuseClosingKeywords(text, ["Tidy", "Parse dates\n\ncloses #4"])
    ).toThrow(ToolError)
  })
})
