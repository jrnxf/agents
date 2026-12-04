// The queries of the ticket loop (ticket loop spec 5.1, 5.3): the lists with
// their pinned tickets, the lock of the loop, and the claim of a ticket with
// its run. The dispatcher, the GitHub reads and the routes live in
// platform/tickets/ and call these.

import type { PoolClient } from "pg"

import { ticketRevision } from "../tickets/revision"
import type { Db } from "./pool"
import { createRunIn, inTransaction, type NewRun, type RunRecord } from "./runs"

// The advisory lock of the loop. A claim and a retry take it for their
// transaction, so two ticks cannot each claim a ticket (spec 5.2). The number
// differs from the lock of the service in ./triggers.ts.
const LOOP_LOCK_KEY = 7_204_190_114

export type TicketListState = "pending" | "approved" | "denied" | "closed"

export type TicketClaimState = "running" | "pr_open" | "needs_human" | "done"

/** A blocker of a ticket. It can be in another repository. */
export type PinnedBlocker = {
  nodeId: string
  /** `owner/repo`. */
  repository: string
  number: number
}

export type NewTicketItem = {
  issueNumber: number
  nodeId: string
  title: string
  body: string
  blockedBy: PinnedBlocker[]
}

export type NewTicketList = {
  /** `owner/repo`. */
  repository: string
  specIssue: number
  /** In list order: the dispatcher claims the first ready ticket. */
  items: NewTicketItem[]
}

export type TicketItem = NewTicketItem & {
  /** The order of the list, from 1. */
  position: number
  /** The SHA-256 of the title and the body (`ticketRevision`). */
  revision: string
  cancelledAt: Date | null
}

export type TicketList = {
  id: string
  repository: string
  specIssue: number
  state: TicketListState
  /** Goes up by 1 with each change. An answer must name it (spec 5.1). */
  version: number
  answerNote: string | null
  answeredAt: Date | null
  createdAt: Date
  closedAt: Date | null
  items: TicketItem[]
}

export type TicketClaim = {
  repository: string
  issueNumber: number
  /** The list that made the claim. */
  listId: string
  state: TicketClaimState
  /** The run of the current attempt. */
  runId: string
  attempt: number
  /** Why the ticket needs a human. Set only at `needs_human`. */
  reason: string | null
  prUrl: string | null
  createdAt: Date
  updatedAt: Date
}

/**
 * Why a claim did not happen. `claimed`: the ticket has a claim. `busy`: the
 * loop has a live run (spec 5.5). `not_approved`: the list is not approved.
 * `cancelled`: the owner dropped the ticket from the list.
 */
export type ClaimRefusal = "claimed" | "busy" | "not_approved" | "cancelled"

export type NewTicketClaim = {
  listId: string
  issueNumber: number
  /**
   * The run of the ticket. The claim sets its trigger. The caller builds its
   * input from the pinned title and body, with the attempt (1).
   */
  run: Omit<NewRun, "trigger" | "retryOf" | "fork">
}

export type ClaimResult =
  | { claimed: true; claim: TicketClaim; run: RunRecord }
  | { claimed: false; reason: ClaimRefusal }

type ListRow = {
  id: string
  repository: string
  spec_issue: number
  state: TicketListState
  version: number
  answer_note: string | null
  answered_at: Date | null
  created_at: Date
  closed_at: Date | null
}

type ItemRow = {
  issue_number: number
  position: number
  node_id: string
  revision: string
  title: string
  body: string
  blocked_by: PinnedBlocker[]
  cancelled_at: Date | null
}

type ClaimRow = {
  repository: string
  issue_number: number
  list_id: string
  state: TicketClaimState
  run_id: string
  attempt: number
  reason: string | null
  pr_url: string | null
  created_at: Date
  updated_at: Date
}

function toList(row: ListRow, items: ItemRow[]): TicketList {
  return {
    id: row.id,
    repository: row.repository,
    specIssue: row.spec_issue,
    state: row.state,
    version: row.version,
    answerNote: row.answer_note,
    answeredAt: row.answered_at,
    createdAt: row.created_at,
    closedAt: row.closed_at,
    items: items.map((item) => ({
      issueNumber: item.issue_number,
      position: item.position,
      nodeId: item.node_id,
      revision: item.revision,
      title: item.title,
      body: item.body,
      blockedBy: item.blocked_by,
      cancelledAt: item.cancelled_at,
    })),
  }
}

function toClaim(row: ClaimRow): TicketClaim {
  return {
    repository: row.repository,
    issueNumber: row.issue_number,
    listId: row.list_id,
    state: row.state,
    runId: row.run_id,
    attempt: row.attempt,
    reason: row.reason,
    prUrl: row.pr_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const itemColumns = `issue_number, position, node_id, revision, title, body,
  blocked_by, cancelled_at`

/**
 * Stores a `pending` list with its pinned tickets, in one transaction. A
 * pending list of the same repository closes with no answer: the newer list
 * replaces it, so the owner never answers a list that is out of date.
 */
export async function insertTicketList(
  db: Db,
  list: NewTicketList
): Promise<TicketList> {
  if (list.items.length === 0) {
    throw new Error("A ticket list needs at least one ticket.")
  }
  return inTransaction(db, async (client) => {
    // The lock keeps the close of the older list and an answer to it apart.
    await takeLoopLock(client)
    await client.query(
      `UPDATE ticket_lists
       SET state = 'closed', closed_at = now(), version = version + 1
       WHERE repository = $1 AND state = 'pending'`,
      [list.repository]
    )
    const { rows } = await client.query<ListRow>(
      `INSERT INTO ticket_lists (repository, spec_issue) VALUES ($1, $2)
       RETURNING *`,
      [list.repository, list.specIssue]
    )
    const row = rows[0]
    if (!row) throw new Error("The insert of the ticket list returned no row.")
    const items: ItemRow[] = []
    for (const [index, item] of list.items.entries()) {
      const inserted = await client.query<ItemRow>(
        `INSERT INTO ticket_list_items
           (list_id, issue_number, position, node_id, revision, title, body,
            blocked_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::json)
         RETURNING ${itemColumns}`,
        [
          row.id,
          item.issueNumber,
          index + 1,
          item.nodeId,
          ticketRevision(item.title, item.body),
          item.title,
          item.body,
          JSON.stringify(item.blockedBy),
        ]
      )
      const itemRow = inserted.rows[0]
      if (!itemRow) throw new Error("The insert of a ticket returned no row.")
      items.push(itemRow)
    }
    return toList(row, items)
  })
}

/** A list with its tickets in list order, or null. */
export async function getTicketList(
  db: Db,
  listId: string
): Promise<TicketList | null> {
  const [row] = await db.query<ListRow>(
    "SELECT * FROM ticket_lists WHERE id = $1",
    [listId]
  )
  if (!row) return null
  const items = await db.query<ItemRow>(
    `SELECT ${itemColumns} FROM ticket_list_items
     WHERE list_id = $1 ORDER BY position`,
    [listId]
  )
  return toList(row, items)
}

async function itemsOf(
  db: Db,
  listIds: readonly string[]
): Promise<Map<string, ItemRow[]>> {
  const byList = new Map<string, ItemRow[]>()
  if (listIds.length === 0) return byList
  const rows = await db.query<ItemRow & { list_id: string }>(
    `SELECT list_id, ${itemColumns} FROM ticket_list_items
     WHERE list_id = ANY($1::uuid[]) ORDER BY list_id, position`,
    [listIds]
  )
  for (const row of rows) {
    const items = byList.get(row.list_id) ?? []
    items.push(row)
    byList.set(row.list_id, items)
  }
  return byList
}

/**
 * The newest lists first, with their tickets. The limit leaves out only
 * denied and closed lists: a pending or approved list always shows, and a
 * repository has at most one of each.
 */
export async function listTicketLists(
  db: Db,
  options: { state?: TicketListState; limit?: number } = {}
): Promise<TicketList[]> {
  const rows = await db.query<ListRow>(
    `SELECT * FROM (
       SELECT *, row_number() OVER (ORDER BY created_at DESC, id) AS rank
       FROM ticket_lists
       WHERE $1::text IS NULL OR state = $1
     ) l
     WHERE rank <= $2 OR state IN ('pending', 'approved')
     ORDER BY created_at DESC, id`,
    [options.state ?? null, options.limit ?? 50]
  )
  const items = await itemsOf(
    db,
    rows.map((row) => row.id)
  )
  return rows.map((row) => toList(row, items.get(row.id) ?? []))
}

export type TicketListAnswer = {
  listId: string
  answer: "approve" | "deny"
  /** The version of the list that the owner saw. */
  version: number
  note?: string
}

/**
 * Why an answer did not apply. `answered`: the list is not pending any more,
 * so it was answered or closed. `changed`: the list has another version.
 */
export type AnswerRefusal = "not_found" | "answered" | "changed"

export type AnswerResult =
  | { answered: true; list: TicketList }
  | {
      answered: false
      reason: AnswerRefusal
      /** The state and version now, when the list exists. */
      state?: TicketListState
      version?: number
    }

/**
 * Approves or denies a pending list (spec 5.1). The answer must name the
 * version of the list. An approval closes the approved list of the same
 * repository first: a repository has one open list. The claims of the closed
 * list stay, so a ticket it claimed gets no second run.
 */
export async function answerTicketList(
  db: Db,
  answer: TicketListAnswer
): Promise<AnswerResult> {
  return inTransaction(db, async (client) => {
    // The lock orders the answer after a claim of the list that it closes,
    // and two approvals of one repository one after the other.
    await takeLoopLock(client)
    const { rows } = await client.query<ListRow>(
      "SELECT * FROM ticket_lists WHERE id = $1 FOR UPDATE",
      [answer.listId]
    )
    const row = rows[0]
    if (!row) return { answered: false, reason: "not_found" }
    if (row.state !== "pending") {
      return {
        answered: false,
        reason: "answered",
        state: row.state,
        version: row.version,
      }
    }
    if (row.version !== answer.version) {
      return {
        answered: false,
        reason: "changed",
        state: row.state,
        version: row.version,
      }
    }
    if (answer.answer === "approve") {
      await client.query(
        `UPDATE ticket_lists
         SET state = 'closed', closed_at = now(), version = version + 1
         WHERE repository = $1 AND state = 'approved'`,
        [row.repository]
      )
    }
    const { rows: updated } = await client.query<ListRow>(
      `UPDATE ticket_lists
       SET state = $2, answer_note = $3, answered_at = now(),
           version = version + 1
       WHERE id = $1
       RETURNING *`,
      [
        row.id,
        answer.answer === "approve" ? "approved" : "denied",
        answer.note ?? null,
      ]
    )
    const answered = updated[0]
    if (!answered) throw new Error("The answer of the list returned no row.")
    const { rows: items } = await client.query<ItemRow>(
      `SELECT ${itemColumns} FROM ticket_list_items
       WHERE list_id = $1 ORDER BY position`,
      [row.id]
    )
    return { answered: true, list: toList(answered, items) }
  })
}

/**
 * Takes the lock of the loop until the end of the open transaction of
 * `client`. A second caller waits for the commit or the rollback.
 */
export async function takeLoopLock(client: PoolClient): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock($1)", [LOOP_LOCK_KEY])
}

/** The claim of a ticket, or null. */
export async function getTicketClaim(
  db: Db,
  repository: string,
  issueNumber: number
): Promise<TicketClaim | null> {
  const [row] = await db.query<ClaimRow>(
    "SELECT * FROM ticket_claims WHERE repository = $1 AND issue_number = $2",
    [repository, issueNumber]
  )
  return row ? toClaim(row) : null
}

/**
 * Claims a ticket of a list and makes its `queued` run (spec 5.3). The claim,
 * the run counter and the run commit together or not at all. Under the lock
 * of the loop it checks again what a tick read before: the list is approved,
 * the ticket is not cancelled, the ticket has no claim, and the loop has no
 * live run. After the commit, the caller hands the run to the executor. If
 * the service stops first, `recover` starts the queued run.
 */
export async function claimTicket(
  db: Db,
  claim: NewTicketClaim
): Promise<ClaimResult> {
  return inTransaction(db, async (client) => {
    await takeLoopLock(client)
    // FOR SHARE holds off a change of the list or the ticket, such as a
    // close or a cancel, until this transaction ends.
    const { rows: listed } = await client.query<{
      repository: string
      state: TicketListState
      cancelled_at: Date | null
    }>(
      `SELECT l.repository, l.state, i.cancelled_at
       FROM ticket_lists l
       JOIN ticket_list_items i ON i.list_id = l.id
       WHERE l.id = $1 AND i.issue_number = $2
       FOR SHARE OF l, i`,
      [claim.listId, claim.issueNumber]
    )
    const ticket = listed[0]
    if (!ticket) {
      throw new Error(
        `The issue ${claim.issueNumber} is not on the ticket list ${claim.listId}.`
      )
    }
    if (ticket.state !== "approved") {
      return { claimed: false, reason: "not_approved" }
    }
    if (ticket.cancelled_at !== null) {
      return { claimed: false, reason: "cancelled" }
    }
    const { rows: held } = await client.query<{
      claimed: boolean
      busy: boolean
    }>(
      `SELECT
         EXISTS (SELECT 1 FROM ticket_claims
                 WHERE repository = $1 AND issue_number = $2) AS claimed,
         EXISTS (SELECT 1 FROM ticket_claims WHERE state = 'running') AS busy`,
      [ticket.repository, claim.issueNumber]
    )
    if (held[0]?.claimed) return { claimed: false, reason: "claimed" }
    if (held[0]?.busy) return { claimed: false, reason: "busy" }
    const run = await createRunIn(client, {
      ...claim.run,
      trigger: {
        kind: "ticket",
        detail: { repository: ticket.repository, issue: claim.issueNumber },
      },
    })
    const { rows } = await client.query<ClaimRow>(
      `INSERT INTO ticket_claims (repository, issue_number, list_id, run_id)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [ticket.repository, claim.issueNumber, claim.listId, run.id]
    )
    const row = rows[0]
    if (!row) throw new Error("The insert of the claim returned no row.")
    return { claimed: true, claim: toClaim(row), run }
  })
}
