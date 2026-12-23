import { expect, test } from "bun:test"

import { CHOICE_LABEL_MAX, cleanChoices } from "./choices"

import type { DriverChoice } from "../queue/types"

// Bug: a cut through a surrogate pair gives a broken label, two rows with one
// value show one model twice, and a row that is not a string throws later.
// The ACP driver test covers the row, value and byte caps.
test("the cleaner cuts by code points, keeps a value once and drops bad rows", () => {
  // Each emoji is two UTF-16 units and one code point.
  const emoji = "\u{1F600}".repeat(CHOICE_LABEL_MAX + 1)
  const list = [
    { value: "emoji", label: emoji },
    { value: "emoji", label: "The same value again" },
    { value: 7, label: "A number value" },
    { value: "no-label", label: null },
    { value: "plain", label: "Plain" },
  ] as unknown as DriverChoice[]

  expect(cleanChoices(list, { agent: "test", list: "model" })).toEqual([
    { value: "emoji", label: "\u{1F600}".repeat(CHOICE_LABEL_MAX) },
    { value: "plain", label: "Plain" },
  ])
})
