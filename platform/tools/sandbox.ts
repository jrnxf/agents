// What the tools that work in the sandbox of a run share: the sandbox of the
// call, the record of a command under /work/logs/<call id>, and the wait for
// the end of that command.

import type { ToolContext, ToolSandbox } from "../define"
import type { CommandStatus } from "../sandbox/types"

/** Where the clone of the repository is in the sandbox (M4 6.6). */
export const REPO = "/work/repo"

/**
 * How long past its limit a command may still look alive before the call
 * fails. The wrapper kills it at the limit, so only a broken wrapper or a
 * very slow status reaches it. No data supports the value.
 */
const GRACE_MS = 30_000

/** The longest wait between two looks at the record. */
const MAX_WAIT_MS = 1000

type FollowOptions = {
  /** The clock in milliseconds. Tests inject one. */
  now?: () => number
  /** Stops the wait: follow then throws the reason of the abort. */
  signal?: AbortSignal
}

export type Ended = Extract<CommandStatus, { state: "ended" | "lost" }>

export function sandboxOf(tool: string, context: ToolContext): ToolSandbox {
  if (context.sandbox === undefined) {
    throw new Error(`${tool} needs the sandbox of the run, and it has none.`)
  }
  return context.sandbox
}

/** The folder in the sandbox for the files of one call. */
export function logFolder(callId: string): string {
  return `/work/logs/${callId}`
}

/**
 * Reads the record of a command until it ends. A status that throws is a
 * failure of the sandbox, and so is a command that outlives its limit.
 */
export async function follow(
  sandbox: ToolSandbox,
  callId: string,
  limitSec: number,
  { now = Date.now, signal }: FollowOptions = {},
): Promise<Ended> {
  const deadline = now() + limitSec * 1000 + GRACE_MS
  // Short at first, so a quick command returns at once, then longer, so a
  // long one costs few looks.
  let wait = 50
  for (;;) {
    signal?.throwIfAborted()
    const status = await sandbox.status(callId)
    if (status.state === "ended" || status.state === "lost") return status
    if (status.state === "none") {
      throw new Error(`The sandbox has no record of the command ${callId}.`)
    }
    if (now() > deadline) {
      throw new Error(
        `The command still runs ${GRACE_MS / 1000} s past its time limit of ${limitSec} s.`,
      )
    }
    await pause(wait, signal)
    wait = Math.min(wait * 2, MAX_WAIT_MS)
  }
}

/** The longest wait for the kill of a command whose follow failed. */
const KILL_WAIT_MS = 5000

/**
 * Follows a command like `follow`. When the follow throws (an abort of the
 * run, the grace error, a status that throws), the command may still run, so
 * it is killed, and the original error is the one that the caller sees. The
 * kill has its own timer, not tied to the abort signal, because an abort is
 * the usual reason for the failure. A failed or late kill is logged only.
 * A command that ended, by itself or at its limit, needs no kill: the wrapper
 * swept its processes.
 */
export async function followOrKill(
  sandbox: ToolSandbox,
  callId: string,
  limitSec: number,
  options: FollowOptions = {},
): Promise<Ended> {
  try {
    return await follow(sandbox, callId, limitSec, options)
  } catch (error) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        sandbox.kill(callId),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`no answer in ${KILL_WAIT_MS / 1000} s`)),
            KILL_WAIT_MS,
          )
        }),
      ])
    } catch (killError) {
      console.warn(
        `The kill of the command ${callId} failed: ${killError instanceof Error ? killError.message : String(killError)}`,
      )
    } finally {
      clearTimeout(timer)
    }
    throw error
  }
}

// Waits `ms`, or less when the signal aborts.
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener("abort", done, { once: true })
  })
}
