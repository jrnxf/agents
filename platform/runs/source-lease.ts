// The source lease (interactive session 5.2). A run that copies the workspace
// of another run holds that workspace (`workspaces.held_by`) from the
// transaction that creates it, so no removal takes the volume or its mirror
// refs before the copy. The lease ends in one of three ways:
//
//   a follow-up passes its checkpoint   the source volume goes (`follow_up`)
//   a retry from the step has copied    the source stays in its keep time
//   the holder ends before either       the source stays one more day at least
//
// The executor settles the lease of a run at its checkpoint, after the copy of
// a retry from the step, and at its end. The sweeper settles every lease at
// each pass, so a lease that a restart cut off ends too. Each step is safe to
// repeat.

import {
  claimFollowUpRemoval,
  listLeases,
  passedCheckpoint,
  releaseLease,
} from "../db/chains"
import { getRun } from "../db/runs"
import { getWorkspace } from "../db/workspaces"
import { isFollowUpKind, isStepRetry } from "./chain"
import { isTerminalState } from "./lifecycle"

import type { Db } from "../db/pool"
import type { Egress } from "../sandbox/egress"
import type { Sandbox } from "../sandbox/types"

/** How long a source stays after a holder that ended before its checkpoint. */
export const LEASE_GRACE_MS = 24 * 60 * 60 * 1000

export type SourceLeaseDeps = {
  db: Db
  /** With none, the source row is marked and the sweeper removes the volume. */
  sandbox?: Pick<Sandbox, "remove">
  egress?: Pick<Egress, "remove">
  now: () => Date
  log: (message: string) => void
  /**
   * Hears a change of a source workspace (its removal, or a later keep time),
   * for its open run page. Must not throw.
   */
  onWorkspaceChange?: (runId: string) => Promise<void> | void
}

export type SourceLeases = {
  /** Ends the lease that the run holds, when its state allows. Never throws. */
  settle(holder: string): Promise<void>
  /** `settle` for each held workspace. */
  settleAll(): Promise<void>
}

function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

export function createSourceLeases(deps: SourceLeaseDeps): SourceLeases {
  const { db, sandbox, egress, now, log } = deps

  async function settleOne(holder: string): Promise<void> {
    const run = await getRun(db, holder)
    if (run === null) return
    if (isFollowUpKind(run) && (await passedCheckpoint(db, holder))) {
      // The mark comes first. A removal that fails leaves a `removed` row
      // with a volume, and the pass over leftovers of the sweeper removes it.
      const source = await claimFollowUpRemoval(db, holder)
      if (source === null) return
      await deps.onWorkspaceChange?.(source)
      if (sandbox === undefined) return
      await sandbox.remove(source)
      // After the sandbox: its container mounts the folder of the proxy.
      await egress?.remove(source)
      log(
        `The follow-up ${holder} passed its checkpoint, so the volume of the run ${source} went.`,
      )
      return
    }
    if (isStepRetry(run)) {
      const own = await getWorkspace(db, holder)
      // The open marks the copy done after the copy and the pins.
      if (own !== null && !own.copyPending) {
        await releaseLease(db, holder)
        return
      }
    }
    if (isTerminalState(run.state)) {
      const ended = run.endedAt ?? now()
      const grace = new Date(ended.getTime() + LEASE_GRACE_MS)
      // The grace can move the keep time of the source.
      for (const source of await releaseLease(db, holder, grace)) {
        await deps.onWorkspaceChange?.(source)
      }
    }
  }

  async function settle(holder: string): Promise<void> {
    try {
      await settleOne(holder)
    } catch (error) {
      log(
        `The source lease of the run ${holder} could not settle: ${describeError(error)}`,
      )
    }
  }

  return {
    settle,
    async settleAll() {
      for (const { holder } of await listLeases(db)) await settle(holder)
    },
  }
}
