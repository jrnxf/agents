// The dispatcher of the ticket loop (ticket loop spec 5.2): a queue cron job
// that runs every minute and makes no model call. At each tick, for each
// repository with an approved list, it reads the tickets from GitHub in one
// query, stops the tickets that changed since approval, and claims the first
// ready ticket with its run when the loop has no live run (spec 5.3, 5.5).
//
// The claim states after `running` (`pr_open`, `needs_human`, `done`), the
// retry and the blocker card are not here.

import {
  claimTicket,
  closeEndedTicketList,
  listTicketClaims,
  listTicketLists,
  loopHasLiveRun,
  releasedBlockers,
  stopTicket,
  type ClaimResult,
  type TicketClaim,
  type TicketItem,
  type TicketList,
} from "../db/tickets"
import type { Db } from "../db/pool"
import type { Json } from "../runtime/events"
import { ticketAgentOf, type Registry } from "../registry"
import { RunRejectedError, type Executor } from "../runs/executor"
import type { TicketReader } from "./github"
import { ticketStatus, type TicketStatus } from "./ready"

export const DISPATCH_TASK = "tickets:dispatch"

/**
 * The crontab line of the dispatcher: every minute, one attempt, and no
 * backfill, as the next tick does the work of a missed one. The fixed job key
 * keeps one fire in the queue: a fire while one waits replaces it. The task
 * starts the tick beside the worker and skips a fire while a tick runs (see
 * ../triggers/queue.ts). The lock of the loop holds a claim apart from a
 * second process (spec 5.2).
 */
export const dispatchCrontab = `* * * * * ${DISPATCH_TASK} ?id=tickets-dispatch&jobKey=tickets-dispatch&max=1`

/**
 * The input of a ticket run (spec 5.1, 5.3). The title and the body are the
 * pinned ones that the owner approved, not the live text.
 */
export type TicketRunInput = {
  issue: {
    /** `owner/name`, in lower case. */
    repository: string
    number: number
    title: string
    body: string
  }
  /** 1 for a new claim. A retry of the owner adds 1. */
  attempt: number
}

export type DispatchDeps = {
  db: Db
  registry: Pick<Registry, "agents">
  reader: TicketReader
  executor: Pick<Executor, "submitWith">
  /** The login whose add of the ready label counts (`GITHUB_OWNER_LOGIN`). */
  ownerLogin: string
  log?: (message: string) => void
}

export type DispatchReport = {
  /** The status of each ticket that was read, by list id and issue number. */
  statuses: Map<string, Map<number, TicketStatus>>
  /** The claim of this tick. A tick claims one ticket at most. */
  claimed: TicketClaim | null
  /** The tickets that stopped at this tick, as changed since approval. */
  stopped: { listId: string; issueNumber: number; reason: string }[]
  /** The lists that ended at this tick: each ticket is done or cancelled. */
  closed: string[]
  /** The repositories whose read failed. The next tick reads them again. */
  failed: string[]
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function claimKey(repository: string, issueNumber: number): string {
  return `${repository.toLowerCase()}#${issueNumber}`
}

function runInput(list: TicketList, item: TicketItem): TicketRunInput {
  return {
    issue: {
      repository: list.repository,
      number: item.issueNumber,
      title: item.title,
      body: item.body,
    },
    attempt: 1,
  }
}

/** One tick of the dispatcher. It throws only when the database fails. */
export async function dispatchTickets(
  deps: DispatchDeps
): Promise<DispatchReport> {
  const { db, reader } = deps
  const log = deps.log ?? ((message: string) => console.warn(message))
  const report: DispatchReport = {
    statuses: new Map(),
    claimed: null,
    stopped: [],
    closed: [],
    failed: [],
  }
  // The oldest approval first. A repository has one approved list.
  const lists = (await listTicketLists(db, { state: "approved" })).toSorted(
    (a, b) => (a.answeredAt?.getTime() ?? 0) - (b.answeredAt?.getTime() ?? 0)
  )
  if (lists.length === 0) return report
  const claims = new Set(
    (
      await listTicketClaims(db, [...new Set(lists.map((l) => l.repository))])
    ).map((claim) => claimKey(claim.repository, claim.issueNumber))
  )
  const released = await releasedBlockers(
    db,
    lists.map((list) => list.id)
  )
  // A claim under the lock checks again. This read only saves a claim try.
  let busy = await loopHasLiveRun(db)

  for (const list of lists) {
    if (await closeEndedTicketList(db, list.id)) {
      report.closed.push(list.id)
      continue
    }
    const open = list.items.filter(
      (item) =>
        item.cancelledAt === null &&
        item.stoppedAt === null &&
        !claims.has(claimKey(list.repository, item.issueNumber))
    )
    if (open.length === 0) continue

    let read
    try {
      read = await reader.readIssues(
        list.repository,
        open.map((item) => item.issueNumber)
      )
    } catch (error) {
      log(
        `The dispatcher could not read the tickets of ${list.repository}: ${describeError(error)}`
      )
      report.failed.push(list.repository)
      continue
    }

    const context = {
      repository: list.repository,
      ownerLogin: deps.ownerLogin,
      released: released.get(list.id) ?? new Set<string>(),
    }
    const statuses = new Map<number, TicketStatus>()
    report.statuses.set(list.id, statuses)
    const ready: TicketItem[] = []
    for (const item of open) {
      const status = ticketStatus(
        item,
        read.get(item.issueNumber) ?? null,
        context
      )
      statuses.set(item.issueNumber, status)
      if (status.kind === "ready") ready.push(item)
      if (status.kind !== "changed") continue
      const stop = {
        listId: list.id,
        issueNumber: item.issueNumber,
        reason: status.reason,
      }
      if (await stopTicket(db, stop)) report.stopped.push(stop)
    }

    if (busy || report.claimed !== null || ready.length === 0) continue
    const found = ticketAgentOf(deps.registry, list.repository)
    if (found === undefined) {
      log(
        `No agent has a tickets trigger that names ${list.repository}, so its list claims no ticket.`
      )
      continue
    }
    // The first ready ticket in list order. A refusal for this ticket alone
    // (a claim or a cancel since the read) goes on to the next one.
    for (const item of ready) {
      const outcome: { result?: ClaimResult } = {}
      try {
        await deps.executor.submitWith(
          { agentId: found.agent.id, input: runInput(list, item) as Json },
          async (run) => {
            outcome.result = await claimTicket(db, {
              listId: list.id,
              issueNumber: item.issueNumber,
              run,
            })
            return outcome.result.claimed ? outcome.result.run : null
          }
        )
      } catch (error) {
        // A database failure fails the tick.
        if (!(error instanceof RunRejectedError)) throw error
        // The agent cannot run (no env, or the service stops). The next tick
        // tries again.
        log(
          `The dispatcher could not claim #${item.issueNumber} of ${list.repository}: ${describeError(error)}`
        )
        break
      }
      const result = outcome.result
      if (result === undefined) break
      if (result.claimed) {
        report.claimed = result.claim
        busy = true
        break
      }
      if (result.reason === "busy") {
        busy = true
        break
      }
      if (result.reason === "not_approved") break
    }
  }
  return report
}
