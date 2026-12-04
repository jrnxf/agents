// The queries of the ticket loop (ticket loop spec 5.1, 5.3): the lists with
// their pinned tickets, the lock of the loop, and the claim of a ticket with
// its run. The dispatcher, the GitHub reads and the routes live in
// platform/tickets/ and call these.

import type { PoolClient } from "pg"

import { claimMoveOnRunEnd, type ClaimMove } from "../tickets/claim-moves"
import { notifyTicketChangeIn } from "./ticket-changes"
import { ticketRevision } from "../tickets/revision"
import type { Db } from "./pool"
import { createRunIn, inTransaction, type NewRun, type RunRecord } from "./runs"

// The advisory lock of the loop. A claim and a retry take it for their
// transaction, so two ticks cannot each claim a ticket (spec 5.2). The number
// differs from the lock of the service in ./triggers.ts.
const LOOP_LOCK_KEY = 7_204_190_114

export type TicketListState = "pending" | "approved" | "denied" | "closed"

/**
 * `released`: the owner let go of a ticket at `needs_human`. It never runs
 * again from the loop, and its list counts it as ended.
 */
export type TicketClaimState =
  "running" | "pr_open" | "needs_human" | "done" | "released"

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
  /**
   * Set when the ticket changed since the approval of its list (spec 5.1).
   * The ticket never runs from this list.
   */
  stoppedAt: Date | null
  /** Why the ticket stopped, for the console. Set with `stoppedAt`. */
  stopReason: string | null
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
 * `cancelled`: the owner dropped the ticket from the list. `stopped`: the
 * ticket changed since the approval.
 */
export type ClaimRefusal =
  "claimed" | "busy" | "not_approved" | "cancelled" | "stopped"

export type NewTicketClaim = {
  listId: string
  issueNumber: number
  /**
   * The run of the ticket. The claim sets its trigger and its ticket, so
   * `pr.open` names the branch of the attempt. The caller builds its
   * input from the pinned title and body, with the attempt (1).
   */
  run: Omit<NewRun, "trigger" | "retryOf" | "fork" | "ticket">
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
  stopped_at: Date | null
  stop_reason: string | null
  claim_state: TicketClaimState | null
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
      stoppedAt: item.stopped_at,
      stopReason: item.stop_reason,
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

// `claim_state`: the state of the claim of the ticket in the repository of
// its list, or null. The subquery names the table, so a query must not give
// it an alias.
const itemColumns = `issue_number, position, node_id, revision, title, body,
  blocked_by, cancelled_at, stopped_at, stop_reason,
  (
    SELECT c.state FROM ticket_claims c
    JOIN ticket_lists l ON l.id = ticket_list_items.list_id
    WHERE c.repository = l.repository
      AND c.issue_number = ticket_list_items.issue_number
  ) AS claim_state`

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
  const stored = await inTransaction<TicketList>(db, async (client) => {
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
    await notifyTicketChangeIn(client, "list")
    return toList(row, items)
  })
  return stored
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
  /**
   * The tickets that an approval keeps. The others leave the list as
   * cancelled, at the time of the answer. Absent: every ticket.
   */
  issues?: number[]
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
      /** The kept tickets do not fit the list. `message` says why. */
      reason: "invalid"
      message: string
    }
  | {
      answered: false
      reason: AnswerRefusal
      /** The state and version now, when the list exists. */
      state?: TicketListState
      version?: number
    }

/**
 * Why an approval of only some tickets cannot apply, or null. Each kept
 * ticket must be in the list, at least one must stay, and a kept ticket keeps
 * each of its blockers in the list: a left-out blocker would never get done,
 * so the ticket would wait for good.
 */
function keptProblem(
  repository: string,
  items: ItemRow[],
  kept: number[]
): string | null {
  const numbers = new Set(items.map((item) => item.issue_number))
  const unknown = kept.filter((n) => !numbers.has(n))
  if (unknown.length > 0) {
    return `The list has no ticket ${unknown.map((n) => `#${n}`).join(", ")}.`
  }
  if (kept.length === 0) return "Keep at least one ticket, or deny the list."
  const keep = new Set(kept)
  for (const item of items) {
    if (!keep.has(item.issue_number)) continue
    const missing = item.blocked_by.filter(
      (b) =>
        b.repository.toLowerCase() === repository.toLowerCase() &&
        numbers.has(b.number) &&
        !keep.has(b.number)
    )
    if (missing.length > 0) {
      return `#${item.issue_number} waits on ${missing.map((b) => `#${b.number}`).join(", ")}, so keep ${missing.length === 1 ? "it" : "them"} too or leave #${item.issue_number} out.`
    }
  }
  return null
}

/**
 * Approves or denies a pending list (spec 5.1). The answer must name the
 * version of the list. An approval closes the approved list of the same
 * repository first: a repository has one open list. The claims of the closed
 * list stay, so a ticket it claimed gets no second run. An approval that
 * names its tickets cancels the others in the same transaction.
 */
export async function answerTicketList(
  db: Db,
  answer: TicketListAnswer
): Promise<AnswerResult> {
  const result = await inTransaction<AnswerResult>(db, async (client) => {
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
    const { rows: pinned } = await client.query<ItemRow>(
      `SELECT ${itemColumns} FROM ticket_list_items
       WHERE list_id = $1 ORDER BY position`,
      [row.id]
    )
    const leftOut = answer.issues
      ? pinned
          .map((item) => item.issue_number)
          .filter((n) => !answer.issues?.includes(n))
      : []
    if (answer.issues) {
      const problem = keptProblem(row.repository, pinned, answer.issues)
      if (problem)
        return { answered: false, reason: "invalid", message: problem }
    }
    if (answer.answer === "approve") {
      await client.query(
        `UPDATE ticket_lists
         SET state = 'closed', closed_at = now(), version = version + 1
         WHERE repository = $1 AND state = 'approved'`,
        [row.repository]
      )
      // now() is the start time of the transaction, so a left-out ticket has
      // its cancel time equal to the answer time of the list.
      if (leftOut.length > 0) {
        await client.query(
          `UPDATE ticket_list_items SET cancelled_at = now()
           WHERE list_id = $1 AND issue_number = ANY($2::int[])`,
          [row.id, leftOut]
        )
      }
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
    await notifyTicketChangeIn(client, "list")
    return { answered: true, list: toList(answered, items) }
  })
  return result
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
  const result = await inTransaction<ClaimResult>(db, async (client) => {
    await takeLoopLock(client)
    // FOR SHARE holds off a change of the list or the ticket, such as a
    // close or a cancel, until this transaction ends.
    const { rows: listed } = await client.query<{
      repository: string
      state: TicketListState
      cancelled_at: Date | null
      stopped_at: Date | null
    }>(
      `SELECT l.repository, l.state, i.cancelled_at, i.stopped_at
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
    if (ticket.stopped_at !== null) {
      return { claimed: false, reason: "stopped" }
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
    // A new claim is attempt 1, the default of ticket_claims.attempt. The
    // ticket on the run gives `pr.open` the branch of this attempt.
    const run = await createRunIn(client, {
      ...claim.run,
      trigger: {
        kind: "ticket",
        detail: { repository: ticket.repository, issue: claim.issueNumber },
      },
      ticket: { issue: claim.issueNumber, attempt: 1 },
    })
    const { rows } = await client.query<ClaimRow>(
      `INSERT INTO ticket_claims (repository, issue_number, list_id, run_id)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [ticket.repository, claim.issueNumber, claim.listId, run.id]
    )
    const row = rows[0]
    if (!row) throw new Error("The insert of the claim returned no row.")
    await notifyTicketChangeIn(client, "claim")
    return { claimed: true, claim: toClaim(row), run }
  })
  return result
}

/** The claims of the tickets of these repositories. */
export async function listTicketClaims(
  db: Db,
  repositories: readonly string[]
): Promise<TicketClaim[]> {
  if (repositories.length === 0) return []
  const rows = await db.query<ClaimRow>(
    "SELECT * FROM ticket_claims WHERE repository = ANY($1::text[])",
    [repositories]
  )
  return rows.map(toClaim)
}

/**
 * True when the loop has a live run: a claim in `running`, in any repository
 * (spec 5.5). A run that waits in the queue for budget, or for an approval,
 * counts too.
 */
export async function loopHasLiveRun(db: Db): Promise<boolean> {
  const [row] = await db.query<{ busy: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM ticket_claims WHERE state = 'running') AS busy"
  )
  return row?.busy === true
}

/**
 * The blockers that the owner released on a blocker card, for each list
 * (spec 5.4). A release marks the blocker done for its list only. A card
 * that asks again, after the blocker opened and closed again, holds no
 * release.
 */
export async function releasedBlockers(
  db: Db,
  listIds: readonly string[]
): Promise<Map<string, Set<string>>> {
  const released = new Map<string, Set<string>>()
  if (listIds.length === 0) return released
  const rows = await db.query<{ list_id: string; blocker_node_id: string }>(
    `SELECT list_id, blocker_node_id FROM ticket_cards
     WHERE list_id = ANY($1::uuid[]) AND state = 'answered'
       AND answer = 'release'`,
    [listIds]
  )
  for (const row of rows) {
    const set = released.get(row.list_id) ?? new Set<string>()
    set.add(row.blocker_node_id)
    released.set(row.list_id, set)
  }
  return released
}

/**
 * Stops a ticket that changed since the approval of its list (spec 5.1). A
 * ticket with a claim, or one that stopped already, keeps its state. True
 * when this call stopped it.
 */
export async function stopTicket(
  db: Db,
  stop: { listId: string; issueNumber: number; reason: string }
): Promise<boolean> {
  const stopped = await inTransaction<boolean>(db, async (client) => {
    // Under the lock, a claim of the ticket either committed before this
    // check or sees the stop.
    await takeLoopLock(client)
    const { rowCount } = await client.query(
      `UPDATE ticket_list_items i
       SET stopped_at = now(), stop_reason = $3
       FROM ticket_lists l
       WHERE i.list_id = $1 AND i.issue_number = $2 AND l.id = i.list_id
         AND i.stopped_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM ticket_claims c
           WHERE c.repository = l.repository
             AND c.issue_number = i.issue_number
         )`,
      [stop.listId, stop.issueNumber, stop.reason]
    )
    if ((rowCount ?? 0) === 0) return false
    await notifyTicketChangeIn(client, "list")
    return true
  })
  return stopped
}

/**
 * Closes an approved list whose tickets have all ended: each one is `done`,
 * released or cancelled (spec 5.1). True when this call closed it. The
 * claims stay.
 */
export async function closeEndedTicketList(
  db: Db,
  listId: string
): Promise<boolean> {
  const closed = await inTransaction<boolean>(db, async (client) => {
    await takeLoopLock(client)
    const { rowCount } = await client.query(
      `UPDATE ticket_lists l
       SET state = 'closed', closed_at = now(), version = version + 1
       WHERE l.id = $1 AND l.state = 'approved'
         AND NOT EXISTS (
           SELECT 1 FROM ticket_list_items i
           LEFT JOIN ticket_claims c
             ON c.repository = l.repository
            AND c.issue_number = i.issue_number
           WHERE i.list_id = l.id AND i.cancelled_at IS NULL
             AND COALESCE(c.state, '') NOT IN ('done', 'released')
         )`,
      [listId]
    )
    if ((rowCount ?? 0) === 0) return false
    await notifyTicketChangeIn(client, "list")
    return true
  })
  return closed
}

/**
 * Moves the `running` claim of a ticket run that ends (spec 5.3), in the
 * transaction of the run's end write, so a run never ends with its claim
 * left at `running`. Null when the run is not the current run of a running
 * claim, as a manual run of the same agent.
 */
export async function settleTicketClaimIn(
  client: PoolClient,
  run: RunRecord,
  resultUrl: string | null
): Promise<TicketClaim | null> {
  if (run.trigger.kind !== "ticket") return null
  if (
    run.state !== "succeeded" &&
    run.state !== "failed" &&
    run.state !== "cancelled"
  ) {
    return null
  }
  const { rows } = await client.query<ClaimRow>(
    `SELECT * FROM ticket_claims
     WHERE run_id = $1 AND state = 'running'
     FOR UPDATE`,
    [run.id]
  )
  const claim = rows[0]
  if (!claim) return null
  const move = claimMoveOnRunEnd(
    { state: run.state, number: run.number },
    claim.repository,
    resultUrl
  )
  return writeMove(client, claim, move)
}

async function writeMove(
  client: PoolClient,
  claim: ClaimRow,
  move: ClaimMove
): Promise<TicketClaim> {
  const { rows } = await client.query<ClaimRow>(
    `UPDATE ticket_claims SET
       state = $3,
       reason = $4,
       pr_url = COALESCE($5, pr_url),
       updated_at = now()
     WHERE repository = $1 AND issue_number = $2
     RETURNING *`,
    [
      claim.repository,
      claim.issue_number,
      move.state,
      move.state === "needs_human" ? move.reason : null,
      move.state === "pr_open" ? move.prUrl : null,
    ]
  )
  const row = rows[0]
  if (!row) throw new Error("The move of the claim returned no row.")
  await notifyTicketChangeIn(client, "claim")
  return toClaim(row)
}

/** A claim at `pr_open`, with the agent of its run for the branch name. */
export type OpenPullRequestClaim = TicketClaim & {
  prUrl: string
  agentId: string
}

/** The claims at `pr_open`, of every repository (spec 5.2 step 1). */
export async function listOpenPullRequestClaims(
  db: Db
): Promise<OpenPullRequestClaim[]> {
  const rows = await db.query<ClaimRow & { agent_id: string }>(
    `SELECT c.*, r.agent_id FROM ticket_claims c
     JOIN runs r ON r.id = c.run_id
     WHERE c.state = 'pr_open'
     ORDER BY c.repository, c.issue_number`
  )
  return rows.map((row) => ({
    ...toClaim(row),
    prUrl: row.pr_url ?? "",
    agentId: row.agent_id,
  }))
}

/**
 * Moves a `pr_open` claim on what a tick read of its pull request (spec
 * 5.3). Null when the claim moved or got a new run since the read.
 */
export async function movePullRequestClaim(
  db: Db,
  claim: Pick<TicketClaim, "repository" | "issueNumber" | "runId">,
  move: Exclude<ClaimMove, { state: "pr_open" }>
): Promise<TicketClaim | null> {
  const moved = await inTransaction<TicketClaim | null>(db, async (client) => {
    const { rows } = await client.query<ClaimRow>(
      `SELECT * FROM ticket_claims
       WHERE repository = $1 AND issue_number = $2 AND run_id = $3
         AND state = 'pr_open'
       FOR UPDATE`,
      [claim.repository, claim.issueNumber, claim.runId]
    )
    const row = rows[0]
    if (!row) return null
    return writeMove(client, row, move)
  })
  return moved
}

/**
 * Why the owner's retry or release of a claim did not apply. `moved`: the
 * claim is not at `needs_human` with the attempt that the owner saw.
 * `not_listed`: no approved list holds the ticket, or it is cancelled or
 * stopped there. `busy`: the loop has a live run (spec 5.5).
 */
export type ClaimAnswerRefusal = "not_found" | "moved" | "not_listed" | "busy"

export type RetryClaimResult =
  | { retried: true; claim: TicketClaim; run: RunRecord }
  | { retried: false; reason: ClaimAnswerRefusal; claim?: TicketClaim }

// Locks a claim at `needs_human` with the attempt that the owner saw.
async function lockAnswerableClaim(
  client: PoolClient,
  key: { repository: string; issueNumber: number; attempt: number }
): Promise<
  | { ok: true; row: ClaimRow }
  | { ok: false; reason: "not_found" | "moved"; claim?: TicketClaim }
> {
  const { rows } = await client.query<ClaimRow>(
    `SELECT * FROM ticket_claims
     WHERE repository = $1 AND issue_number = $2
     FOR UPDATE`,
    [key.repository, key.issueNumber]
  )
  const row = rows[0]
  if (!row) return { ok: false, reason: "not_found" }
  if (row.state !== "needs_human" || row.attempt !== key.attempt) {
    return { ok: false, reason: "moved", claim: toClaim(row) }
  }
  return { ok: true, row }
}

/**
 * The owner's retry of a claim at `needs_human` (spec 5.3 step 3): under
 * the lock of the loop, the attempt goes up by 1, the claim goes back to
 * `running`, and its new run is made, in one transaction. The claim moves to
 * `listId`, the approved list that holds the ticket now, whose pinned text
 * the run reads. The caller ran the checks of steps 1 and 2 first.
 */
export async function retryTicketClaim(
  db: Db,
  retry: {
    repository: string
    issueNumber: number
    /** The attempt that the owner saw. The new run is attempt + 1. */
    attempt: number
    listId: string
    run: Omit<NewRun, "trigger" | "retryOf" | "fork" | "ticket">
  }
): Promise<RetryClaimResult> {
  const result = await inTransaction<RetryClaimResult>(db, async (client) => {
    await takeLoopLock(client)
    const locked = await lockAnswerableClaim(client, retry)
    if (!locked.ok) {
      return { retried: false, reason: locked.reason, claim: locked.claim }
    }
    const { rows: listed } = await client.query<{ ok: boolean }>(
      `SELECT (l.state = 'approved' AND i.cancelled_at IS NULL
               AND i.stopped_at IS NULL AND l.repository = $3) AS ok
       FROM ticket_lists l
       JOIN ticket_list_items i ON i.list_id = l.id
       WHERE l.id = $1 AND i.issue_number = $2
       FOR SHARE OF l, i`,
      [retry.listId, retry.issueNumber, retry.repository]
    )
    if (listed[0]?.ok !== true) {
      return {
        retried: false,
        reason: "not_listed",
        claim: toClaim(locked.row),
      }
    }
    const { rows: held } = await client.query<{ busy: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM ticket_claims WHERE state = 'running') AS busy"
    )
    if (held[0]?.busy) {
      return { retried: false, reason: "busy", claim: toClaim(locked.row) }
    }
    // The next attempt, read under the lock, so the run gets a new branch.
    const run = await createRunIn(client, {
      ...retry.run,
      trigger: {
        kind: "ticket",
        detail: { repository: retry.repository, issue: retry.issueNumber },
      },
      ticket: { issue: retry.issueNumber, attempt: locked.row.attempt + 1 },
    })
    const { rows } = await client.query<ClaimRow>(
      `UPDATE ticket_claims SET
         state = 'running', attempt = attempt + 1, run_id = $3, list_id = $4,
         reason = NULL, pr_url = NULL, updated_at = now()
       WHERE repository = $1 AND issue_number = $2
       RETURNING *`,
      [retry.repository, retry.issueNumber, run.id, retry.listId]
    )
    const row = rows[0]
    if (!row) throw new Error("The retry of the claim returned no row.")
    await notifyTicketChangeIn(client, "claim")
    return { retried: true, claim: toClaim(row), run }
  })
  return result
}

/**
 * The owner's release of a claim at `needs_human`: the loop lets go of the
 * ticket for good. No list runs it again, and its list counts it as ended.
 * Its dependents are not released (see 0027_ticket_release.sql): they wait
 * until the owner closes its issue, which asks a blocker card.
 */
export async function releaseTicketClaim(
  db: Db,
  key: { repository: string; issueNumber: number; attempt: number }
): Promise<
  | { released: true; claim: TicketClaim }
  | { released: false; reason: "not_found" | "moved"; claim?: TicketClaim }
> {
  const result = await inTransaction<
    | { released: true; claim: TicketClaim }
    | { released: false; reason: "not_found" | "moved"; claim?: TicketClaim }
  >(db, async (client) => {
    await takeLoopLock(client)
    const locked = await lockAnswerableClaim(client, key)
    if (!locked.ok) {
      return { released: false, reason: locked.reason, claim: locked.claim }
    }
    const { rows } = await client.query<ClaimRow>(
      `UPDATE ticket_claims SET state = 'released', reason = NULL,
         updated_at = now()
       WHERE repository = $1 AND issue_number = $2
       RETURNING *`,
      [key.repository, key.issueNumber]
    )
    const row = rows[0]
    if (!row) throw new Error("The release of the claim returned no row.")
    await notifyTicketChangeIn(client, "claim")
    return { released: true, claim: toClaim(row) }
  })
  return result
}

/** How a blocker closed with no merged pull request (spec 5.4). */
export type CardCloseReason =
  "not_planned" | "duplicate" | "no_merged_pull_request"

export type TicketCardState = "pending" | "answered" | "closed"

export type TicketCard = {
  id: string
  listId: string
  /** The repository of the list. */
  repository: string
  blocker: PinnedBlocker
  closeReason: CardCloseReason
  state: TicketCardState
  /** Goes up by 1 with each change. An answer must name it. */
  version: number
  answer: "release" | "cancel" | null
  answerNote: string | null
  answeredAt: Date | null
  createdAt: Date
  /**
   * The tickets of the list that a cancel drops, in list order: each open
   * one (no claim, not cancelled, not stopped) that waits on the blocker,
   * directly or through others that cannot merge.
   */
  dependents: number[]
}

type CardRow = {
  id: string
  list_id: string
  blocker_node_id: string
  blocker_repository: string
  blocker_number: number
  close_reason: CardCloseReason
  state: TicketCardState
  version: number
  answer: "release" | "cancel" | null
  answer_note: string | null
  answered_at: Date | null
  created_at: Date
}

/**
 * The tickets of a list that a cancel of a blocker drops, in list order: each
 * open ticket (no claim, not cancelled, not stopped) that waits on the
 * blocker, directly or through other tickets of the list. The push, the
 * cancel and the button of the console count this one set. A ticket that waits on a dropped ticket could never
 * run. The cancel keeps a ticket with a claim. The walk stops at one that
 * can still merge, as the tickets after it can still run. A `released` claim
 * never merges, so the walk goes on through it.
 */
function dependentsOf(items: readonly ItemRow[], nodeId: string): number[] {
  const waiting = new Set<string>([nodeId])
  const found = new Set<number>()
  for (let grew = true; grew;) {
    grew = false
    for (const item of items) {
      if (found.has(item.issue_number) || waiting.has(item.node_id)) continue
      const state = item.claim_state
      if (state !== null && state !== "released") continue
      if (item.blocked_by.some((b) => waiting.has(b.nodeId))) {
        // A cancelled or stopped ticket never runs again, so the walk goes on
        // through it, and the cancel leaves it as it is.
        const open =
          state === null &&
          item.cancelled_at === null &&
          item.stopped_at === null
        if (open) found.add(item.issue_number)
        waiting.add(item.node_id)
        grew = true
      }
    }
  }
  return items.map((item) => item.issue_number).filter((n) => found.has(n))
}

function toCard(
  row: CardRow,
  repository: string,
  items: readonly ItemRow[]
): TicketCard {
  return {
    id: row.id,
    listId: row.list_id,
    repository,
    blocker: {
      nodeId: row.blocker_node_id,
      repository: row.blocker_repository,
      number: row.blocker_number,
    },
    closeReason: row.close_reason,
    state: row.state,
    version: row.version,
    answer: row.answer,
    answerNote: row.answer_note,
    answeredAt: row.answered_at,
    createdAt: row.created_at,
    dependents: dependentsOf(items, row.blocker_node_id),
  }
}

/** A blocker of a waiting ticket, as a tick read it. */
export type SeenBlocker = PinnedBlocker & {
  /**
   * How the blocker closed with no merged pull request. Null when it is open
   * or a merge closed it: then it asks no card, and ends a card that asks.
   */
  closed: CardCloseReason | null
}

/**
 * Keeps one card per blocker of a list (spec 5.4). A blocker that closed with
 * no merged pull request gets a pending card. One that opens again, or that a
 * merge closed since, ends its card and drops its answer: a release does not
 * hold after a new close, and a cancel cannot drop the work of a done blocker.
 * Returns the cards that ask the owner from this call on, one push each.
 */
export async function syncBlockerCards(
  db: Db,
  listId: string,
  blockers: readonly SeenBlocker[]
): Promise<TicketCard[]> {
  if (blockers.length === 0) return []
  let ended = 0
  const cards = await inTransaction<TicketCard[]>(db, async (client) => {
    // The lock keeps a sync and an answer of one card apart.
    await takeLoopLock(client)
    const { rows: lists } = await client.query<{ repository: string }>(
      "SELECT repository FROM ticket_lists WHERE id = $1 AND state = 'approved'",
      [listId]
    )
    const list = lists[0]
    if (!list) return []
    const asked: CardRow[] = []
    for (const blocker of blockers) {
      if (blocker.closed === null) {
        const { rowCount } = await client.query(
          `UPDATE ticket_cards SET state = 'closed', answer = NULL,
             answer_note = NULL, answered_at = NULL, version = version + 1
           WHERE list_id = $1 AND blocker_node_id = $2 AND state <> 'closed'`,
          [listId, blocker.nodeId]
        )
        ended += rowCount ?? 0
        continue
      }
      const { rows } = await client.query<CardRow>(
        `INSERT INTO ticket_cards
           (list_id, blocker_node_id, blocker_repository, blocker_number,
            close_reason)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (list_id, blocker_node_id) DO UPDATE SET
           state = 'pending', close_reason = EXCLUDED.close_reason,
           version = ticket_cards.version + 1
         WHERE ticket_cards.state = 'closed'
         RETURNING *`,
        [
          listId,
          blocker.nodeId,
          blocker.repository,
          blocker.number,
          blocker.closed,
        ]
      )
      if (rows[0]) asked.push(rows[0])
    }
    if (asked.length + ended > 0) {
      await notifyTicketChangeIn(client, "card")
    }
    if (asked.length === 0) return []
    const { rows: items } = await client.query<ItemRow>(
      `SELECT ${itemColumns} FROM ticket_list_items
       WHERE list_id = $1 ORDER BY position`,
      [listId]
    )
    return asked.map((row) => toCard(row, list.repository, items))
  })
  return cards
}

/**
 * The blocker cards. `pending` gives only the cards of approved lists, the
 * oldest first: a card of a closed list takes no answer. Any other filter
 * gives the newest first, so the limit cuts the oldest history.
 */
export async function listTicketCards(
  db: Db,
  options: { state?: TicketCardState } = {}
): Promise<TicketCard[]> {
  const rows = await db.query<CardRow & { repository: string }>(
    `SELECT c.*, l.repository FROM ticket_cards c
     JOIN ticket_lists l ON l.id = c.list_id
     WHERE ($1::text IS NULL OR c.state = $1)
       AND ($1::text IS DISTINCT FROM 'pending' OR l.state = 'approved')
     ORDER BY
       CASE WHEN $1::text = 'pending' THEN c.created_at END,
       CASE WHEN $1::text = 'pending' THEN c.id END,
       c.created_at DESC, c.id DESC
     LIMIT 200`,
    [options.state ?? null]
  )
  const items = await itemsOf(db, [...new Set(rows.map((row) => row.list_id))])
  return rows.map((row) =>
    toCard(row, row.repository, items.get(row.list_id) ?? [])
  )
}

export type TicketCardAnswer = {
  cardId: string
  answer: "release" | "cancel"
  /** The version of the card that the owner saw. */
  version: number
  note?: string
}

export type CardAnswerResult =
  | { answered: true; card: TicketCard }
  | {
      answered: false
      reason: AnswerRefusal
      state?: TicketCardState
      version?: number
    }

/**
 * The owner's answer on a blocker card (spec 5.4). Release marks the blocker
 * done for this list. Cancel drops the tickets of the list that wait on it
 * and have no claim. The answer must name the version of the card, and the
 * list must be approved.
 */
export async function answerTicketCard(
  db: Db,
  answer: TicketCardAnswer
): Promise<CardAnswerResult> {
  const result = await inTransaction<CardAnswerResult>(db, async (client) => {
    await takeLoopLock(client)
    const { rows } = await client.query<
      CardRow & { repository: string; list_state: TicketListState }
    >(
      `SELECT c.*, l.repository, l.state AS list_state
       FROM ticket_cards c JOIN ticket_lists l ON l.id = c.list_id
       WHERE c.id = $1
       FOR UPDATE OF c`,
      [answer.cardId]
    )
    const row = rows[0]
    if (!row) return { answered: false, reason: "not_found" }
    if (row.state !== "pending" || row.list_state !== "approved") {
      return {
        answered: false,
        reason: "answered",
        state: row.list_state === "approved" ? row.state : "closed",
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
    const { rows: updated } = await client.query<CardRow>(
      `UPDATE ticket_cards SET state = 'answered', answer = $2,
         answer_note = $3, answered_at = now(), version = version + 1
       WHERE id = $1
       RETURNING *`,
      [row.id, answer.answer, answer.note ?? null]
    )
    const card = updated[0]
    if (!card) throw new Error("The answer of the card returned no row.")
    const { rows: items } = await client.query<ItemRow>(
      `SELECT ${itemColumns} FROM ticket_list_items
       WHERE list_id = $1 ORDER BY position`,
      [row.list_id]
    )
    if (answer.answer === "cancel") {
      await client.query(
        `UPDATE ticket_list_items i SET cancelled_at = now()
         WHERE i.list_id = $1 AND i.issue_number = ANY($2::int[])
           AND i.cancelled_at IS NULL AND i.stopped_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM ticket_claims c
             WHERE c.repository = $3 AND c.issue_number = i.issue_number
           )`,
        [row.list_id, dependentsOf(items, row.blocker_node_id), row.repository]
      )
    }
    await notifyTicketChangeIn(client, "card")
    return { answered: true, card: toCard(card, row.repository, items) }
  })
  return result
}

/**
 * The agents of each run of a ticket, for the branches of its attempts
 * (spec 5.3 retry step 2).
 */
export async function ticketRunAgents(
  db: Db,
  repository: string,
  issueNumber: number
): Promise<string[]> {
  const rows = await db.query<{ agent_id: string }>(
    `SELECT DISTINCT agent_id FROM runs
     WHERE trigger_kind = 'ticket'
       AND lower(trigger_detail->>'repository') = $1
       AND trigger_detail->>'issue' = $2
     ORDER BY agent_id`,
    [repository, String(issueNumber)]
  )
  return rows.map((row) => row.agent_id)
}

/** One run of a ticket, for the attempts that the console shows. */
export type TicketRun = {
  repository: string
  issueNumber: number
  id: string
  agentId: string
  number: number
  state: RunRecord["state"]
  startedAt: Date | null
  endedAt: Date | null
}

/** A ticket, by its repository and its issue number. */
export type TicketKey = { repository: string; issueNumber: number }

/**
 * The runs of these tickets, the oldest first, with the repository in lower
 * case. Each attempt of a claim makes one run, so the runs of a ticket are its
 * attempts in order. The index runs_ticket_idx serves the match.
 */
export async function listTicketRuns(
  db: Db,
  tickets: readonly TicketKey[]
): Promise<TicketRun[]> {
  if (tickets.length === 0) return []
  const rows = await db.query<{
    repository: string
    issue: number
    id: string
    agent_id: string
    number: number
    state: RunRecord["state"]
    started_at: Date | null
    ended_at: Date | null
  }>(
    `SELECT lower(trigger_detail->>'repository') AS repository,
            (trigger_detail->>'issue')::int AS issue,
            id, agent_id, number, state, started_at, ended_at
     FROM runs
     WHERE trigger_kind = 'ticket'
       AND (lower(trigger_detail->>'repository'), trigger_detail->>'issue')
         IN (SELECT * FROM unnest($1::text[], $2::text[]))
     ORDER BY created_at, id`,
    [
      tickets.map((ticket) => ticket.repository.toLowerCase()),
      tickets.map((ticket) => String(ticket.issueNumber)),
    ]
  )
  return rows.map((row) => ({
    repository: row.repository,
    issueNumber: row.issue,
    id: row.id,
    agentId: row.agent_id,
    number: row.number,
    state: row.state,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  }))
}
