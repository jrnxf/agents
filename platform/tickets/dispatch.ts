// The dispatcher of the ticket loop (ticket loop spec 5.2): a queue cron job
// that runs every minute and makes no model call. At each tick, for each
// repository with an approved list or a claim at `pr_open`, it reads the
// tickets and the pull requests from GitHub in one query (criterion 77). It
// moves each claim whose pull request merged or closed (spec 5.3), stops the
// tickets that changed since approval, keeps one blocker card for each
// blocker that closed with no merge (spec 5.4), and claims the first ready
// ticket with its run when the loop has no live run (spec 5.3, 5.5).
//
// The move of a claim at the end of its run is in ../db/approvals.ts
// (`endRun`), and the retry of the owner is in ./retry.ts. Each tick first
// runs the watch of ./watch.ts: the fallback of the automatic propose of a
// labeled spec (spec 5.1.1), for a sub_issues delivery that never came.

import {
  claimTicket,
  closeEndedTicketList,
  hasLiveIssueRun,
  listOpenPullRequestClaims,
  listTicketClaims,
  listTicketLists,
  loopHasLiveRun,
  movePullRequestClaim,
  recordPullRequestChecks,
  recordTicketWaits,
  releasedBlockers,
  stopTicket,
  syncBlockerCards,
  type CardCloseReason,
  type ClaimResult,
  type OpenPullRequestClaim,
  type SeenBlocker,
  type TicketCard,
  type TicketClaim,
  type TicketItem,
  type TicketList,
} from "../db/tickets"
import { RunModelError, pickRunModel } from "../define/run-model"
import { runUrl } from "../notify/notifier"
import { ticketAgentOf, type Registry } from "../registry"
import { RunRejectedError, type Executor } from "../runs/executor"
import { claimMoveOnPullRequest, parsePullRequestUrl } from "./claim-moves"
import {
  closedByMerge,
  type BlockerRead,
  type IssueRead,
  type SpecGitHub,
  type TicketReader,
  type TickRead,
} from "./github"
import { blockerCardNotice, needsHumanNotice } from "./notices"
import { ticketStatus, type TicketStatus } from "./ready"
import { settleSpecs } from "./spec-close"
import { watchTickets, type WatchReport } from "./watch"

import type { Json } from "@jrnxf/agents/chat/protocol"

import type { Db } from "../db/pool"
import type { Agent, Effort } from "../define"
import type { PickModel } from "../model-pick/router"
import type { NotificationChannel } from "../notify/channel"

export const DISPATCH_TASK = "tickets:dispatch"

/** The waiting reason of a ticket that the owner paused (spec 5.2). */
export const pausedReason = "You paused it. Resume it to let it start."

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
  /**
   * The login whose add of the ready label of a spec counts
   * (`GITHUB_OWNER_LOGIN`), for the watch (spec 5.1.1).
   */
  ownerLogin: string
  /** With none, push is off and the console shows the claims and cards. */
  channel?: NotificationChannel
  /** The router of the picks of a list that the service proposes. */
  pickModel?: PickModel
  /** With none, the service leaves the spec issue of a closed list open. */
  specs?: SpecGitHub
  log?: (message: string) => void
}

export type DispatchReport = {
  /** The status of each ticket that was read, by list id and issue number. */
  statuses: Map<string, Map<number, TicketStatus>>
  /** The claim of this tick. A tick claims one ticket at most. */
  claimed: TicketClaim | null
  /** The tickets that stopped at this tick, as changed since approval. */
  stopped: { listId: string; issueNumber: number; reason: string }[]
  /** The claims at `pr_open` that moved at this tick. */
  moved: TicketClaim[]
  /** The blocker cards that ask the owner from this tick on. */
  cards: TicketCard[]
  /** The lists that ended at this tick: each ticket is done or cancelled. */
  closed: string[]
  /** The repositories whose read failed. The next tick reads them again. */
  failed: string[]
  /** The lists that the watch proposed. */
  watch: WatchReport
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

// How a blocker closed, when no merged pull request closed it. Null for a
// blocker that is open, or done by a merge: it asks no card, and ends one.
function closeOf(blocker: BlockerRead): CardCloseReason | null {
  if (blocker.state === "OPEN" || closedByMerge(blocker)) return null
  if (blocker.stateReason === "NOT_PLANNED") return "not_planned"
  if (blocker.stateReason === "DUPLICATE") return "duplicate"
  return "no_merged_pull_request"
}

// The blockers of the open tickets that wait in a list, each one once.
function seenBlockers(
  items: readonly TicketItem[],
  read: TickRead["issues"],
  statuses: ReadonlyMap<number, TicketStatus>,
): SeenBlocker[] {
  const seen = new Map<string, SeenBlocker>()
  for (const item of items) {
    if (statuses.get(item.issueNumber)?.kind === "changed") continue
    const issue: IssueRead | null = read.get(item.issueNumber) ?? null
    if (issue === null || issue.state !== "OPEN") continue
    for (const blocker of issue.blockedBy) {
      if (seen.has(blocker.nodeId)) continue
      seen.set(blocker.nodeId, {
        nodeId: blocker.nodeId,
        repository: blocker.repository,
        number: blocker.number,
        closed: closeOf(blocker),
      })
    }
  }
  return [...seen.values()]
}

/** One tick of the dispatcher. It throws only when the database fails. */
export async function dispatchTickets(
  deps: DispatchDeps,
): Promise<DispatchReport> {
  const { db, reader } = deps
  const log = deps.log ?? ((message: string) => console.warn(message))
  const report: DispatchReport = {
    statuses: new Map(),
    claimed: null,
    stopped: [],
    moved: [],
    cards: [],
    closed: [],
    failed: [],
    watch: await watchTickets({
      db,
      registry: deps.registry,
      reader,
      ownerLogin: deps.ownerLogin,
      ...(deps.channel === undefined ? {} : { channel: deps.channel }),
      ...(deps.pickModel === undefined ? {} : { pickModel: deps.pickModel }),
      log,
    }),
  }

  async function push(
    notice: { title: string; body: string; url: string },
    what: string,
  ): Promise<void> {
    if (!deps.channel) return
    await deps.channel.send(notice).catch((error: unknown) => {
      log(`The push of ${what} failed: ${describeError(error)}`)
    })
  }

  if (deps.specs) await settleSpecs({ db, github: deps.specs, log })

  // The oldest approval first. A repository has one approved list for each
  // spec, so the list approved first claims first.
  const lists = (await listTicketLists(db, { state: "approved" })).toSorted(
    (a, b) => (a.answeredAt?.getTime() ?? 0) - (b.answeredAt?.getTime() ?? 0),
  )
  // A claim at `pr_open` moves also when no approved list holds its ticket
  // now, as when a newer list replaced its list.
  const pullRequestClaims = await listOpenPullRequestClaims(db)
  if (lists.length === 0 && pullRequestClaims.length === 0) return report
  const repositories = [
    ...new Set([
      ...lists.map((list) => list.repository),
      ...pullRequestClaims.map((claim) => claim.repository),
    ]),
  ]
  const listsOf = new Map<string, TicketList[]>()
  for (const list of lists) {
    listsOf.set(list.repository, [
      ...(listsOf.get(list.repository) ?? []),
      list,
    ])
  }
  const claims = new Set(
    (
      await listTicketClaims(db, [...new Set(lists.map((l) => l.repository))])
    ).map((claim) => claimKey(claim.repository, claim.issueNumber)),
  )
  const released = await releasedBlockers(
    db,
    lists.map((list) => list.id),
  )
  // A claim under the lock checks again. This read only saves a claim try.
  let busy = await loopHasLiveRun(db)

  for (const repository of repositories) {
    // The open lists of the repository, each with its tickets that wait.
    const live: { list: TicketList; open: TicketItem[] }[] = []
    for (const list of listsOf.get(repository) ?? []) {
      if (await closeEndedTicketList(db, list.id)) {
        report.closed.push(list.id)
        continue
      }
      const open = list.items.filter(
        (item) =>
          item.cancelledAt === null &&
          item.stoppedAt === null &&
          !claims.has(claimKey(repository, item.issueNumber)),
      )
      if (open.length > 0) live.push({ list, open })
    }
    // One read for the repository. A ticket in two lists is read once.
    const numbers = [
      ...new Set(live.flatMap(({ open }) => open.map((i) => i.issueNumber))),
    ]
    const pulls = new Map<number, OpenPullRequestClaim[]>()
    for (const claim of pullRequestClaims) {
      if (claim.repository !== repository) continue
      const number = parsePullRequestUrl(claim.prUrl)?.number
      if (number === undefined) {
        log(
          `The claim of ${repository}#${claim.issueNumber} has no pull request link.`,
        )
        continue
      }
      pulls.set(number, [...(pulls.get(number) ?? []), claim])
    }
    if (numbers.length === 0 && pulls.size === 0) continue

    let read: TickRead
    try {
      read = await reader.readTick(repository, numbers, [...pulls.keys()])
    } catch (error) {
      log(
        `The dispatcher could not read the tickets of ${repository}: ${describeError(error)}`,
      )
      report.failed.push(repository)
      continue
    }

    for (const [number, waiting] of pulls) {
      const pr = read.pullRequests.get(number) ?? null
      for (const claim of waiting) {
        const move = claimMoveOnPullRequest(
          { ...claim, prNumber: number },
          claim.agentId,
          repository,
          pr,
        )
        if (move === null || move.state === "pr_open") {
          // The pull request stays open: keep its check state for the
          // console.
          if (pr) await recordPullRequestChecks(db, claim, pr.checks)
          continue
        }
        const moved = await movePullRequestClaim(db, claim, move)
        if (moved === null) continue
        report.moved.push(moved)
        if (moved.state === "needs_human") {
          await push(
            needsHumanNotice(moved, runUrl(moved.runId)),
            `${repository}#${moved.issueNumber}`,
          )
        }
      }
    }

    // The ticket agent of the repository runs its tickets (spec 5.2).
    const found = ticketAgentOf(deps.registry, repository)
    // True when the agent cannot take a run now. The next tick tries again.
    let rejected = false
    for (const { list, open } of live) {
      const context = {
        repository,
        released: released.get(list.id) ?? new Set<string>(),
      }
      const statuses = new Map<number, TicketStatus>()
      report.statuses.set(list.id, statuses)
      const ready: TicketItem[] = []
      for (const item of open) {
        let status = ticketStatus(
          item,
          read.issues.get(item.issueNumber) ?? null,
          context,
        )
        // The owner paused the ticket in the console. The pause holds only
        // before the claim, and the ticket has none here (spec 5.2).
        if (status.kind !== "changed" && item.pausedAt !== null) {
          status = { kind: "waiting", reason: pausedReason }
        }
        // A run that the issue label trigger started before the issue joined
        // the list still works on it. The ticket waits for it to end, so one
        // label never runs two at once (spec 5.2.1).
        if (
          status.kind === "ready" &&
          (await hasLiveIssueRun(db, repository, item.issueNumber))
        ) {
          status = {
            kind: "waiting",
            reason:
              "An issue label run of this issue is still live. The ticket waits until it ends.",
          }
        }
        // With no ticket agent, nothing claims the ticket, so it is not ready.
        if (status.kind === "ready" && found === undefined) {
          status = {
            kind: "waiting",
            reason: `No agent has a tickets trigger that names ${repository}.`,
          }
        }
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

      // The console shows the reason of each ticket, so a card never says
      // ready while the dispatcher waits (spec 5.2).
      await recordTicketWaits(
        db,
        list.id,
        open.flatMap((item) => {
          const status = statuses.get(item.issueNumber)
          if (status === undefined || status.kind === "changed") return []
          return [
            {
              item,
              reason: status.kind === "waiting" ? status.reason : null,
            },
          ]
        }),
      )

      const cards = await syncBlockerCards(
        db,
        list.id,
        seenBlockers(open, read.issues, statuses),
      )
      for (const card of cards) {
        report.cards.push(card)
        // The dependents are the open tickets that a cancel drops, also those
        // that wait through others, so the push counts what the button does.
        await push(
          blockerCardNotice(card, card.dependents.length),
          `the blocker card ${card.id}`,
        )
      }

      if (
        busy ||
        rejected ||
        report.claimed !== null ||
        ready.length === 0 ||
        found === undefined
      ) {
        continue
      }
      const claimFrom = list
      // The first ready ticket in list order. A refusal for this ticket alone
      // (a claim or a cancel since the read) goes on to the next one.
      for (const item of ready) {
        const outcome: { result?: ClaimResult } = {}
        const pinned = pinnedPick(found.agent, item, log)
        try {
          await deps.executor.submitWith(
            {
              agentId: found.agent.id,
              input: runInput(claimFrom, item) as Json,
              repository,
              ...pinned,
            },
            async (run) => {
              outcome.result = await claimTicket(db, {
                listId: claimFrom.id,
                issueNumber: item.issueNumber,
                run,
              })
              return outcome.result.claimed ? outcome.result.run : null
            },
          )
        } catch (error) {
          // A database failure fails the tick.
          if (!(error instanceof RunRejectedError)) throw error
          // The agent cannot run (no env, or the service stops). The next tick
          // tries again.
          log(
            `The dispatcher could not claim #${item.issueNumber} of ${repository}: ${describeError(error)}`,
          )
          rejected = true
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
  }
  return report
}

/**
 * The pinned model and effort of a ticket (model pick spec 6), as the
 * executor takes them. The dispatcher makes no model call. A pinned model
 * that the agent no longer allows drops, and the run takes the first-stream
 * rule.
 */
function pinnedPick(
  agent: Agent,
  item: TicketItem,
  log: (line: string) => void,
): { model?: string; effort?: Effort; modelPickId?: string } {
  if (item.model === null) return {}
  try {
    pickRunModel(agent, item.model)
  } catch (error) {
    if (!(error instanceof RunModelError)) throw error
    log(
      `The pinned model of #${item.issueNumber} is not allowed now: ${error.message}`,
    )
    return {}
  }
  return {
    model: item.model,
    ...(item.effort === null ? {} : { effort: item.effort }),
    ...(item.modelPickId === null ? {} : { modelPickId: item.modelPickId }),
  }
}
