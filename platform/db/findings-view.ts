// The reads of the Known issues screen (findings spec 5.8) that the store
// does not have: the number of findings in each state. Apart from
// findings.ts, which the report and the trigger change.

import { sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { findings } from "./schema"

import type { FindingState } from "../findings/check"

/** The number of findings in each state. A state with none counts 0. */
export async function countFindingsByState(
  db: Db,
): Promise<Record<FindingState, number>> {
  const rows = await run(
    db.orm
      .select({ state: findings.state, count: sql<number>`count(*)::int` })
      .from(findings)
      .groupBy(findings.state),
  )
  const counts: Record<FindingState, number> = { open: 0, known: 0, fixed: 0 }
  for (const row of rows) {
    if (row.state === "open" || row.state === "known" || row.state === "fixed")
      counts[row.state] = row.count
  }
  return counts
}
