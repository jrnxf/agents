import { expect, test } from "bun:test"

import {
  CHOICE_LIST_BYTES_MAX,
  CHOICE_ROWS_MAX,
  CHOICE_VALUE_MAX,
  cleanChoices,
} from "./choices"

import type { DriverChoice } from "../queue/types"

// Bug: a cut value would make the agent pick another model or none, so the
// cleaner must leave a long value out whole and keep every value it keeps
// exactly as the agent sent it.
test("the cleaner never cuts a value, and the caps hold", () => {
  const atCap = "v".repeat(CHOICE_VALUE_MAX)
  // Each emoji is two UTF-16 units and one code point.
  const emoji = "\u{1F600}".repeat(201)
  const list = [
    { value: atCap, label: "At the cap" },
    { value: `${atCap}v`, label: "Over the cap" },
    { value: "emoji", label: emoji },
    { value: "emoji", label: "The same value again" },
    { value: 7, label: "A number value" },
    { value: "no-label", label: null },
    ...Array.from({ length: 1_500 }, (_, i) => ({
      value: `provider/model-${i}`,
      label: `Model ${i}`,
    })),
  ] as unknown as DriverChoice[]

  const kept = cleanChoices(list)
  expect(kept[0]).toEqual({ value: atCap, label: "At the cap" })
  expect(kept[1]).toEqual({ value: "emoji", label: "\u{1F600}".repeat(200) })
  expect(kept.map((row) => row.value)).not.toContain(`${atCap}v`)
  expect(kept.filter((row) => row.value === "emoji")).toHaveLength(1)
  expect(kept.every((row) => typeof row.value === "string")).toBe(true)
  expect(kept.map((row) => row.value)).not.toContain("no-label")
  expect(kept).toHaveLength(CHOICE_ROWS_MAX)
  expect(Buffer.byteLength(JSON.stringify(kept))).toBeLessThanOrEqual(
    CHOICE_LIST_BYTES_MAX,
  )
})

// Bug: rows with long labels pass the row cap and still fill the 4 MB frame
// of the hub, so the byte cap must stop the list first.
test("the byte cap stops a list of long labels", () => {
  const list = Array.from({ length: 900 }, (_, i) => ({
    value: `model-${i}`,
    label: "\u{1F600}".repeat(200),
  }))
  const kept = cleanChoices(list)
  expect(kept.length).toBeLessThan(900)
  expect(Buffer.byteLength(JSON.stringify(kept))).toBeLessThanOrEqual(
    CHOICE_LIST_BYTES_MAX,
  )
  expect(kept).toEqual(list.slice(0, kept.length))
})
