import { describe, expect, test } from "bun:test"

import { chord } from "@/lib/shortcut"

// The bugs: a D long after a G swaps the view, or G then another key then D
// swaps it. A key from a field reaches the chord as null (shortcutKey).
describe("chord", () => {
  test("G then D within the time swaps, and only once", () => {
    const goDash = chord("g", "d", 1000)
    expect(goDash.press("g", 0)).toBe(false)
    expect(goDash.press("d", 1000)).toBe(true)
    expect(goDash.press("d", 1100)).toBe(false)
  })

  test("a D after the time does not swap", () => {
    const goDash = chord("g", "d", 1000)
    goDash.press("g", 0)
    expect(goDash.press("d", 1001)).toBe(false)
  })

  test("another key between G and D cancels the chord", () => {
    const goDash = chord("g", "d", 1000)
    goDash.press("g", 0)
    expect(goDash.press("n", 100)).toBe(false)
    expect(goDash.press("d", 200)).toBe(false)
    goDash.press("g", 300)
    expect(goDash.press(null, 400)).toBe(false)
    expect(goDash.press("d", 500)).toBe(false)
  })
})
