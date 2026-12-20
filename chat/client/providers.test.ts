import { describe, expect, test } from "bun:test"

import { modelLabel } from "./providers"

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
