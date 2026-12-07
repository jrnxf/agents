import type { Db } from "@/platform/db/pool"
import type { UsageSample } from "@/platform/db/usage"

/** The samples of one run, in the order of its event log. For tests. */
export async function listRunSamples(
  db: Db,
  runId: string,
): Promise<UsageSample[]> {
  const rows = await db.query<{
    run_id: string
    seq: number
    window_name: string | null
    utilization: number | null
    resets_at: Date | null
    status: string
    sampled_at: Date
  }>(`SELECT * FROM usage_samples WHERE run_id = $1 ORDER BY seq`, [runId])
  return rows.map((row) => ({
    runId: row.run_id,
    seq: row.seq,
    window: row.window_name,
    utilization: row.utilization,
    resetsAt: row.resets_at,
    status: row.status,
    sampledAt: row.sampled_at,
  }))
}
