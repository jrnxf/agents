// The queries of the automatic propose (ticket loop spec 5.1.1) and of the
// wait of an `issueLabel` start (spec 5.2.1). The dispatcher in
// platform/tickets/watch.ts calls them at each tick.

import { and, eq, inArray, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { issueLabelWaits, ticketLists, ticketSpecWatches } from "./schema"

import type { Json } from "@jrnxf/agents/chat/protocol"

export type SpecWatch = {
  repository: string
  specIssue: number
  /** The open sub-issues of the last tick, in the order of the spec. */
  subIssues: number[]
  /** The ticks in a row with the same set of open sub-issues. */
  quietTicks: number
  /** Why propose refused this set. Null before a refusal. */
  refusal: string | null
}

type WatchRow = typeof ticketSpecWatches.$inferSelect

function toWatch(row: WatchRow): SpecWatch {
  return {
    repository: row.repository,
    specIssue: row.specIssue,
    subIssues: row.subIssues,
    quietTicks: row.quietTicks,
    refusal: row.refusal,
  }
}

/** Every watched spec. */
export async function listSpecWatches(db: Db): Promise<SpecWatch[]> {
  const rows = await run(db.orm.select().from(ticketSpecWatches))
  return rows.map(toWatch)
}

/**
 * Starts to watch a spec that a label event found, with no sub-issues seen
 * yet. A watched spec stays as it is.
 */
export async function watchSpec(
  db: Db,
  repository: string,
  specIssue: number,
): Promise<void> {
  await run(
    db.orm
      .insert(ticketSpecWatches)
      .values({ repository, specIssue, subIssues: [] })
      .onConflictDoNothing(),
  )
}

/**
 * Writes the open sub-issues of this tick. The same set as at the last tick
 * adds 1 quiet tick. A new set starts the count at 0 and clears a refusal.
 */
export async function seeSpec(
  db: Db,
  repository: string,
  specIssue: number,
  subIssues: readonly number[],
): Promise<SpecWatch> {
  const same = sql`${ticketSpecWatches.subIssues} = excluded.sub_issues`
  const [row] = await run(
    db.orm
      .insert(ticketSpecWatches)
      .values({ repository, specIssue, subIssues: [...subIssues] })
      .onConflictDoUpdate({
        target: [ticketSpecWatches.repository, ticketSpecWatches.specIssue],
        set: {
          quietTicks: sql`CASE WHEN ${same} THEN ${ticketSpecWatches.quietTicks} + 1 ELSE 0 END`,
          refusal: sql`CASE WHEN ${same} THEN ${ticketSpecWatches.refusal} END`,
          subIssues: sql`excluded.sub_issues`,
          updatedAt: sql`now()`,
        },
      })
      .returning(),
  )
  if (!row) throw new Error("The write of the spec watch returned no row.")
  return toWatch(row)
}

/** Keeps why propose refused the set of sub-issues of the watch. */
export async function refuseSpec(
  db: Db,
  repository: string,
  specIssue: number,
  refusal: string,
): Promise<void> {
  await run(
    db.orm
      .update(ticketSpecWatches)
      .set({ refusal })
      .where(
        and(
          eq(ticketSpecWatches.repository, repository),
          eq(ticketSpecWatches.specIssue, specIssue),
        ),
      ),
  )
}

export async function dropSpecWatch(
  db: Db,
  repository: string,
  specIssue: number,
): Promise<void> {
  await run(
    db.orm
      .delete(ticketSpecWatches)
      .where(
        and(
          eq(ticketSpecWatches.repository, repository),
          eq(ticketSpecWatches.specIssue, specIssue),
        ),
      ),
  )
}

/**
 * The spec issues of the repository that have a list in any state. A denied
 * list counts too, so the service never proposes it again by itself.
 */
export async function specsWithLists(
  db: Db,
  repository: string,
  specIssues: readonly number[],
): Promise<Set<number>> {
  if (specIssues.length === 0) return new Set()
  const rows = await run(
    db.orm
      .selectDistinct({ specIssue: ticketLists.specIssue })
      .from(ticketLists)
      .where(
        and(
          eq(ticketLists.repository, repository),
          inArray(ticketLists.specIssue, [...specIssues]),
        ),
      ),
  )
  return new Set(rows.map((row) => row.specIssue))
}

/**
 * The repositories with a pending or an approved list. A new list closes a
 * pending list of its repository, and its approval closes the approved one,
 * so the service proposes no list there by itself.
 */
export async function repositoriesWithOpenLists(db: Db): Promise<Set<string>> {
  const rows = await run(
    db.orm
      .selectDistinct({ repository: ticketLists.repository })
      .from(ticketLists)
      .where(inArray(ticketLists.state, ["pending", "approved"])),
  )
  return new Set(rows.map((row) => row.repository))
}

export type LabelWait = {
  agentId: string
  deliveryId: string
  /** `owner/name`, as the event spells it. */
  repository: string
  issueNumber: number
  event: string | null
  input: Json
  groupKey: string | null
  /** The ticks in a row at which the issue was lone. */
  quietTicks: number
}

type WaitRow = typeof issueLabelWaits.$inferSelect

function toWait(row: WaitRow): LabelWait {
  return {
    agentId: row.agentId,
    deliveryId: row.deliveryId,
    repository: row.repository,
    issueNumber: row.issueNumber,
    event: row.event,
    input: row.input as Json,
    groupKey: row.groupKey,
    quietTicks: row.quietTicks,
  }
}

/** Stores a label event that waits. A repeat of the delivery changes nothing. */
export async function insertLabelWait(
  db: Db,
  wait: Omit<LabelWait, "quietTicks">,
): Promise<void> {
  await run(db.orm.insert(issueLabelWaits).values(wait).onConflictDoNothing())
}

/** Every label event that waits, the oldest first. */
export async function listLabelWaits(db: Db): Promise<LabelWait[]> {
  const rows = await run(
    db.orm
      .select()
      .from(issueLabelWaits)
      .orderBy(issueLabelWaits.createdAt, issueLabelWaits.deliveryId),
  )
  return rows.map(toWait)
}

/** Adds 1 quiet tick, and returns the new count. */
export async function tickLabelWait(
  db: Db,
  wait: Pick<LabelWait, "agentId" | "deliveryId">,
): Promise<number> {
  const [row] = await run(
    db.orm
      .update(issueLabelWaits)
      .set({ quietTicks: sql`${issueLabelWaits.quietTicks} + 1` })
      .where(
        and(
          eq(issueLabelWaits.agentId, wait.agentId),
          eq(issueLabelWaits.deliveryId, wait.deliveryId),
        ),
      )
      .returning({ quietTicks: issueLabelWaits.quietTicks }),
  )
  return row?.quietTicks ?? 0
}

export async function dropLabelWait(
  db: Db,
  wait: Pick<LabelWait, "agentId" | "deliveryId">,
): Promise<void> {
  await run(
    db.orm
      .delete(issueLabelWaits)
      .where(
        and(
          eq(issueLabelWaits.agentId, wait.agentId),
          eq(issueLabelWaits.deliveryId, wait.deliveryId),
        ),
      ),
  )
}
