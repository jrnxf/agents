import { describe, expect, test } from "bun:test"

import { reviewFile } from "./review"

import type { FileChange } from "@platform/http/api-types"

const rows = (from: number, to: number, mark = " ") =>
  Array.from({ length: to - from + 1 }, (_, i) => `${mark}line ${from + i}`)

describe("the review of a changed file", () => {
  // Bug: the service sends the whole file as context. A review that does not
  // fold it shows pages of unchanged lines, and a rendered view that counts
  // the lines wrong marks the wrong blocks as changed.
  test("folds the unchanged lines and keeps the new text and the added lines", () => {
    const change: FileChange = {
      path: "docs/guide.md",
      status: "modified",
      added: 2,
      removed: 1,
      patch: [
        "@@ -1,20 +1,21 @@",
        ...rows(1, 9),
        "-line 10",
        "+line ten",
        "+line ten and a half",
        ...rows(11, 20),
        "\\ No newline at end of file",
      ].join("\n"),
      omitted: null,
    }
    const file = reviewFile(change)
    expect(file.lines).toEqual([
      { kind: "gap" },
      { kind: "same", text: "line 7", line: 7, oldLine: 7 },
      { kind: "same", text: "line 8", line: 8, oldLine: 8 },
      { kind: "same", text: "line 9", line: 9, oldLine: 9 },
      { kind: "removed", text: "line 10", line: null, oldLine: 10 },
      { kind: "added", text: "line ten", line: 10 },
      { kind: "added", text: "line ten and a half", line: 11 },
      { kind: "same", text: "line 11", line: 12, oldLine: 11 },
      { kind: "same", text: "line 12", line: 13, oldLine: 12 },
      { kind: "same", text: "line 13", line: 14, oldLine: 13 },
      { kind: "gap" },
    ])
    expect(file.text?.split("\n")).toEqual([
      ...rows(1, 9, ""),
      "line ten",
      "line ten and a half",
      ...rows(11, 20, ""),
    ])
    expect([...file.addedLines]).toEqual([10, 11])
  })
})
