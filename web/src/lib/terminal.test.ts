import { TERMINAL_INPUT_MAX } from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { inputPieces } from "@/lib/terminal"

// The bug: a paste over the input limit of the runner is refused with 413
// and is lost, or an emoji at the cut reaches the shell as two broken halves.
test("a large paste goes in pieces the runner takes, with each emoji whole", () => {
  const paste = `${"a".repeat(TERMINAL_INPUT_MAX - 1)}😀${"b".repeat(10)}`
  const pieces = inputPieces(paste)
  expect(pieces.join("")).toBe(paste)
  for (const piece of pieces) {
    expect(piece.length).toBeLessThanOrEqual(TERMINAL_INPUT_MAX)
    // No half of a surrogate pair at either end of a piece.
    expect(piece).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/)
  }
})
