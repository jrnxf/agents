// "Start past the limit" (docs/specs/run-failure.md 4.3): the owner let one
// queued run pass one budget check. 0045_run_failure.sql has the table. The
// row is the record of who passed which limit, and the limit record of the
// run shows it.

import { eq } from "drizzle-orm"

import { run, type Db } from "./pool"
import { budgetOverrides } from "./schema"

import type { BudgetReason } from "../budget/rules"

export type BudgetOverride = { by: string; at: Date }

/** Stores an override. A second one for the same limit changes nothing. */
export async function insertBudgetOverride(
  db: Db,
  override: { runId: string; reason: BudgetReason; by: string },
): Promise<void> {
  await run(
    db.orm.insert(budgetOverrides).values(override).onConflictDoNothing(),
  )
}

/** The overrides of a run, by the budget reason that each one passes. */
export async function listBudgetOverrides(
  db: Db,
  runId: string,
): Promise<Map<BudgetReason, BudgetOverride>> {
  const rows = await run(
    db.orm
      .select()
      .from(budgetOverrides)
      .where(eq(budgetOverrides.runId, runId)),
  )
  // The CHECK of the table holds reason to BudgetReason.
  return new Map(
    rows.map((row) => [row.reason as BudgetReason, { by: row.by, at: row.at }]),
  )
}
