import { describe, expect, test } from "bun:test"

import { runCheck } from "./check"
import { memoryStore } from "./kv"

import type { ToolContext } from "../define"

// A check with one step, in a sandbox whose command ends as `status` says.
function checkOf(status: () => Promise<unknown>, killFails = false) {
  const killed: string[] = []
  const context = {
    run: { id: "run" },
    agent: { id: "coder" },
    toolCall: { id: "call" },
    store: memoryStore(),
    sandbox: {
      commandSec: 5,
      exec: async () => {},
      status,
      kill: async (callId: string) => {
        killed.push(callId)
        if (killFails) throw new Error("the sandbox is gone")
      },
      readFile: async () => undefined,
      writeFile: async () => {},
    },
  } as unknown as ToolContext
  const check = {
    steps: [{ name: "test", run: ["bun", "test"] }],
    files: [],
    memory: async () => null,
    record: async () => {},
    refusals: async () => 0,
  }
  return { check, context, killed }
}

describe("the check gate", () => {
  // Bug: a check step that outlives its limit keeps running in the sandbox,
  // because nothing kills its command.
  test("a check step that outlives its limit keeps running", async () => {
    const timedOut = checkOf(async () => ({
      state: "ended",
      timedOut: true,
      exitCode: 137,
      output: "",
      durationMs: 5000,
    }))
    const outcome = await runCheck(
      timedOut.check,
      timedOut.context,
      "check.run",
    )
    expect(outcome.text).toContain("time limit")
    expect(timedOut.killed).toHaveLength(1)

    // The follow fails, and a failed kill does not hide its error.
    const lost = checkOf(async () => {
      throw new Error("the sandbox does not answer")
    }, true)
    await expect(
      runCheck(lost.check, lost.context, "check.run"),
    ).rejects.toThrow("the sandbox does not answer")
    expect(lost.killed).toHaveLength(1)
  })
})
