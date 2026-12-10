// The kill order at the memory limit of a sandbox. The command prefix of
// `claude` (sandbox/live-output) sets the OOM score of each command to the
// highest value, 1000, so the kernel kills the command and not `claude`.
// `claude` gets the score of the service, because `podman exec` hands it on.
// A service at 1000 ties with each command, and the kernel then kills the
// largest process, which is often `claude`: the whole run fails.

import { readFileSync } from "node:fs"

/** The highest OOM score of the kernel. Each command of `claude` gets it. */
export const COMMAND_OOM_SCORE = 1000

/** The OOM score of this process, or null where the kernel has none. */
export function ownOomScore(): number | null {
  try {
    return Number(readFileSync("/proc/self/oom_score_adj", "utf8").trim())
  } catch {
    return null
  }
}

/**
 * Why a command at the memory limit of a sandbox may not die before
 * `claude`, as one line for the log, or null when the order holds.
 */
export function killOrderProblem(score = ownOomScore()): string | null {
  if (score === null || score < COMMAND_OOM_SCORE) return null
  return `The service runs with an OOM score of ${score} (/proc/self/oom_score_adj), and each claude in a sandbox gets that score. At the memory limit of a sandbox, the kernel can then kill claude and not the command that took the memory, so the whole run fails. Start the service with a lower score (for example OOMScoreAdjust=0 in its systemd unit), and restart it.`
}
