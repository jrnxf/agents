// The check of the repository (run profile spec 3.5): the steps of the
// approved run profile of the run, one after the other, in the sandbox of the
// run, each with the command time of the profile. Two places run it: the tool
// `check.run`, and the gate of `pr.open` before it imports the bundle. Both
// write one check block into the transcript and give the model the same text.

import { z } from "zod"

import {
  defineTool,
  ToolError,
  type ToolCheck,
  type ToolContext,
} from "../define"
import { follow, REPO, sandboxOf } from "./sandbox"

import type { CheckEvent, CheckStepRecord } from "@jrnxf/agents/chat/protocol"

export const checkLimits = {
  /** The end of the output of a failed step that the model gets (M4 6.9). */
  outputChars: 30_000,
  /**
   * The failed gates of `pr.open` after which the run ends with no pull
   * request. No data supports 3: it bounds the cost of a loop on a check
   * that the run cannot fix.
   */
  maxRefusals: 3,
} as const

/** The reason of a run that the gate of `pr.open` ended. */
export const checkFailedTimes = `The check of the repository failed ${checkLimits.maxRefusals} times`

const NAME = "check.run"

/** The end of a check: its block, and the text for the model. */
export type CheckOutcome = {
  passed: boolean
  steps: CheckStepRecord[]
  text: string
}

// One argument of a shell line, in single quotes.
function quote(arg: string): string {
  return `'${arg.replaceAll("'", `'\\''`)}'`
}

/** A time for the transcript and the model: `12s`, `3m 05s`. */
export function stepTime(ms: number): string {
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec}s`
  const rest = sec % 60
  return `${Math.floor(sec / 60)}m ${String(rest).padStart(2, "0")}s`
}

function stepLine(step: CheckStepRecord): string {
  const time = step.durationMs === null ? "" : ` (${stepTime(step.durationMs)})`
  switch (step.state) {
    case "pass":
      return `- ${step.name}: pass${time}`
    case "fail":
      return `- ${step.name}: fail, exit code ${step.exitCode ?? "unknown"}${time}`
    case "timeout":
      return `- ${step.name}: stopped at its time limit${time}`
    case "memory_kill":
      return `- ${step.name}: memory kill${step.peakBytes === null ? "" : `, peak ${Math.round(step.peakBytes / 1024 / 1024)} MiB`}${time}`
    case "not_run":
      return `- ${step.name}: not run`
  }
}

/**
 * Kills the command of a step. A failure of the kill must not hide the
 * error or the result that made the kill needed, so it is swallowed.
 */
async function killStep(
  sandbox: ReturnType<typeof sandboxOf>,
  commandId: string,
): Promise<void> {
  try {
    await sandbox.kill(commandId)
  } catch {
    // The original error or result stays the one that the caller sees.
  }
}

/**
 * Runs the steps of the check one after the other, and stops at the first
 * step that does not pass. A memory kill shows as one, from the memory
 * record of the sandbox, not as exit code 137.
 */
export async function runCheck(
  check: ToolCheck,
  context: ToolContext,
  source: CheckEvent["source"],
): Promise<CheckOutcome> {
  const sandbox = sandboxOf(source, context)
  const limitSec = sandbox.commandSec
  const steps: CheckStepRecord[] = []
  let failure: { step: CheckStepRecord; output: string } | null = null
  for (const [index, step] of check.steps.entries()) {
    if (failure !== null) {
      steps.push({
        name: step.name,
        state: "not_run",
        durationMs: null,
        exitCode: null,
        peakBytes: null,
      })
      continue
    }
    const before = await check.memory()
    const commandId = `${context.toolCall.id}-check-${index}-${crypto.randomUUID()}`
    const started = Date.now()
    await sandbox.exec(
      commandId,
      [`cd ${REPO}`, `exec ${step.run.map(quote).join(" ")}`].join("\n"),
      { timeoutSeconds: limitSec },
    )
    let status: Awaited<ReturnType<typeof follow>>
    try {
      status = await follow(sandbox, commandId, limitSec, {
        signal: context.signal,
      })
    } catch (error) {
      await killStep(sandbox, commandId)
      throw error
    }
    // The command of a step that timed out may have left a process that the
    // wrapper did not reach, so stop it by its call too.
    if (status.state === "ended" && status.timedOut) {
      await killStep(sandbox, commandId)
    }
    const after = await check.memory()
    // The record counts the kills of the whole sandbox, so a kill of another
    // process during the step (a Bash command of the model) counts here too.
    const durationMs =
      status.state === "ended" ? status.durationMs : Date.now() - started
    const exitCode = status.state === "ended" ? status.exitCode : null
    const killed =
      before !== null && after !== null && after.oomKills > before.oomKills
    const record: CheckStepRecord =
      status.state === "ended" && status.exitCode === 0
        ? {
            name: step.name,
            state: "pass",
            durationMs,
            exitCode: null,
            peakBytes: null,
          }
        : killed
          ? {
              name: step.name,
              state: "memory_kill",
              durationMs,
              exitCode,
              peakBytes: after.peakBytes,
            }
          : status.state === "ended" && status.timedOut
            ? {
                name: step.name,
                state: "timeout",
                durationMs,
                exitCode,
                peakBytes: null,
              }
            : {
                name: step.name,
                state: "fail",
                durationMs,
                exitCode,
                peakBytes: null,
              }
    steps.push(record)
    if (record.state !== "pass")
      failure = { step: record, output: status.output }
  }
  // A stop or a hook past its time: the caller has its answer already, so
  // the check writes no block and counts no refusal.
  context.signal?.throwIfAborted()
  const passed = failure === null
  await check.record({
    toolUseId: context.toolCall.id,
    source,
    passed,
    steps,
  })
  const lines = steps.map(stepLine).join("\n")
  if (failure === null) {
    return { passed, steps, text: `The check passed.\n${lines}` }
  }
  const output = failure.output.trimEnd()
  const tail =
    output.length > checkLimits.outputChars
      ? output.slice(-checkLimits.outputChars)
      : output
  const cut =
    output.length > tail.length
      ? ` (its last ${checkLimits.outputChars.toLocaleString("en-US").replaceAll(",", " ")} characters)`
      : ""
  const failed = failure.step
  const why =
    failed.state === "memory_kill"
      ? `The kernel killed a process of the step "${failed.name}" for memory, at the memory limit of the sandbox. Run less at once, or keep large files out of /tmp.`
      : failed.state === "timeout"
        ? `The step "${failed.name}" reached its time limit of ${limitSec} s.`
        : `The step "${failed.name}" failed with exit code ${failed.exitCode ?? "unknown"}.`
  return {
    passed,
    steps,
    text: `The check failed. ${why}\n${lines}\n\nThe output of "${failed.name}"${cut}:\n${tail === "" ? "(none)" : tail}`,
  }
}

// The time of git status in the sandbox.
const statusSec = 60

/**
 * The changes in /work/repo that no commit holds, as `git status` lists
 * them, or null for a clean tree. The check runs on the files, but pr.open
 * takes only the commits, so the gate checks only a clean tree.
 */
export async function uncommitted(
  context: ToolContext,
  tool: string,
): Promise<string | null> {
  const sandbox = sandboxOf(tool, context)
  const commandId = `${context.toolCall.id}-status-${crypto.randomUUID()}`
  await sandbox.exec(
    commandId,
    [
      `cd ${REPO}`,
      `changes=$(git status --porcelain) || exit 1`,
      `[ -z "$changes" ] && exit 0`,
      `printf '%s\\n' "$changes" | head -n 20`,
      `exit 5`,
    ].join("\n"),
    { timeoutSeconds: statusSec },
  )
  const status = await follow(sandbox, commandId, statusSec, {
    signal: context.signal,
  })
  if (status.state === "ended" && status.exitCode === 0) return null
  if (status.state === "ended" && status.exitCode === 5) {
    return status.output.trimEnd()
  }
  throw new ToolError(
    `git status in ${REPO} failed: ${status.output.trim().split("\n").slice(-5).join(" ")}`,
  )
}

/** The check of the run, or null when its profile has none. */
export function checkOf(context: ToolContext): ToolCheck | null {
  const check = context.sandbox?.check
  return check === undefined || check.steps.length === 0 ? null : check
}

/** The text of a run with no check. */
export const noCheckText =
  "This run has no check: the repository has no approved run profile with a check (.agents/profile.jsonc)."

export function createCheckRunTool() {
  return defineTool({
    name: NAME,
    description:
      "Run the check of the repository: the steps of its approved run profile, one after the other, in the sandbox, on the files of /work/repo as they are now. Returns pass or fail for each step, and for a failed step its exit code and the end of its output. pr.open runs the same check before it opens a pull request, and refuses the call when a step fails. Takes no input.",
    effect: "read",
    needsSandbox: true,
    input: z.object({}),
    handler: async (_input, context) => {
      sandboxOf(NAME, context)
      const check = checkOf(context)
      if (check === null) throw new ToolError(noCheckText)
      return (await runCheck(check, context, NAME)).text
    },
  })
}

export const checkRun = createCheckRunTool()
