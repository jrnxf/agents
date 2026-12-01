import { describe, expect, test } from "bun:test"

import { toolSandbox } from "../../tests/support/sandbox"
import type { ToolContext, ToolSandbox } from "../define"
import {
  createFakeSandbox,
  type FakeSandbox,
  type FakeScript,
} from "../sandbox/fake"
import { memoryStore } from "./kv"
import { outputLimits } from "./output"
import { createShellTool } from "./shell"

const runId = "run-1"
const callId = "toolu_1"

// The sandbox of the run, which keeps the state of each status that the tool
// reads.
function bound(
  fake: FakeSandbox,
  commandSec: number,
  seen: string[]
): ToolSandbox {
  const sandbox = toolSandbox(fake, runId, commandSec)
  return {
    ...sandbox,
    status: async (id) => {
      const status = await sandbox.status(id)
      seen.push(status.state)
      return status
    },
  }
}

async function setup(
  options: { script?: FakeScript; commandSec?: number; now?: () => number } = {}
) {
  const fake = createFakeSandbox({ script: options.script })
  const seen: string[] = []
  await fake.create(runId, {
    image: "agents-sandbox:1",
    limits: { memoryMb: 2048, cpus: 2, pids: 512, diskMb: 4096 },
  })
  const context: ToolContext = {
    run: { id: runId },
    agent: { id: "coder" },
    toolCall: { id: callId },
    store: memoryStore(),
    sandbox: bound(fake, options.commandSec ?? 600, seen),
  }
  const tool = createShellTool({ pollMs: 1, now: options.now })
  // Resolves when the tool has read the command as running.
  const followed = () => until(async () => seen.includes("running"))
  return { fake, context, tool, followed }
}

// Waits for the state, not for a time.
async function until(check: () => Promise<boolean>) {
  while (!(await check())) await Bun.sleep(1)
}

describe("shell.run", () => {
  // Bug: a failed test fails the run, and the model never sees it.
  test("gives a code other than 0 to the model as a result, with the duration and the clean output", async () => {
    const { fake, context, tool } = await setup({
      script: () => ({
        exitCode: 1,
        durationMs: 3200,
        output: "\x1b[31m1 fail\x1b[0m\n",
      }),
    })
    const text = await tool.handler({ command: "bun test" }, context)
    expect(text).toBe("Exit code 1 after 3.2 s.\n1 fail\n")
    // The command runs in the clone.
    expect(fake.commands(runId)).toEqual(["cd /work/repo || exit\nbun test"])
  })

  // Bug: a command over its limit fails the run, or hides the output that
  // shows where it hung.
  test("gives a kill at the time limit to the model as a result, with the output so far", async () => {
    const { context, tool } = await setup({
      script: ({ limits }) => ({
        exitCode: 137,
        timedOut: true,
        durationMs: limits.timeoutSeconds * 1000,
        output: "waiting for the server\n",
      }),
    })
    const text = await tool.handler(
      { command: "bun run dev", timeoutSec: 30 },
      context
    )
    expect(text).toBe(
      "The command was killed after 30 s, at its time limit. Its output so far:\nwaiting for the server\n"
    )
  })

  // Bug: the model asks for an hour and the command holds the run past the
  // limit of the agent.
  test("gives the command 120 s by default, and no more than the agent allows", async () => {
    const limits: number[] = []
    const { context, tool } = await setup({
      commandSec: 60,
      script: (call) => {
        limits.push(call.limits.timeoutSeconds)
        return { exitCode: 0 }
      },
    })
    await tool.handler({ command: "true", timeoutSec: 3600 }, context)
    await tool.handler(
      { command: "true" },
      { ...context, sandbox: { ...context.sandbox!, commandSec: 600 } }
    )
    expect(limits).toEqual([60, 120])
  })

  // Bug: the call ends before the command, with an empty result.
  test("follows a running command until it ends", async () => {
    const { fake, context, tool, followed } = await setup({
      script: () => ({ state: "running", output: "step 1\n" }),
    })
    const call = tool.handler({ command: "make" }, context)
    await followed()
    fake.finish(runId, callId, 0, "step 2\n", { durationMs: 61_000 })
    expect(await call).toBe("Exit code 0 after 61.0 s.\nstep 1\nstep 2\n")
  })

  // Bug: a test suite of 10 minutes shows nothing in the run view until it
  // ends.
  test("emits the clean output of a running command as it comes, in whole lines", async () => {
    const { fake, context, tool } = await setup({
      script: () => ({
        state: "running",
        output: "\x1b[32mstep 1\x1b[0m\nstep 2 is ha",
      }),
    })
    const chunks: string[] = []
    const call = tool.handler(
      { command: "make" },
      { ...context, emit: (chunk) => chunks.push(chunk) }
    )
    await until(async () => chunks.length > 0)
    expect(chunks).toEqual(["step 1\n"])
    fake.finish(runId, callId, 0, "lf done\n")
    await call
    expect(chunks.join("")).toBe("step 1\nstep 2 is half done\n")
  })

  // Bug: a flood of output reaches the model as no output at all (C6).
  test("cuts a long output and names the log file with the full output", async () => {
    const { context, tool } = await setup({
      script: () => ({ exitCode: 0, output: "x".repeat(50_000) }),
    })
    const text = await tool.handler({ command: "cat big.log" }, context)
    expect(text.length).toBeLessThan(outputLimits.maxChars + 200)
    expect(text).toContain(`/work/logs/${callId}/output`)
  })

  // Bug: a dead sandbox looks to the model like a command that failed.
  test("fails the call when the sandbox fails", async () => {
    const { fake, context, tool } = await setup()
    await fake.remove(runId)
    await expect(tool.handler({ command: "ls" }, context)).rejects.toThrow(
      `No sandbox for run ${runId}.`
    )
  })

  // Bug: a wrapper that does not kill at the limit holds the run forever.
  test("fails the call when the command still runs well past its time limit", async () => {
    let clock = 0
    const { context, tool, followed } = await setup({
      script: () => ({ state: "running" }),
      now: () => clock,
    })
    const call = tool.handler({ command: "sleep 999", timeoutSec: 5 }, context)
    await followed()
    clock = 5_000 + 30_000 + 1
    await expect(call).rejects.toThrow("still runs")
  })
})

// The table of M4 6.5: after a crash, the ledger has a start record and no
// result, and the reconcile reads the record of the command.
describe("shell.run reconcile", () => {
  const input = { command: "bun test" }

  test("an exit code: the result, as if nothing happened", async () => {
    const { context, tool } = await setup({
      script: () => ({ exitCode: 2, durationMs: 500, output: "boom\n" }),
    })
    await context.sandbox!.exec(callId, "bun test", { timeoutSeconds: 120 })
    expect(await tool.reconcile!({ ...context, input })).toBe(
      "Exit code 2 after 0.5 s.\nboom\n"
    )
  })

  test("the command still runs: it waits for the end", async () => {
    const { fake, context, tool, followed } = await setup({
      script: () => ({ state: "running", output: "1\n" }),
    })
    await context.sandbox!.exec(callId, "bun test", { timeoutSeconds: 120 })
    const answer = tool.reconcile!({ ...context, input })
    await followed()
    fake.finish(runId, callId, 137, "", { timedOut: true, durationMs: 120_000 })
    expect(await answer).toBe(
      "The command was killed after 120 s, at its time limit. Its output so far:\n1\n"
    )
  })

  test("no exit code and no process: the command was killed, with its output so far", async () => {
    const { context, tool } = await setup({
      script: () => ({ state: "lost", output: "half\n" }),
    })
    await context.sandbox!.exec(callId, "bun test", { timeoutSeconds: 120 })
    expect(await tool.reconcile!({ ...context, input })).toBe(
      "The command was killed when the host or its container stopped. The files that it wrote before that are in the workspace. Its output so far:\nhalf\n"
    )
  })

  test("no record: the command did not start", async () => {
    const { context, tool } = await setup()
    expect(await tool.reconcile!({ ...context, input })).toBeNull()
  })
})
