// The queries of the automatic propose (ticket loop spec 5.1.1). The
// sub_issues webhook schedules a propose, and platform/tickets/watch.ts
// reads and writes the watches at each tick and at each scheduled propose.

import { and, eq, inArray, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { runs, ticketLists, ticketSpecWatches } from "./schema"

export type SpecWatch = {
  repository: string
  specIssue: number
  /** The open sub-issues of the last tick, in the order of the spec. */
  subIssues: number[]
  /** The ticks in a row with the same set of open sub-issues. */
  quietTicks: number
  /** Why propose last refused the spec. Null before a refusal. */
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

/**
 * The specs of the pending lists that the service proposed. The tick reads
 * them again, so a late blocker link or a lost delivery still reaches the
 * list (spec 5.1.1).
 */
export async function pendingServiceSpecs(
  db: Db,
): Promise<{ repository: string; specIssue: number }[]> {
  return run(
    db.orm
      .select({
        repository: ticketLists.repository,
        specIssue: ticketLists.specIssue,
      })
      .from(ticketLists)
      .where(
        and(
          eq(ticketLists.state, "pending"),
          eq(ticketLists.proposedBy, "service"),
        ),
      ),
  )
}

/** The queue task of a propose that a webhook scheduled. */
export const proposeTask = "tickets:propose"

/** The payload of a `proposeTask` job. */
export type ProposeJob = { repository: string; specIssue: number }

/**
 * Schedules the propose of one spec `delayMs` from now. The job key is the
 * spec, in the `replace` mode of the queue: a second call before the job
 * runs moves its time, so a burst of changes gives one propose after the
 * last one (a debounce). A call while the job runs adds a new job.
 */
export async function scheduleSpecPropose(
  db: Db,
  job: ProposeJob,
  delayMs: number,
): Promise<void> {
  const key = `${proposeTask}:${job.repository}#${job.specIssue}`
  await run(
    db.orm.execute(
      sql`SELECT graphile_worker.add_job(
        ${proposeTask},
        ${JSON.stringify(job)}::json,
        run_at := now() + ${`${delayMs} milliseconds`}::interval,
        max_attempts := 1,
        job_key := ${key},
        job_key_mode := 'replace'
      )`,
    ),
  )
}

/**
 * The live runs (queued, running or waiting) that a webhook started on the
 * issue, the oldest first. GitHub names are not case-sensitive.
 */
export async function liveIssueRuns(
  db: Db,
  repository: string,
  issueNumber: number,
): Promise<{ id: string; agentId: string; number: number }[]> {
  return run(
    db.orm
      .select({ id: runs.id, agentId: runs.agentId, number: runs.number })
      .from(runs)
      .where(
        and(
          sql`lower(${runs.repository}) = ${repository.toLowerCase()}`,
          eq(runs.issueNumber, issueNumber),
          eq(runs.triggerKind, "webhook"),
          inArray(runs.state, ["queued", "running", "waiting"]),
        ),
      )
      .orderBy(runs.createdAt),
  )
}
