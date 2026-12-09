// Propose a ticket list (ticket loop spec 5.1 steps 1 to 4). The CLI and
// `POST /api/ticket-lists` both call `proposeTicketList`, so they refuse the
// same lists with the same reasons.

import pLimit from "p-limit"

import {
  insertTicketList,
  replacePendingItems,
  type NewTicketItem,
  type PinnedBlocker,
  type TicketList,
  type TicketListProposer,
  type TicketPick,
} from "../db/tickets"
import { ticketAgentOf, type Registry } from "../registry"
import {
  closedByMerge,
  maxIssuesPerRead,
  type IssueRead,
  type TicketReader,
} from "./github"
import { ticketListUrl } from "./notices"
import { ticketRevision } from "./revision"

import type { Db } from "../db/pool"
import type { Agent } from "../define"
import type { PickModel } from "../model-pick/router"
import type { NotificationChannel } from "../notify/channel"

/** The most tickets of one list. The dispatcher reads a list in one query. */
export const maxTicketsPerList = maxIssuesPerRead

const repositoryPattern = /^[\w.-]+\/[\w.-]+$/

export type ProposeDeps = {
  db: Db
  registry: Pick<Registry, "agents">
  reader: TicketReader
  /** With none, push is off and the list waits in the console. */
  channel?: NotificationChannel
  /**
   * The router of the model pick (model pick spec 6). With none, or for an
   * agent with no `modelPick`, the tickets get no pick.
   */
  pickModel?: PickModel
  log?: (message: string) => void
}

// The router calls of one list that run at one time (model pick spec 6).
const pickConcurrency = 4

/**
 * Picks the model of each ticket, at most 4 at a time. The router never
 * throws for its own failure, so a ticket always gets a pick.
 */
async function pickTickets(
  pickModel: PickModel,
  agent: Agent,
  repository: string,
  items: NewTicketItem[],
): Promise<NewTicketItem[]> {
  const limit = pLimit(pickConcurrency)
  return Promise.all(
    items.map((item) =>
      limit(async () => {
        const pick = await pickModel(
          agent,
          {
            text: `${item.title}\n\n${item.body}`,
            repository,
            trigger: "ticket",
          },
          "ticket",
        )
        return {
          ...item,
          pick: {
            model: pick.model,
            effort: pick.effort,
            modelPickId: pick.id,
          },
        }
      }),
    ),
  )
}

export type ProposeRequest = {
  /** `owner/name`. */
  repository: string
  specIssue: number
  /** In list order. */
  issues: readonly number[]
  /**
   * `blockers`: each ticket comes after its blockers in the list, and else
   * keeps its place in `issues`. The default keeps `issues` as given.
   */
  order?: "given" | "blockers"
  /** The default is `owner`. The dispatcher proposes as `service`. */
  proposedBy?: TicketListProposer
}

/** GitHub failed, so propose could not read the issues. */
export class TicketReadError extends Error {
  constructor(repository: string, cause: unknown) {
    super(
      `The service could not read the issues of ${repository} from GitHub: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    )
    this.name = "TicketReadError"
  }
}

export type ProposeResult =
  | { proposed: true; list: TicketList }
  /** Each reason is one sentence for the owner. */
  | { proposed: false; reasons: string[] }

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`
}

// The request on its own, before any read of GitHub.
function requestReasons(request: ProposeRequest): string[] {
  const reasons: string[] = []
  if (!repositoryPattern.test(request.repository)) {
    reasons.push(`The repository "${request.repository}" is not "owner/name".`)
  }
  const numbers = [request.specIssue, ...request.issues]
  if (numbers.some((number) => !Number.isSafeInteger(number) || number < 1)) {
    reasons.push("Each issue number must be a whole number of 1 or more.")
  }
  if (request.issues.length === 0) {
    reasons.push("The list needs at least one issue.")
  }
  if (request.issues.length > maxTicketsPerList) {
    reasons.push(
      `A list takes ${maxTicketsPerList} issues at most, not ${request.issues.length}.`,
    )
  }
  const seen = new Set<number>()
  for (const number of request.issues) {
    if (seen.has(number)) reasons.push(`The issue #${number} is named twice.`)
    seen.add(number)
  }
  return reasons
}

/**
 * Why an issue cannot be a ticket of the list, or null when it can (spec 5.1
 * step 3). A blocker outside the list must be done as 5.4 says, so a ticket
 * never waits on work that the list does not hold and that never shipped.
 */
export function ticketReason(
  number: number,
  issue: IssueRead | null,
  context: { repository: string; specIssue: number; listed: Set<number> },
): string | null {
  if (number === context.specIssue) {
    return `#${number} is the spec issue, so it cannot be a ticket.`
  }
  if (issue === null) {
    return `#${number} is not an issue of ${context.repository}, or the App cannot read it.`
  }
  if (issue.state !== "OPEN") return `#${number} is closed.`
  if (issue.subIssues > 0) {
    return `#${number} has ${plural(issue.subIssues, "sub-issue")}, and an issue with sub-issues never runs.`
  }
  if (issue.hiddenBlockers > 0) {
    return `#${number} has ${plural(issue.hiddenBlockers, "blocker")} that the App cannot read.`
  }
  const home = context.repository.toLowerCase()
  for (const blocker of issue.blockedBy) {
    const sameRepository = blocker.repository.toLowerCase() === home
    if (sameRepository && context.listed.has(blocker.number)) continue
    const name = sameRepository
      ? `#${blocker.number}`
      : `${blocker.repository}#${blocker.number}`
    if (blocker.state === "OPEN") {
      return `#${number} is blocked by ${name}, which is open and not in the list.`
    }
    if (!closedByMerge(blocker)) {
      return `#${number} is blocked by ${name}, which closed with no merged pull request into its default branch.`
    }
  }
  return null
}

/**
 * The tickets of the list that wait on each other in a ring, so none of them
 * can ever be ready. `blockers` holds the blockers in the list of each ticket.
 */
export function blockerRings(blockers: Map<number, number[]>): number[][] {
  const rings: number[][] = []
  const done = new Set<number>()
  const path: number[] = []
  const onPath = new Set<number>()
  function visit(ticket: number): void {
    if (onPath.has(ticket)) {
      rings.push(path.slice(path.indexOf(ticket)))
      return
    }
    if (done.has(ticket)) return
    path.push(ticket)
    onPath.add(ticket)
    for (const next of blockers.get(ticket) ?? []) visit(next)
    path.pop()
    onPath.delete(ticket)
    done.add(ticket)
  }
  for (const ticket of blockers.keys()) visit(ticket)
  return rings
}

/**
 * The tickets with each one after its blockers in the list. A ticket keeps
 * its place among the tickets that can come next. The list has no ring, as
 * propose refuses one first.
 */
export function blockerOrder<T extends { issueNumber: number }>(
  items: readonly T[],
  blockers: ReadonlyMap<number, readonly number[]>,
): T[] {
  const placed = new Set<number>()
  const left = [...items]
  const ordered: T[] = []
  while (left.length > 0) {
    const index = left.findIndex((item) =>
      (blockers.get(item.issueNumber) ?? []).every(
        (blocker) =>
          placed.has(blocker) || !left.some((o) => o.issueNumber === blocker),
      ),
    )
    // A ring keeps the rest in the given order.
    const [next] = left.splice(index === -1 ? 0 : index, 1)
    if (next === undefined) break
    placed.add(next.issueNumber)
    ordered.push(next)
  }
  return ordered
}

async function readAll(
  reader: TicketReader,
  repository: string,
  numbers: readonly number[],
): Promise<Map<number, IssueRead | null>> {
  const read = new Map<number, IssueRead | null>()
  for (let start = 0; start < numbers.length; start += maxIssuesPerRead) {
    const part = await reader.readIssues(
      repository,
      numbers.slice(start, start + maxIssuesPerRead),
    )
    for (const [number, issue] of part) read.set(number, issue)
  }
  return read
}

type Built =
  | { built: false; reasons: string[] }
  | {
      built: true
      agent: Agent
      /** Lower case: one spelling for every list. */
      repository: string
      /** In list order, with no pick yet. */
      items: NewTicketItem[]
    }

// Reads the issues and applies the refusal rules (spec 5.1 steps 1 to 3).
async function buildItems(
  deps: Pick<ProposeDeps, "registry" | "reader">,
  request: ProposeRequest,
): Promise<Built> {
  const early = requestReasons(request)
  if (early.length > 0) return { built: false, reasons: early }

  const named = ticketAgentOf(deps.registry, request.repository)
  if (named === undefined) {
    return {
      built: false,
      reasons: [
        `No agent has a tickets trigger that names ${request.repository}.`,
      ],
    }
  }
  // GitHub names are not case-sensitive, and the tables key a repository by
  // its text. One spelling for every list keeps one open list and one claim
  // for each ticket, also after the trigger changes the case.
  const repository = named.repository.toLowerCase()

  let read: Map<number, IssueRead | null>
  try {
    read = await readAll(deps.reader, repository, [
      ...new Set([request.specIssue, ...request.issues]),
    ])
  } catch (error) {
    throw new TicketReadError(repository, error)
  }
  const reasons: string[] = []
  if (!read.get(request.specIssue)) {
    reasons.push(
      `The spec issue #${request.specIssue} is not an issue of ${repository}, or the App cannot read it.`,
    )
  }
  const context = {
    repository,
    specIssue: request.specIssue,
    listed: new Set(request.issues),
  }
  const items: NewTicketItem[] = []
  for (const number of request.issues) {
    const issue = read.get(number) ?? null
    const reason = ticketReason(number, issue, context)
    if (reason !== null) {
      reasons.push(reason)
      continue
    }
    if (issue === null) continue
    items.push({
      issueNumber: number,
      nodeId: issue.nodeId,
      title: issue.title,
      body: issue.body,
      blockedBy: issue.blockedBy.map((blocker) => ({
        nodeId: blocker.nodeId,
        repository: blocker.repository,
        number: blocker.number,
      })),
    })
  }
  const inList = new Map(
    items.map((item) => [
      item.issueNumber,
      item.blockedBy
        .filter((blocker) => blocker.repository.toLowerCase() === repository)
        .map((blocker) => blocker.number),
    ]),
  )
  for (const ring of blockerRings(inList)) {
    const names = [...ring, ring[0]].map((number) => `#${number}`)
    reasons.push(
      `${names[0]} waits on itself through ${names.join(" → ")}, so it can never run.`,
    )
  }
  if (reasons.length > 0) return { built: false, reasons }
  return {
    built: true,
    agent: named.agent,
    repository,
    items: request.order === "blockers" ? blockerOrder(items, inList) : items,
  }
}

// The tickets with the pick of the router, when the agent has one. A ticket
// in `kept` with the same title and body keeps its pick.
async function withPicks(
  deps: Pick<ProposeDeps, "pickModel">,
  built: { agent: Agent; repository: string; items: NewTicketItem[] },
  kept: ReadonlyMap<string, TicketPick> = new Map(),
): Promise<NewTicketItem[]> {
  if (deps.pickModel === undefined || built.agent.modelPick === undefined) {
    return built.items
  }
  const fresh = built.items.filter(
    (item) => !kept.has(ticketRevision(item.title, item.body)),
  )
  const picked = new Map(
    (
      await pickTickets(deps.pickModel, built.agent, built.repository, fresh)
    ).map((item) => [item.issueNumber, item.pick]),
  )
  return built.items.map((item) => {
    const pick =
      kept.get(ticketRevision(item.title, item.body)) ??
      picked.get(item.issueNumber)
    return pick === undefined ? item : { ...item, pick }
  })
}

/**
 * Reads the issues, applies the refusal rules, stores the list as `pending`
 * and sends one push. It throws when GitHub or the database fails. A push
 * that fails goes to the log, as the list is stored and the console shows it.
 */
export async function proposeTicketList(
  deps: ProposeDeps,
  request: ProposeRequest,
): Promise<ProposeResult> {
  const built = await buildItems(deps, request)
  if (!built.built) return { proposed: false, reasons: built.reasons }
  const { repository, items } = built
  const proposedBy = request.proposedBy ?? "owner"
  const list = await insertTicketList(deps.db, {
    repository,
    specIssue: request.specIssue,
    proposedBy,
    items: await withPicks(deps, built),
  })
  if (deps.channel) {
    await deps.channel
      .send({
        title: `Approve ${plural(items.length, "ticket")} for ${repository}?`,
        body:
          proposedBy === "service"
            ? `Spec issue #${request.specIssue}. The service proposed its open sub-issues.`
            : `Spec issue #${request.specIssue}.`,
        url: ticketListUrl(list.id),
      })
      .catch((error: unknown) => {
        deps.log?.(
          `The push of ticket list ${list.id} failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      })
  }
  return { proposed: true, list }
}

export type RefreshResult =
  | { refreshed: true; list: TicketList }
  /** The tickets, their order, text and blockers are as in the list. */
  | { refreshed: false; unchanged: true }
  /** A refusal rule, or the owner answered the list, or another change came first. */
  | { refreshed: false; unchanged: false; reasons: string[] }

function blockerKey(blocker: PinnedBlocker): string {
  return `${blocker.repository.toLowerCase()}#${blocker.number}`
}

function sameBlockers(
  a: readonly PinnedBlocker[],
  b: readonly PinnedBlocker[],
): boolean {
  const left = a.map(blockerKey).toSorted()
  const right = b.map(blockerKey).toSorted()
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  )
}

// True when the new tickets are the tickets of the list: the same issues in
// the same order, with the same title, body and blockers.
function sameItems(list: TicketList, items: readonly NewTicketItem[]): boolean {
  return (
    list.items.length === items.length &&
    list.items.every((old, index) => {
      const item = items[index]
      return (
        item !== undefined &&
        old.issueNumber === item.issueNumber &&
        old.revision === ticketRevision(item.title, item.body) &&
        sameBlockers(old.blockedBy, item.blockedBy)
      )
    })
  )
}

/**
 * Puts these issues in a pending list in place, with the same refusal rules
 * as a propose (spec 5.1.1), when the tickets, their order, text or blockers
 * differ from the list. The list keeps its id, its version goes up, and no
 * push goes out: the owner has the push of the propose. A ticket with the
 * same title and body keeps its pick. It throws when GitHub or the database
 * fails.
 */
export async function refreshTicketList(
  deps: ProposeDeps,
  list: TicketList,
  issues: readonly number[],
): Promise<RefreshResult> {
  const built = await buildItems(deps, {
    repository: list.repository,
    specIssue: list.specIssue,
    issues,
    order: "blockers",
  })
  if (!built.built) {
    return { refreshed: false, unchanged: false, reasons: built.reasons }
  }
  if (sameItems(list, built.items)) return { refreshed: false, unchanged: true }
  const kept = new Map<string, TicketPick>()
  for (const item of list.items) {
    if (item.model === null || item.effort === null) continue
    if (item.modelPickId === null) continue
    kept.set(item.revision, {
      model: item.model,
      effort: item.effort,
      modelPickId: item.modelPickId,
    })
  }
  const stored = await replacePendingItems(
    deps.db,
    list,
    await withPicks(deps, built, kept),
  )
  if (stored === null) {
    return {
      refreshed: false,
      unchanged: false,
      reasons: [`The list ${list.id} is no longer pending at its version.`],
    }
  }
  return { refreshed: true, list: stored }
}
