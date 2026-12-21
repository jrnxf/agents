import { describe, expect, test } from "bun:test"

import { chordKeyOf } from "./keys"

const map = (letters: Record<string, string>) => ({
  get: (code: string) => letters[code],
})

describe("chordKeyOf", () => {
  // The bug: ⌘⌥A does not turn the "Needs you" filter on with a French Mac
  // keyboard, and AltGr+A (Polish "ą") turns it on while the owner types.
  test("a chord with ⌥ reads the letter of the key in its layout", () => {
    const azerty = map({ KeyQ: "a", KeyA: "q" })
    // A US Mac: ⌥A types "å".
    expect(chordKeyOf({ key: "å", code: "KeyA" }, true, null)).toBe("a")
    // A French Mac: the A key has the code KeyQ.
    expect(chordKeyOf({ key: "æ", code: "KeyQ" }, true, azerty)).toBe("a")
    expect(chordKeyOf({ key: "‡", code: "KeyA" }, true, azerty)).toBe("q")
    // AltGr types a character, so it is no chord.
    const altGr = {
      key: "ą",
      code: "KeyA",
      getModifierState: (key: string) => key === "AltGraph",
    }
    expect(chordKeyOf(altGr, true, null)).toBeNull()
  })
})
