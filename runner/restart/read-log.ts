// Reads the log of a thread into the facts that the restart rule needs
// (runner issue 04, item 4). Pure, like the rule.
import {
  approvalEventSchema,
  approvalUpdateEventSchema,
} from "@jrnxf/agents/chat/protocol"

import type { Entry } from "@jrnxf/agents/chat/protocol"

import type { CutTurn, LogFacts } from "./rule"

type TurnSeen = {
  hasResult: boolean
  cancelled: boolean
  /** The ids of its approvals, in the order of the log. */
  approvals: string[]
}

/**
 * The turns with no `result`, and whether the log holds a `run.start`. A
 * turn has no `result` when the log holds an entry with its turn id and no
 * `result` for it, so a turn cut before its `run.start` counts too. An
 * approval is pending when no `approval.update` names its id, wherever that
 * update is in the log.
 */
export function readLog(entries: readonly Entry[]): LogFacts {
  const turns = new Map<string, TurnSeen>()
  const answered = new Set<string>()
  let hasRunStart = false

  for (const entry of entries) {
    const { event } = entry
    if (event.type === "run.start") hasRunStart = true
    if (event.type === "approval.update") {
      const update = approvalUpdateEventSchema.safeParse(event)
      if (update.success) answered.add(update.data.id)
    }
    if (entry.turn === undefined) continue

    let seen = turns.get(entry.turn)
    if (seen === undefined) {
      seen = { hasResult: false, cancelled: false, approvals: [] }
      turns.set(entry.turn, seen)
    }
    if (event.type === "result") seen.hasResult = true
    if (event.type === "run.cancel") seen.cancelled = true
    if (event.type === "approval") {
      const approval = approvalEventSchema.safeParse(event)
      if (approval.success) seen.approvals.push(approval.data.id)
    }
  }

  const cut: CutTurn[] = []
  for (const [turn, seen] of turns) {
    if (seen.hasResult) continue
    cut.push({
      turn,
      cancelled: seen.cancelled,
      pendingApprovals: seen.approvals.filter((id) => !answered.has(id)),
    })
  }
  return { cut, hasRunStart }
}
