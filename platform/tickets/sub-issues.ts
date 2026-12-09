// The sub_issues webhook of the GitHub App (ticket loop spec 5.1.1, 5.2.1).
// A sub-issue change of a spec with the ready label schedules its propose
// 15s after the last change, and cancels a live run that the label of the
// spec started while it was still a lone issue.
//
// The payload, read on 2026-12-09 from the GitHub page "Webhook events and
// payloads" (sub_issues) and the octokit webhook schemas:
// https://docs.github.com/en/webhooks/webhook-events-and-payloads#sub_issues
//
// - The App needs Issues (read) and the "Sub-issues" event.
// - The actions are sub_issue_added, sub_issue_removed (sent on the parent),
//   parent_issue_added and parent_issue_removed (sent on the child). One
//   change sends one of each, with two delivery ids.
// - It has no top-level `issue`. sub_issue_* has `parent_issue` (required),
//   `sub_issue` and `sub_issue_repo`, and `repository` is the repository of
//   the parent. parent_issue_* has `sub_issue` (required), `parent_issue` and
//   `parent_issue_repo`, and `repository` is the repository of the child.
//
// Each step here can run twice for one change, so each one is idempotent: the
// schedule moves one job per spec, and a cancel of a run that ended is a
// no-op. That way the change applies once, and a lost delivery of the pair
// changes nothing.

import { CancelError, type Canceller } from "../controls/cancel"
import {
  liveIssueRuns,
  scheduleSpecPropose,
  watchSpec,
} from "../db/ticket-watches"
import {
  issueLabelTriggers,
  ticketRepositories,
  ticketsAnyRepository,
} from "../define/triggers"
import { ticketAgentOf, type Registry } from "../registry"
import { readyLabels } from "./ready"

import type { Db } from "../db/pool"

/**
 * The wait after the last sub-issue change before the propose. Round 1 data
 * (2026-12-09): /to-tickets added the 3 sub-issues of a spec within 5s. 15s
 * is 3 times that spread, so a slower run of /to-tickets still lands in one
 * list, and the owner sees the list well inside a minute.
 */
export const proposeDelayMs = 15_000

/** Why a run on a spec ends (spec 5.2.1). */
export const becameSpecReason = "the issue became a spec"

const actions = [
  "sub_issue_added",
  "sub_issue_removed",
  "parent_issue_added",
  "parent_issue_removed",
] as const

type SubIssueAction = (typeof actions)[number]

/** One sub-issue change, as the parent sees it. */
export type SubIssueChange = {
  action: SubIssueAction
  /** True when a sub-issue came: the parent is a spec now. */
  added: boolean
  /** `owner/name` of the parent issue. */
  repository: string
  parent: { number: number; open: boolean; labels: string[] }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null
}

function fullName(value: unknown): string | null {
  const name = record(value)?.full_name
  return typeof name === "string" ? name : null
}

function labelNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((label) => {
    if (typeof label === "string") return [label]
    const name = record(label)?.name
    return typeof name === "string" ? [name] : []
  })
}

/**
 * Reads a sub_issues payload. Null for another shape, and for a
 * parent_issue_* delivery with no parent issue: its pair on the parent
 * carries it.
 */
export function readSubIssueChange(body: unknown): SubIssueChange | null {
  const payload = record(body)
  if (payload === null) return null
  const action = actions.find((one) => one === payload.action)
  if (action === undefined) return null
  const parent = record(payload.parent_issue)
  if (parent === null || typeof parent.number !== "number") return null
  const repository = action.startsWith("sub_issue_")
    ? fullName(payload.repository)
    : (fullName(payload.parent_issue_repo) ?? fullName(payload.repository))
  if (repository === null) return null
  return {
    action,
    added: action.endsWith("_added"),
    repository,
    parent: {
      number: parent.number,
      open: parent.state === "open",
      labels: labelNames(parent.labels),
    },
  }
}

export type SubIssueDeps = {
  db: Db
  registry: Pick<Registry, "agents">
  canceller: Pick<Canceller, "cancel">
  /** The debounce of the propose. The default is `proposeDelayMs`. */
  delayMs?: number
  log: (message: string) => void
}

export type SubIssueOutcome =
  | { kind: "ignored" }
  | {
      kind: "scheduled"
      repository: string
      specIssue: number
      cancelled: number[]
    }

/**
 * The steps of one sub_issues delivery. A parent with no ready label of the
 * ticket agent of its repository, or a closed one, changes nothing. The
 * propose checks later that the owner added the label.
 */
export async function receiveSubIssues(
  deps: SubIssueDeps,
  body: unknown,
): Promise<SubIssueOutcome> {
  const change = readSubIssueChange(body)
  if (change === null || !change.parent.open) return { kind: "ignored" }
  const found = ticketAgentOf(deps.registry, change.repository)
  if (found === undefined) return { kind: "ignored" }
  const labels = readyLabels(found.label)
  const labeled = change.parent.labels.some((name) =>
    labels.includes(name.toLowerCase()),
  )
  if (!labeled) return { kind: "ignored" }

  const key = change.repository.toLowerCase()
  const specIssue = change.parent.number
  const cancelled = change.added
    ? await cancelLabelRuns(deps, change.repository, specIssue, labels)
    : []
  // The watch row makes the tick the fallback for a lost job, also for a
  // tickets trigger that names no repository.
  await watchSpec(deps.db, key, specIssue)
  await scheduleSpecPropose(
    deps.db,
    { repository: key, specIssue },
    deps.delayMs ?? proposeDelayMs,
  )
  return { kind: "scheduled", repository: key, specIssue, cancelled }
}

// A lone issue with the shared label started a run at once. Now it has a
// sub-issue, so the ticket loop owns it, and that run ends (spec 5.2.1). As
// with a new label (`issueLabel` in ../define/triggers.ts), only the ticket
// loop of the same agent takes the issue: the run of an agent with no
// tickets trigger for the repository goes on.
async function cancelLabelRuns(
  deps: SubIssueDeps,
  repository: string,
  issue: number,
  labels: readonly string[],
): Promise<number[]> {
  const cancelled: number[] = []
  for (const live of await liveIssueRuns(deps.db, repository, issue)) {
    const agent = deps.registry
      .agents()
      .find((candidate) => candidate.id === live.agentId)
    if (agent === undefined) continue
    const covers =
      ticketsAnyRepository(agent.triggers) ||
      ticketRepositories(agent.triggers).some(
        (name) => name.toLowerCase() === repository.toLowerCase(),
      )
    const shared = issueLabelTriggers(agent.triggers).some((trigger) =>
      labels.includes(trigger.label.toLowerCase()),
    )
    if (!covers || !shared) continue
    try {
      await deps.canceller.cancel(live.id)
    } catch (error) {
      // The run ended in the meantime, as on the second delivery of a pair.
      if (error instanceof CancelError) continue
      throw error
    }
    deps.log(
      `Run #${live.number} of ${live.agentId} on ${repository}#${issue} is cancelled: ${becameSpecReason}. The service proposes its sub-issues.`,
    )
    cancelled.push(live.number)
  }
  return cancelled
}
