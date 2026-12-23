// The continue of a failed ticket attempt (retry from a workspace spec 4.2,
// 4.3): the new attempt keeps the trigger `ticket`, and its detail says that
// it goes on from a step of the failed attempt. The rules are pure, except
// the state check, which runs one fixed shell in the sandbox (spec 3.3).

import { randomUUID } from "node:crypto"

import { CLAUDE_CONFIG_DIR } from "../runtime/sandboxed"
import { follow, REPO } from "../tools/sandbox"

import type { RunRecord } from "../db/runs"
import type { WorkspaceMemory } from "../db/workspaces"
import type { ToolSandbox } from "../define"
import type { LimitName } from "./failure-cause"

/**
 * The class of the failure of the attempt that a continue goes on from. It
 * picks the first message of the fork (spec 4.3).
 */
export type ContinueCause = "memory" | "run_spend" | "platform" | "other"

/** The trigger detail of a continued ticket attempt. */
export type ContinueDetail = {
  repository: string
  issue: number
  from: "continue"
  /** The number of the failed run. */
  retryOfNumber: number
  /** The attempt of the failed run. */
  continuesAttempt: number
  /** The step that the new attempt starts at. */
  step: number
  /** The step numbers that the new run copied from the failed run. */
  reusedSteps: number[]
  cause: ContinueCause
}

function detailOf(run: Pick<RunRecord, "trigger">) {
  const { detail } = run.trigger
  return detail !== null && typeof detail === "object" && !Array.isArray(detail)
    ? detail
    : null
}

/** True for a continued ticket attempt. */
export function isContinue(run: Pick<RunRecord, "trigger">): boolean {
  return run.trigger.kind === "ticket" && detailOf(run)?.from === "continue"
}

/** The cause of the detail of a continue, or "other" for a wrong shape. */
export function causeOfContinue(
  run: Pick<RunRecord, "trigger">,
): ContinueCause {
  const cause = detailOf(run)?.cause
  return cause === "memory" || cause === "run_spend" || cause === "platform"
    ? cause
    : "other"
}

const memoryLimits: readonly LimitName[] = [
  "run_memory",
  "host_memory",
  "pool_memory",
]

/** The exit code that Podman gives for a process that a SIGKILL ended. */
const killedExit = /\bexited with code 137\b/

/**
 * The class of a failed run, from its typed cause and the memory record of
 * its workspace. A run from before the memory record (runs 17 and 19 of the
 * builder) has only "exited with code 137" from the SDK for a memory kill,
 * so a process failure with that exit counts too. Its text only picks the
 * class: the first message is a fixed sentence.
 */
export function continueCause(
  failed: Pick<RunRecord, "failureCause" | "failureKind" | "failureMessage">,
  memory: WorkspaceMemory | null,
): ContinueCause {
  const cause = failed.failureCause
  const held = cause?.limits.find((limit) => limit.held)?.limit
  if (
    (held !== undefined && memoryLimits.includes(held)) ||
    (memory?.kills ?? 0) > 0 ||
    (failed.failureKind === "process" &&
      killedExit.test(failed.failureMessage ?? ""))
  ) {
    return "memory"
  }
  if (held === "run_spend") return "run_spend"
  if (cause?.layer === "platform" && held === undefined) return "platform"
  return "other"
}

/**
 * The first message of a continued attempt (spec 4.3), or null for the
 * retry prompt of a fork.
 */
export function continuePrompt(cause: ContinueCause): string | null {
  switch (cause) {
    case "memory":
      return "The last attempt stopped: the sandbox ran out of memory, and the kernel killed a process. Files can be half-written. Check `git status` first. Run heavy checks one at a time."
    case "run_spend":
      return "The last attempt stopped at its spend limit. Go on from where it stopped. Do not repeat finished work."
    case "platform":
      return "The last attempt stopped because of a failure of the platform, not of your work. Go on from where it stopped."
    case "other":
      return null
  }
}

/** The attempt that a continue goes on from, or null for a wrong shape. */
export function continuedAttempt(
  run: Pick<RunRecord, "trigger">,
): number | null {
  const attempt = detailOf(run)?.continuesAttempt
  return typeof attempt === "number" && Number.isInteger(attempt)
    ? attempt
    : null
}

/**
 * The message of a continued attempt whose fork failed before its first
 * step (spec 3.3, guard 3): the session did not resume, and only a fresh
 * attempt can go on.
 */
export function continueResumeFailedMessage(
  run: Pick<RunRecord, "trigger">,
): string {
  const attempt = continuedAttempt(run)
  return attempt === null
    ? "The session of the failed attempt could not resume. Retry it fresh."
    : `The session of attempt ${attempt} could not resume. Retry it fresh.`
}

/** The most lines of `git status --porcelain` that the state check keeps. */
export const stateCheckStatusLines = 50

/** The time limit of the state check, in seconds. */
export const stateCheckSec = 30

/**
 * What the state check found in the workspace of a continue (spec 3.3,
 * guard 1). `lock`: `removed` for a stale `.git/index.lock`, `held` when a
 * process still holds it, `failed` when `rm` could not remove it, `none`
 * with no lock.
 */
export type StateCheck = {
  lock: "removed" | "held" | "failed" | "none"
  /** The lines of `git status --porcelain`, at most 50. */
  status: string[]
  /** True when the status had more lines than it keeps. */
  statusCut: boolean
  /** The error of `git status`, or null when it ran. */
  statusError: string | null
  /** The size of the session file in bytes, or null with no file. */
  sessionBytes: number | null
}

/** A session id that is safe in a shell word and a file name. */
const sessionIdShape = /^[\w-]{1,128}$/

/**
 * The fixed shell of the state check. A memory kill can leave a stale
 * `.git/index.lock`, and every later git command then fails. The lock goes
 * only when no process holds it open: a scan of /proc finds a holder.
 *
 * The scan is safe only in a new container with no earlier processes, as
 * the container of a continue is today. Git can hold `index.lock` with no
 * open file, for example while a pre-commit hook runs, so in a container
 * where git may still run the scan would miss that holder.
 */
export function stateCheckScript(paths: {
  repo: string
  configDir: string
  sessionId: string | null
}): string {
  const lock = `${paths.repo}/.git/index.lock`
  const session =
    paths.sessionId !== null && sessionIdShape.test(paths.sessionId)
      ? paths.sessionId
      : null
  return [
    `lock='${lock}'`,
    `if [ -e "$lock" ]; then`,
    `  held=`,
    // `-ef` (same file) is a builtin of dash, bash and busybox sh: one stat
    // for each open file, and no process. A readlink in a subshell forked
    // two processes for each one: 0.3s for 400 open files on an idle host.
    `  for fd in /proc/[0-9]*/fd/*; do`,
    `    if [ "$fd" -ef "$lock" ]; then held=1; break; fi`,
    `  done`,
    `  if [ -n "$held" ]; then echo "lock held"; elif rm -f "$lock"; then echo "lock removed"; else echo "lock failed"; fi`,
    `else`,
    `  echo "lock none"`,
    `fi`,
    `file=`,
    ...(session === null
      ? []
      : [
          `file=$(find '${paths.configDir}/projects' -type f -name '${session}.jsonl' 2>/dev/null | head -n 1)`,
        ]),
    `if [ -n "$file" ]; then echo "session $(wc -c < "$file" | tr -d ' ')"; else echo "session none"; fi`,
    // No optional locks: the check itself must not take the index lock.
    `if out=$(git --no-optional-locks -C '${paths.repo}' status --porcelain 2>&1); then`,
    `  echo "status"`,
    `  printf '%s\\n' "$out" | sed '/^$/d' | head -n ${stateCheckStatusLines + 1}`,
    `else`,
    `  echo "status error"`,
    `  printf '%s\\n' "$out" | head -n 3`,
    `fi`,
  ].join("\n")
}

/** Reads the output of `stateCheckScript`. */
export function parseStateCheck(output: string): StateCheck {
  const lines = output.split("\n")
  const result: StateCheck = {
    lock: "none",
    status: [],
    statusCut: false,
    statusError: null,
    sessionBytes: null,
  }
  let index = 0
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    if (
      line === "lock removed" ||
      line === "lock held" ||
      line === "lock failed"
    ) {
      result.lock =
        line === "lock removed"
          ? "removed"
          : line === "lock held"
            ? "held"
            : "failed"
    } else if (line.startsWith("session ")) {
      const bytes = Number(line.slice("session ".length))
      result.sessionBytes = Number.isSafeInteger(bytes) ? bytes : null
    } else if (line === "status" || line === "status error") {
      break
    }
  }
  const rest = lines.slice(index + 1).filter((line) => line !== "")
  if (lines[index] === "status error") {
    result.statusError = rest.join(" ").trim() || "git status failed"
  } else {
    result.status = rest.slice(0, stateCheckStatusLines)
    result.statusCut = rest.length > stateCheckStatusLines
  }
  return result
}

/** The state check as one line of text. */
export function describeStateCheck(check: StateCheck): string {
  const lock =
    check.lock === "removed"
      ? "removed a stale .git/index.lock"
      : check.lock === "held"
        ? ".git/index.lock is held by a process"
        : check.lock === "failed"
          ? "could not remove .git/index.lock"
          : "no .git/index.lock"
  const status =
    check.statusError !== null
      ? `git status failed: ${check.statusError}`
      : check.status.length === 0
        ? "git status clean"
        : `git status ${check.status.length}${check.statusCut ? "+" : ""} changed paths`
  const session =
    check.sessionBytes === null
      ? "no session file"
      : `session file ${check.sessionBytes} bytes`
  return `${lock}, ${status}, ${session}`
}

/**
 * Runs the state check in the sandbox of a continue, before its first model
 * call. Throws when the command fails or the sandbox loses it.
 */
export async function stateCheckOf(
  sandbox: ToolSandbox,
  sessionId: string | null,
  signal?: AbortSignal,
): Promise<StateCheck> {
  const callId = `state-check-${randomUUID()}`
  await sandbox.exec(
    callId,
    stateCheckScript({ repo: REPO, configDir: CLAUDE_CONFIG_DIR, sessionId }),
    { timeoutSeconds: stateCheckSec },
  )
  const status = await follow(
    sandbox,
    callId,
    stateCheckSec,
    signal === undefined ? {} : { signal },
  )
  if (status.state !== "ended" || status.exitCode !== 0) {
    const how =
      status.state === "ended" ? `exit code ${status.exitCode}` : "it was lost"
    throw new Error(`The state check ended with ${how}.`)
  }
  return parseStateCheck(status.output)
}
