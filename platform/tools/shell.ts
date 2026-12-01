// The `shell.run` tool (M4 6.3, 6.5). It starts one command detached in the
// sandbox of the run, with a record under /work/logs/<call id>, and follows
// that record until the command ends. So the command does not belong to the
// service: after a crash, `reconcile` reads the same record, and it always
// answers (D11).

import { z } from "zod"

import { defineTool, type ToolContext, type ToolSandbox } from "../define"
import type { CommandStatus } from "../sandbox/types"
import { cleanText, cutOutput, outputLimits } from "./output"

/** Where the clone of the repository is in the sandbox (M4 6.6). */
const REPO = "/work/repo"

export const shellLimits = {
  /** The time limit of a command when the model gives none (F14). */
  defaultSec: 120,
  /**
   * How long past its limit a command may still look alive before the call
   * fails. The wrapper kills it at the limit, so only a broken wrapper or a
   * very slow status reaches it. No data supports the value.
   */
  graceMs: 30_000,
} as const

export type ShellToolOptions = {
  /** The longest wait between two looks at the record. Tests set 1. */
  pollMs?: number
  /** The clock in milliseconds. Tests inject one. */
  now?: () => number
}

type Ended = Extract<CommandStatus, { state: "ended" | "lost" }>

const input = z.object({
  command: z.string().min(1).describe("The command, for `sh -c`."),
  timeoutSec: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      `Seconds before the command is killed. The default is ${shellLimits.defaultSec}. The agent sets the maximum, and a larger value is cut to it.`
    ),
})

function sandboxOf(context: ToolContext): ToolSandbox {
  if (context.sandbox === undefined) {
    throw new Error("shell.run needs the sandbox of the run, and it has none.")
  }
  return context.sandbox
}

function limitOf(sandbox: ToolSandbox, timeoutSec: number | undefined) {
  return Math.min(timeoutSec ?? shellLimits.defaultSec, sandbox.commandSec)
}

function logOf(callId: string): string {
  return `/work/logs/${callId}/output`
}

/**
 * The text for the model: one line that says how the command ended, then
 * its output, clean and cut. A code other than 0, a kill at the time limit
 * and a kill by a stop of the host are all results (M4 6.3, 6.5).
 */
function resultText(status: Ended, limitSec: number, callId: string): string {
  const output = cutOutput(cleanText(status.output), logOf(callId))
  let head: string
  if (status.state === "lost") {
    // Nothing records when the host stopped, so the text gives no time.
    head =
      "The command was killed when the host or its container stopped. The files that it wrote before that are in the workspace. Its output so far:"
  } else if (status.timedOut) {
    head = `The command was killed after ${limitSec} s, at its time limit. Its output so far:`
  } else {
    head = `Exit code ${status.exitCode} after ${(status.durationMs / 1000).toFixed(1)} s.`
  }
  return output === "" ? `${head} It wrote no output.` : `${head}\n${output}`
}

export function createShellTool(options: ShellToolOptions = {}) {
  const pollMs = options.pollMs ?? 1000
  const now = options.now ?? Date.now

  // Reads the record until the command ends. A status that throws is a
  // failure of the sandbox, and so is a command that outlives its limit.
  async function follow(
    sandbox: ToolSandbox,
    callId: string,
    limitSec: number
  ): Promise<Ended> {
    const deadline = now() + limitSec * 1000 + shellLimits.graceMs
    // Short at first, so a quick command returns at once, then longer, so a
    // long one costs few looks.
    let wait = Math.min(50, pollMs)
    for (;;) {
      const status = await sandbox.status(callId)
      if (status.state === "ended" || status.state === "lost") return status
      if (status.state === "none") {
        throw new Error(`The sandbox has no record of the command ${callId}.`)
      }
      if (now() > deadline) {
        throw new Error(
          `The command still runs ${shellLimits.graceMs / 1000} s past its time limit of ${limitSec} s.`
        )
      }
      await Bun.sleep(wait)
      wait = Math.min(wait * 2, pollMs)
    }
  }

  return defineTool({
    name: "shell.run",
    description: `Run one shell command with \`sh -c\` in ${REPO}, the clone of the repository. It returns how the command ended, its duration, and its output (stdout and stderr together). A code other than 0 is a normal result. The command gets no input. Above ${outputLimits.maxChars} characters the middle of the output is cut, and a line names the log file with the full output.`,
    effect: "write",
    needsSandbox: true,
    input,
    // The record of the call tells how the command ended (M4 6.5). With no
    // record, the command did not start, and the model can call it again.
    reconcile: async (context) => {
      const sandbox = sandboxOf(context)
      const callId = context.toolCall.id
      const status = await sandbox.status(callId)
      if (status.state === "none") return null
      const limitSec = limitOf(sandbox, context.input.timeoutSec)
      const ended =
        status.state === "running"
          ? await follow(sandbox, callId, limitSec)
          : status
      return resultText(ended, limitSec, callId)
    },
    handler: async (input, context) => {
      const sandbox = sandboxOf(context)
      const callId = context.toolCall.id
      const limitSec = limitOf(sandbox, input.timeoutSec)
      // A clone that is not there fails the command, not the call.
      await sandbox.exec(callId, `cd ${REPO} || exit\n${input.command}`, {
        timeoutSeconds: limitSec,
      })
      return resultText(
        await follow(sandbox, callId, limitSec),
        limitSec,
        callId
      )
    },
  })
}

export const shellRun = createShellTool()
