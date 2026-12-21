// The state of the runner socket, as the main process knows it from the
// socket alone (desktop shell spec 5.5, issue 03 item 1). The bridge tells
// it each answer and asks it for the reason of each 503. Issue 15 adds the
// reasons of runner issue 07 (`stopping`, `updating`, `removed`).
//
// No Electron here, so a unit test runs it with its own clock.

import { type RunnerReason } from "@jrnxf/agents/chat/protocol"

/**
 * From the start of the app, how long a socket that does not answer counts
 * as `starting`: a login agent can take a moment to bind it. The window
 * must show "The runner is not running." within 10s (issue 03).
 */
export const START_GRACE_MS = 5000

/**
 * After the runner answered once, how long a socket that does not answer
 * counts as `starting`: a crash and a launchd restart (spec 5.5, the
 * Restarting row: the socket answers again within 30s).
 */
export const RESTART_GRACE_MS = 30_000

export type RunnerWatch = {
  /** The runner answered a request. */
  answered(): void
  /** The socket did not answer: why, for the body of the 503. */
  reason(): RunnerReason
}

export function runnerWatch(now: () => number = Date.now): RunnerWatch {
  const startedAt = now()
  let everAnswered = false
  /** The first failure after the last answer. */
  let downSince: number | null = null
  return {
    answered() {
      everAnswered = true
      downSince = null
    },
    reason() {
      const at = now()
      if (!everAnswered) {
        return at - startedAt < START_GRACE_MS ? "starting" : "not-running"
      }
      downSince ??= at
      return at - downSince < RESTART_GRACE_MS ? "starting" : "not-running"
    },
  }
}
