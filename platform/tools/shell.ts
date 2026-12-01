// The `shell.run` tool (M4 6.3, 6.5). It starts one command detached in the
// sandbox of the run, with a record under /work/logs/<call id>, and follows
// that record until the command ends. So the command does not belong to the
// service: after a crash, `reconcile` reads the same record, and it always
// answers (D11).

import { z } from "zod"

import { defineTool, ReconcileError, type ToolLimits } from "../define"
import { cleanText, cutOutput, liveOutput, outputLimits } from "./output"
import {
  follow,
  logOf,
  REPO,
  sandboxOf,
  type Ended,
  type FollowOptions,
} from "./sandbox"

export const shellLimits = {
  /** The time limit of a command when the model gives none (F14). */
  defaultSec: 120,
} as const

export type ShellToolOptions = FollowOptions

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

function limitOf(limits: ToolLimits, timeoutSec: number | undefined) {
  return Math.min(timeoutSec ?? shellLimits.defaultSec, limits.commandSec)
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
  return defineTool({
    name: "shell.run",
    description: `Run one shell command with \`sh -c\` in ${REPO}, the clone of the repository. It returns how the command ended, its duration, and its output (stdout and stderr together). A code other than 0 is a normal result. The command gets no input. Above ${outputLimits.maxChars} characters the middle of the output is cut, and a line names the log file with the full output.`,
    effect: "write",
    needsSandbox: true,
    output: "terminal",
    limitSec: (input, limits) => limitOf(limits, input.timeoutSec),
    input,
    // The record of the call tells how the command ended (M4 6.5). With no
    // record, the command did not start, and the model can call it again.
    // It always answers: a sandbox that fails here fails the call, as it
    // fails the handler, and no owner is asked.
    reconcile: async (context) => {
      const sandbox = sandboxOf("shell.run", context)
      const callId = context.toolCall.id
      const limitSec = limitOf(sandbox, context.input.timeoutSec)
      let ended: Ended
      try {
        const status = await sandbox.status(callId)
        if (status.state === "none") return null
        ended =
          status.state === "running"
            ? await follow(sandbox, callId, limitSec, {
                ...options,
                signal: context.signal,
              })
            : status
      } catch (error) {
        // A stop for a deploy leaves the call open for the next start.
        if (context.signal?.aborted) throw error
        throw new ReconcileError(
          error instanceof Error ? error.message : String(error)
        )
      }
      return resultText(ended, limitSec, callId)
    },
    handler: async (input, context) => {
      const sandbox = sandboxOf("shell.run", context)
      const callId = context.toolCall.id
      const limitSec = limitOf(sandbox, input.timeoutSec)
      // A clone that is not there fails the command, not the call.
      await sandbox.exec(callId, `cd ${REPO} || exit\n${input.command}`, {
        timeoutSeconds: limitSec,
      })
      // The live view gets the output as it comes. A reconcile after a
      // crash sends none: it runs before the resumed stream, so no live step
      // shows it. Its result holds the output.
      const live = context.emit && liveOutput(context.emit)
      const ended = await follow(sandbox, callId, limitSec, {
        ...options,
        ...(live && { onOutput: (output: string) => live.update(output) }),
      })
      live?.end(ended.output)
      return resultText(ended, limitSec, callId)
    },
  })
}

export const shellRun = createShellTool()
