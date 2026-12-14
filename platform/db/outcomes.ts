// The outcomes of the runs of each agent in a window (run outcomes spec
// 5.2 to 5.4): runs, cost, pull requests, time in each state and handoffs.
// Each number comes from stored rows at read time, so the history counts
// with no backfill. The window selects runs by `created_at`, and every
// number comes from those runs.

import {
  and,
  eq,
  exists,
  gte,
  isNotNull,
  lt,
  ne,
  or,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"

import { run, type Db } from "./pool"
import { inSnapshot } from "./runs"
import { approvals, pullRequestStates, runs, workspaces } from "./schema"

export type OutcomeWindow = {
  from: Date
  to: Date
  /** One agent, or all agents with a run in the window. */
  agentId?: string
}

export type AgentOutcomes = {
  agentId: string
  runs: {
    total: number
    succeeded: number
    failed: number
    cancelled: number
    /** Queued, running or waiting. */
    live: number
  }
  costUsd: number
  pullRequests: {
    merged: number
    closed: number
    open: number
    /** No stored state yet. */
    unknown: number
  }
  /** Null with no merged pull request. */
  usdPerMergedPullRequest: number | null
  /** Milliseconds, summed over the runs. */
  time: {
    queuedMs: number
    workedMs: number
    waitedOnOwnerMs: number
    waitedOnBudgetMs: number
    /** Wall clock minus the four above: a stop, a resume. */
    otherMs: number
  }
  handoffs: {
    offered: number
    /** Offered runs that at least one run names in `handoff_from`. */
    taken: number
  }
}

type ApprovalTimes = {
  runId: string
  wait: number
  kind: string
  createdAt: Date
  answeredAt: Date | null
}

/** One wait of a run: the approvals with one `wait` number. */
type Wait = {
  start: number
  /** Null while one approval has no answer. */
  end: number | null
  owner: boolean
}

function windowOf(window: OutcomeWindow): SQL | undefined {
  return and(
    gte(runs.createdAt, window.from),
    lt(runs.createdAt, window.to),
    window.agentId === undefined ? undefined : eq(runs.agentId, window.agentId),
  )
}

export function emptyOutcomes(agentId: string): AgentOutcomes {
  return {
    agentId,
    runs: { total: 0, succeeded: 0, failed: 0, cancelled: 0, live: 0 },
    costUsd: 0,
    pullRequests: { merged: 0, closed: 0, open: 0, unknown: 0 },
    usdPerMergedPullRequest: null,
    time: {
      queuedMs: 0,
      workedMs: 0,
      waitedOnOwnerMs: 0,
      waitedOnBudgetMs: 0,
      otherMs: 0,
    },
    handoffs: { offered: 0, taken: 0 },
  }
}

/**
 * The waits of the runs, by run. A wait counts once, from the first
 * `created_at` to the last `answered_at` of its approvals, as they overlap.
 * A wait with a `call` or `rerun` approval is a wait on the owner, as the
 * owner answers it.
 */
function waitsOf(rows: readonly ApprovalTimes[]): Map<string, Wait[]> {
  const byWait = new Map<string, Wait & { runId: string }>()
  for (const row of rows) {
    const key = `${row.runId} ${row.wait}`
    const start = row.createdAt.getTime()
    const end = row.answeredAt?.getTime() ?? null
    const owner = row.kind !== "budget"
    const known = byWait.get(key)
    if (known === undefined) {
      byWait.set(key, { runId: row.runId, start, end, owner })
      continue
    }
    known.start = Math.min(known.start, start)
    known.end =
      known.end === null || end === null ? null : Math.max(known.end, end)
    known.owner ||= owner
  }
  const byRun = new Map<string, Wait[]>()
  for (const { runId, ...wait } of byWait.values()) {
    byRun.set(runId, [...(byRun.get(runId) ?? []), wait])
  }
  return byRun
}

/**
 * The outcomes of each agent with a run in the window, by agent id. With an
 * agent id, the map holds that agent only, and it is empty when the agent
 * has no run in the window.
 */
export async function readOutcomes(
  db: Db,
  window: OutcomeWindow,
  now: Date = new Date(),
): Promise<Map<string, AgentOutcomes>> {
  const inWindow = windowOf(window)
  const taker = alias(runs, "taker")
  // One snapshot, so a run that starts between two reads counts in all or
  // in none.
  const { runRows, approvalRows, pullRows, takenRows } = await inSnapshot(
    db,
    async (tx) => {
      const runRows = await run(
        tx
          .select({
            id: runs.id,
            agentId: runs.agentId,
            state: runs.state,
            costUsd: runs.costUsd,
            createdAt: runs.createdAt,
            startedAt: runs.startedAt,
            endedAt: runs.endedAt,
            runningMs: runs.runningMs,
            handoffTask: runs.handoffTask,
          })
          .from(runs)
          .where(inWindow),
      )
      // The approval that the service gives by itself holds no wait (ticket
      // loop spec 5.5). It is the only one that one statement stores and
      // answers, so its `answered_at` is its `created_at`: both are the now()
      // of that statement.
      const approvalRows = await run(
        tx
          .select({
            runId: approvals.runId,
            wait: approvals.wait,
            kind: approvals.kind,
            createdAt: approvals.createdAt,
            answeredAt: approvals.answeredAt,
          })
          .from(approvals)
          .innerJoin(runs, eq(runs.id, approvals.runId))
          .where(
            and(
              inWindow,
              or(
                isNull(approvals.answeredAt),
                ne(approvals.answeredAt, approvals.createdAt),
              ),
            ),
          ),
      )
      // A pull request that many runs of one thread touched counts once.
      const pullRows = await run(
        tx
          .selectDistinct({
            agentId: runs.agentId,
            repository: workspaces.repository,
            number: workspaces.pullRequest,
            state: pullRequestStates.state,
          })
          .from(workspaces)
          .innerJoin(runs, eq(runs.id, workspaces.runId))
          .leftJoin(
            pullRequestStates,
            and(
              eq(pullRequestStates.repository, workspaces.repository),
              eq(pullRequestStates.number, workspaces.pullRequest),
            ),
          )
          .where(
            and(
              inWindow,
              isNotNull(workspaces.repository),
              isNotNull(workspaces.pullRequest),
            ),
          ),
      )
      // A retry of a taken handoff keeps `handoff_from`, so this counts the
      // source runs, not the runs that they started.
      const takenRows = await run(
        tx
          .select({ agentId: runs.agentId, taken: sql<number>`count(*)::int` })
          .from(runs)
          .where(
            and(
              inWindow,
              isNotNull(runs.handoffTask),
              exists(
                tx
                  .select({ one: sql`1` })
                  .from(taker)
                  .where(eq(taker.handoffFrom, runs.id)),
              ),
            ),
          )
          .groupBy(runs.agentId),
      )
      return { runRows, approvalRows, pullRows, takenRows }
    },
  )

  const at = now.getTime()
  const waits = waitsOf(approvalRows)
  const outcomes = new Map<string, AgentOutcomes>()
  const of = (agentId: string): AgentOutcomes => {
    const known = outcomes.get(agentId)
    if (known !== undefined) return known
    const made = emptyOutcomes(agentId)
    outcomes.set(agentId, made)
    return made
  }

  for (const row of runRows) {
    const agent = of(row.agentId)
    agent.runs.total += 1
    if (row.state === "succeeded") agent.runs.succeeded += 1
    else if (row.state === "failed") agent.runs.failed += 1
    else if (row.state === "cancelled") agent.runs.cancelled += 1
    else agent.runs.live += 1
    agent.costUsd += row.costUsd ?? 0
    if (row.handoffTask !== null) agent.handoffs.offered += 1

    const created = row.createdAt.getTime()
    const ended = row.endedAt?.getTime() ?? null
    const end = ended ?? at
    const queued = (row.startedAt?.getTime() ?? end) - created
    let owner = 0
    let budget = 0
    for (const wait of waits.get(row.id) ?? []) {
      const span = Math.max(0, (wait.end ?? end) - wait.start)
      if (wait.owner) owner += span
      else budget += span
    }
    const wall = end - created
    agent.time.queuedMs += queued
    agent.time.workedMs += row.runningMs
    agent.time.waitedOnOwnerMs += owner
    agent.time.waitedOnBudgetMs += budget
    agent.time.otherMs += Math.max(
      0,
      wall - queued - row.runningMs - owner - budget,
    )
  }

  for (const row of pullRows) {
    const counts = of(row.agentId).pullRequests
    if (row.state === "merged") counts.merged += 1
    else if (row.state === "closed") counts.closed += 1
    else if (row.state === "open") counts.open += 1
    else counts.unknown += 1
  }

  for (const row of takenRows) of(row.agentId).handoffs.taken = row.taken

  for (const agent of outcomes.values()) {
    // The sum of numeric(14, 6) values, with no float noise.
    agent.costUsd = Math.round(agent.costUsd * 1e6) / 1e6
    const merged = agent.pullRequests.merged
    agent.usdPerMergedPullRequest =
      merged === 0 ? null : Math.round((agent.costUsd / merged) * 1e6) / 1e6
  }
  return outcomes
}

/** True when the agent has a run, in any window. */
export async function agentHasRuns(db: Db, agentId: string): Promise<boolean> {
  const rows = await run(
    db.orm
      .select({ id: runs.id })
      .from(runs)
      .where(eq(runs.agentId, agentId))
      .limit(1),
  )
  return rows.length > 0
}
