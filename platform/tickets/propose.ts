// Propose a ticket list (ticket loop spec 5.1 steps 1 to 4). The CLI and
// `POST /api/ticket-lists` both call `proposeTicketList`, so they refuse the
// same lists with the same reasons.

import {
  insertTicketList,
  type NewTicketItem,
  type TicketList,
} from "../db/tickets"
import type { Db } from "../db/pool"
import type { NotificationChannel } from "../notify/channel"
import { ticketAgentOf, type Registry } from "../registry"
import {
  closedByMerge,
  maxIssuesPerRead,
  type IssueRead,
  type TicketReader,
} from "./github"

/** The most tickets of one list. The dispatcher reads a list in one query. */
export const maxTicketsPerList = maxIssuesPerRead

const repositoryPattern = /^[\w.-]+\/[\w.-]+$/

export type ProposeDeps = {
  db: Db
  registry: Pick<Registry, "agents">
  reader: TicketReader
  /** With none, push is off and the list waits in the console. */
  channel?: NotificationChannel
  log?: (message: string) => void
}

export type ProposeRequest = {
  /** `owner/name`. */
  repository: string
  specIssue: number
  /** In list order. */
  issues: readonly number[]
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
      `A list takes ${maxTicketsPerList} issues at most, not ${request.issues.length}.`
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
  context: { repository: string; specIssue: number; listed: Set<number> }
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

async function readAll(
  reader: TicketReader,
  repository: string,
  numbers: readonly number[]
): Promise<Map<number, IssueRead | null>> {
  const read = new Map<number, IssueRead | null>()
  for (let start = 0; start < numbers.length; start += maxIssuesPerRead) {
    const part = await reader.readIssues(
      repository,
      numbers.slice(start, start + maxIssuesPerRead)
    )
    for (const [number, issue] of part) read.set(number, issue)
  }
  return read
}

/**
 * Reads the issues, applies the refusal rules, stores the list as `pending`
 * and sends one push. It throws when GitHub or the database fails. A push
 * that fails goes to the log, as the list is stored and the console shows it.
 */
export async function proposeTicketList(
  deps: ProposeDeps,
  request: ProposeRequest
): Promise<ProposeResult> {
  const early = requestReasons(request)
  if (early.length > 0) return { proposed: false, reasons: early }

  const named = ticketAgentOf(deps.registry, request.repository)
  if (named === undefined) {
    return {
      proposed: false,
      reasons: [
        `No agent has a tickets trigger that names ${request.repository}.`,
      ],
    }
  }
  // The name as the trigger writes it, so each list of one repository has
  // one spelling.
  const repository = named.repository

  const read = await readAll(deps.reader, repository, [
    ...new Set([request.specIssue, ...request.issues]),
  ])
  const reasons: string[] = []
  if (!read.get(request.specIssue)) {
    reasons.push(
      `The spec issue #${request.specIssue} is not an issue of ${repository}, or the App cannot read it.`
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
  if (reasons.length > 0) return { proposed: false, reasons }

  const list = await insertTicketList(deps.db, {
    repository,
    specIssue: request.specIssue,
    items,
  })
  if (deps.channel) {
    await deps.channel
      .send({
        title: `Approve ${plural(items.length, "ticket")} for ${repository}?`,
        body: `Spec issue #${request.specIssue}.`,
        url: "/",
      })
      .catch((error: unknown) => {
        deps.log?.(
          `The push of ticket list ${list.id} failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      })
  }
  return { proposed: true, list }
}
