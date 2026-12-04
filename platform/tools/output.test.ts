import { describe, expect, test } from "bun:test"

import {
  cleanText,
  cutOutput,
  liveOutput,
  outputLimits,
  skippedLine,
} from "./output"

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
  // The status of a command whose log passed the cap: it gives the end of the
  // log, from byte `from`.
  const endOf = (text: string, from: number) => ({
    output: "",
    log: { from, bytes: new TextEncoder().encode(text).subarray(from) },
  })

  // The bug: in output that repeats, the follower found a later copy of what
  // it had sent, and dropped the lines between with no word.
  test("sends each new line of a repeated output past the cap of a status, whole", () => {
    const chunks: string[] = []
    const live = liveOutput((chunk) => chunks.push(chunk))
    const line = "ok ✓ src/example.test.ts\n"
    const log = line.repeat(1000)
    const bytes = Buffer.byteLength(line)
    live.update({ output: log.slice(0, line.length * 400) })
    // Each window starts in the middle of a line, one in a character.
    live.update(endOf(log.slice(0, line.length * 700), bytes * 350 + 4))
    live.end(endOf(log, bytes * 650 + 11))
    expect(chunks.join("")).toBe(log)
  })

  test("gives the start and the end of a log that passed the cap before the first look", () => {
    const chunks: string[] = []
    const live = liveOutput((chunk) => chunks.push(chunk))
    const output = "first\n[900 bytes are cut here.]\nlast\n"
    live.end({ ...endOf("x".repeat(900), 800), output })
    expect(chunks).toEqual([output])
  })

  // The bug: a first look past the cap with no line break in its end moved
  // the follower past those bytes, so the view never got them.
  test("keeps a part line of a first look past the cap for a later look", () => {
    const chunks: string[] = []
    const live = liveOutput((chunk) => chunks.push(chunk))
    const output = "[900 bytes are cut here.]\n" + "x".repeat(100)
    live.update({ ...endOf("x".repeat(900), 800), output })
    live.end({ ...endOf(`${"x".repeat(900)}\n`, 800), output: `${output}\n` })
    expect(chunks).toEqual([`${output}\n`])
  })

  test("says that it skipped a part when the end of the log starts past what it has", () => {
    const chunks: string[] = []
    const live = liveOutput((chunk) => chunks.push(chunk))
    live.update({ output: "a\n" })
    live.update(endOf("a\na\na\na\n", 4))
    live.end(endOf("a\na\na\na\nd\n", 4))
    expect(chunks).toEqual(["a\n", skippedLine, "a\n", "d\n"])
  })

  // The bug: after a skip, the follower sent only the skipped line, so the
  // whole lines of that status, and the end of the log, never reached the view.
  test("sends the lines of a status after a skip, from its first whole line", () => {
    const chunks: string[] = []
    const live = liveOutput((chunk) => chunks.push(chunk))
    live.update({ output: "start\n" })
    live.update(endOf("start\nskip\nhalf-cut\nb\nc\n", 15))
    live.update(endOf("start\nskip\nhalf-cut\nb\nc\nd\nla", 26))
    live.end(endOf("start\nskip\nhalf-cut\nb\nc\nd\nlast", 26))
    expect(chunks).toEqual([
      "start\n",
      skippedLine,
      "b\nc\n",
      skippedLine,
      "last",
    ])
  })
})
