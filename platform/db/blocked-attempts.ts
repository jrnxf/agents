// The blocks of runs (blocked attempts spec). 0073_blocked_attempts.sql has
// the table. A denial of the owner stays in approvals, so the report reads
// it there and keeps no copy.

import { and, count, countDistinct, eq, gte, max } from "drizzle-orm"

import { run, type Db } from "./pool"
import { approvals, blockedAttempts } from "./schema"

import type { BlockedAttempt } from "../blocked/detect"

export async function insertBlockedAttempts(
  db: Db,
  owner: { runId: string; agentId: string },
  attempts: readonly BlockedAttempt[],
): Promise<void> {
  if (attempts.length === 0) return
  await run(
    db.orm.insert(blockedAttempts).values(
      attempts.map((attempt) => ({
        runId: owner.runId,
        agentId: owner.agentId,
        kind: attempt.kind,
        subject: attempt.subject.slice(0, 300),
        detail: attempt.detail,
        toolUseId: attempt.toolUseId,
      })),
    ),
  )
}

export type BlockedReportKind = BlockedAttempt["kind"] | "owner_denied"

export type BlockedReportRow = {
  kind: BlockedReportKind
  subject: string
  runs: number
  hits: number
  last: Date
}

/**
 * The blocks since a time, one row for each kind and subject, with the
 * count of runs and of hits. The most runs first, then the most hits.
 */
export async function blockedReport(
  db: Db,
  since: Date,
  kind?: BlockedReportKind,
): Promise<BlockedReportRow[]> {
  const rows: BlockedReportRow[] = []
  if (kind !== "owner_denied") {
    const found = await run(
      db.orm
        .select({
          kind: blockedAttempts.kind,
          subject: blockedAttempts.subject,
          runs: countDistinct(blockedAttempts.runId),
          hits: count(),
          last: max(blockedAttempts.createdAt),
        })
        .from(blockedAttempts)
        .where(
          and(
            gte(blockedAttempts.createdAt, since),
            kind === undefined ? undefined : eq(blockedAttempts.kind, kind),
          ),
        )
        .groupBy(blockedAttempts.kind, blockedAttempts.subject),
    )
    for (const row of found) {
      rows.push({
        kind: row.kind as BlockedReportKind,
        subject: row.subject,
        runs: row.runs,
        hits: row.hits,
        last: row.last ?? since,
      })
    }
  }
  if (kind === undefined || kind === "owner_denied") {
    const denied = await run(
      db.orm
        .select({
          subject: approvals.toolName,
          runs: countDistinct(approvals.runId),
          hits: count(),
          last: max(approvals.createdAt),
        })
        .from(approvals)
        .where(
          and(eq(approvals.state, "denied"), gte(approvals.createdAt, since)),
        )
        .groupBy(approvals.toolName),
    )
    for (const row of denied) {
      rows.push({
        kind: "owner_denied",
        subject: row.subject,
        runs: row.runs,
        hits: row.hits,
        last: row.last ?? since,
      })
    }
  }
  return rows.toSorted((a, b) => b.runs - a.runs || b.hits - a.hits)
}
