import { describe, expect, test } from "bun:test"

import { bashView, builtinDiff } from "./builtin-steps"

import type { StreamStep } from "./run-stream"

function call(over: Partial<StreamStep> = {}): StreamStep {
  return {
    step: 1,
    kind: "tool",
    status: "done",
    toolName: "Bash",
    toolUseId: "toolu_1",
    parentToolUseId: null,
    text: "",
    input: { command: "bun test" },
    partialCommand: null,
    commandShownAt: null,
    output: null,
    format: "terminal",
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt: null,
    turn: null,
    openedAt: null,
    inputAt: null,
    callStartedAt: null,
    resultAt: null,
    usageAt: null,
    durationMs: 1_000,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    ranMs: 0,
    reused: false,
    ...over,
  }
}

// The result texts are those of `claude` 2.1.332 (its Bash tool).
describe("bashView", () => {
  // Bug: a command of `claude` that failed showed as a failed tool, with no
  // exit code and no terminal block.
  test("reads the exit code before or after the output", () => {
    const first = bashView(
      call({ isError: true, output: "Exit code 1\nerror: 1 fail\n 0 pass" }),
    )
    expect(first.end).toEqual({ kind: "exit", code: 1 })
    expect(first.head).toBe("error: 1 fail\n 0 pass")
    const last = bashView(call({ isError: true, output: "boom\nExit code 2" }))
    expect(last.end).toEqual({ kind: "exit", code: 2 })
    expect(last.head).toBe("boom")
    expect(bashView(call({ output: "tick 1" })).end).toEqual({
      kind: "exit",
      code: 0,
    })
  })

  test("marks the cut of an output that `claude` kept in a file", () => {
    const output = [
      "<persisted-output>",
      "Output too large (61.2KB). Full output saved to: /work/.claude-config/tool-results/b1.txt",
      "",
      "Preview (start and end):",
      "line 1",
      "line 2",
      "[… 58.1KB omitted …]",
      "line 999",
      "</persisted-output>",
    ].join("\n")
    const view = bashView(call({ output }))
    expect(view.head).toBe("line 1\nline 2")
    expect(view.tail).toBe("line 999")
    expect(view.cut).toMatchObject({
      at: "middle",
      log: "/work/.claude-config/tool-results/b1.txt",
    })
  })

  test("says that a command went on in the background at its limit", () => {
    const output =
      "partial\nCommand did not complete within its 120s timeout and was moved to the background (ID: b7). Output is being written to: /tmp/b7.output."
    const view = bashView(call({ output }))
    expect(view.end).toEqual({
      kind: "background",
      limitSec: 120,
      log: "/tmp/b7.output",
    })
    expect(view.head).toBe("partial")
  })
})

// Bug: an Edit or Write of `claude` showed no diff, because its result
// holds only a sentence and not the change.
describe("builtinDiff", () => {
  test("an Edit diffs its strings, with no line numbers", () => {
    const diff = builtinDiff(
      call({
        toolName: "Edit",
        format: "diff",
        input: {
          file_path: "/work/repo/src/sum.ts",
          old_string: "  return a - b",
          new_string: "  return a + b",
        },
        output: "The file /work/repo/src/sum.ts has been updated successfully.",
      }),
    )
    expect(diff?.view.path).toBe("/work/repo/src/sum.ts")
    expect(diff?.view.added).toBe(1)
    expect(diff?.view.removed).toBe(1)
    expect(diff?.view.lines).toEqual([
      { kind: "removed", text: "  return a - b", line: null, oldLine: null },
      { kind: "added", text: "  return a + b", line: null },
    ])
  })

  // Bug: the client dropped the diff of the result, so the lines of an Edit
  // had no numbers, and a diff note on them had no anchor.
  test("an Edit with a result diff keeps the line numbers of both files", () => {
    const diff = builtinDiff(
      call({
        toolName: "Edit",
        format: "diff",
        input: {
          file_path: "/work/repo/src/sum.ts",
          old_string: "  return a - b",
          new_string: "  return a + b",
        },
        output: "The file /work/repo/src/sum.ts has been updated successfully.",
        resultDiff:
          "@@ -1,3 +1,3 @@\n export function sum(a, b) {\n-  return a - b\n+  return a + b\n }\n",
      }),
    )
    expect(diff?.view.lines).toEqual([
      {
        kind: "same",
        text: "export function sum(a, b) {",
        line: 1,
        oldLine: 1,
      },
      { kind: "removed", text: "  return a - b", line: null, oldLine: 2 },
      { kind: "added", text: "  return a + b", line: 2 },
      { kind: "same", text: "}", line: 3, oldLine: 3 },
    ])
  })
})
