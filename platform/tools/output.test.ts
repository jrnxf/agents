import { describe, expect, test } from "bun:test"

import { cleanText, cutOutput, liveOutput, outputLimits } from "./output"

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

describe("liveOutput", () => {
  // The status of a long command gives the start of its log, a cut line and
  // the end of the log, so its output stops being a longer copy of the last.
  // Bug: "the live output of a command that writes more than the status
  // holds shows its first part again".
  test("follows the end of a log that passed the cap of the status", () => {
    const chunks: string[] = []
    const live = liveOutput((chunk) => chunks.push(chunk))
    const lines = Array.from({ length: 6000 }, (_, i) => `line ${i}\n`)
    const part = (from: number, to: number) => lines.slice(from, to).join("")
    const head = part(0, 1000)
    const cut =
      "\n[90000 bytes are cut here. The full output is in /work/logs/x/output]\n"
    live.update(part(0, 4000))
    live.update(head + cut + part(3000, 5000))
    live.end(head + cut + part(4500, 6000))
    expect(chunks.join("")).toBe(lines.join(""))
  })

  test("says that it skipped a part when the end of the log has nothing it sent", () => {
    const chunks: string[] = []
    const live = liveOutput((chunk) => chunks.push(chunk))
    live.update("a\n")
    live.update("b\nc\n")
    live.end("b\nc\nd\n")
    expect(chunks).toEqual(["a\n", expect.stringContaining("skipped"), "d\n"])
  })
})
