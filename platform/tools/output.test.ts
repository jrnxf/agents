import { describe, expect, test } from "bun:test"

import { cleanText, cutOutput, outputLimits } from "./output"

const log = "/work/logs/toolu_1/output"

describe("cleanText", () => {
  // Bug: colour codes and a terminal title reach the model and the
  // transcript as noise (C5).
  test("removes terminal control codes and keeps the text", () => {
    const raw =
      "\x1b[31mFAIL\x1b[0m src/a.test.ts\r\n" +
      "\x1b]0;bun test\x07\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\\n" +
      "\x1b[?25lcol\tumn é ✓ 🙂\x07\b\x00\x9b2K\n" +
      "progress 10%\rprogress 100%\n"
    expect(cleanText(raw)).toBe(
      "FAIL src/a.test.ts\n" +
        "link\n" +
        "col\tumn é ✓ 🙂\n" +
        "progress 10%\nprogress 100%\n"
    )
  })
})

describe("cutOutput", () => {
  test("keeps an output at the limit as it is", () => {
    const text = "x".repeat(outputLimits.maxChars)
    expect(cutOutput(text, log)).toBe(text)
  })

  // Bug: a result over the limit reaches the model as no output at all (C6).
  test("keeps the first 10 000 and the last 20 000 characters, with a line that names the log", () => {
    const text =
      "h".repeat(outputLimits.headChars) +
      "m".repeat(5) +
      "t".repeat(outputLimits.tailChars)
    const lines = cutOutput(text, log).split("\n")
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe("h".repeat(outputLimits.headChars))
    expect(lines[1]).toContain(log)
    expect(lines[2]).toBe("t".repeat(outputLimits.tailChars))
  })

  test("does not split a character that takes two code units", () => {
    const text =
      "a".repeat(outputLimits.headChars - 1) +
      "🙂".repeat(outputLimits.tailChars) +
      "b"
    const [head, , tail] = cutOutput(text, log).split("\n")
    expect(head).toBe("a".repeat(outputLimits.headChars - 1))
    expect(tail).toBe(`${"🙂".repeat(outputLimits.tailChars / 2 - 1)}b`)
  })
})
