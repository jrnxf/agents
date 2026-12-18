// The check of a run (run profile spec 3.5), as the tools see it: the steps
// of the approved run profile, the memory record of the sandbox, and the
// check block in the transcript. The third failed gate of pr.open ends the
// run with no pull request.

import { countCheckRefusals } from "../db/checks"
import { SandboxError, type Sandbox } from "../sandbox/types"
import { checkFailedTimes, checkLimits } from "../tools/check"

import type { ServiceLineEvent } from "@jrnxf/agents/chat/protocol"

import type { Db } from "../db/pool"
import type { ToolCheck } from "../define"
import type { RunProfile } from "../profile/run"

export type RunCheckDeps = {
  db: Db
  sandbox: Pick<Sandbox, "memory">
  /** Writes a line of the service into the stream of the live run. */
  streamLine: (runId: string, line: ServiceLineEvent) => void
  /** Ends the run as failed with the message, as a passed limit does. */
  end: (message: string) => void
}

/** The check of a run, or undefined when its profile has none. */
export function runCheckOf(
  deps: RunCheckDeps,
  runId: string,
  profile: Pick<RunProfile, "check" | "checkFiles">,
): ToolCheck | undefined {
  if (profile.check.length === 0) return undefined
  // The count of the log, read once, then kept here. The stream stores a
  // block a moment after the call writes it, so a read of the log right
  // after a refusal can miss it. Only this run writes check blocks, and one
  // stream at a time, so the kept count stays true. A restart reads the log
  // again.
  let refused: number | null = null
  const refusals = async () => {
    refused ??= await countCheckRefusals(deps.db, runId)
    // A run that a restart took up after its last refusal: the gate denies
    // its next call, and the run must end, not only deny.
    if (refused >= checkLimits.maxRefusals) deps.end(checkFailedTimes)
    return refused
  }
  return {
    steps: profile.check,
    files: profile.checkFiles,
    async memory() {
      try {
        const read = await deps.sandbox.memory(runId)
        return { oomKills: read.oomKills, peakBytes: read.peakBytes }
      } catch (error) {
        if (error instanceof SandboxError) return null
        throw error
      }
    },
    async record(block) {
      if (block.source === "pr.open" && !block.passed) {
        refused = (await refusals()) + 1
      }
      deps.streamLine(runId, { type: "check", ...block })
      if (refused !== null && refused >= checkLimits.maxRefusals) {
        deps.end(checkFailedTimes)
      }
    },
    refusals,
  }
}
