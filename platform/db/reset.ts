// The command that clears the database, for the owner during development.
//
//   bun run db:reset          shows what a reset deletes, and changes nothing
//   bun run db:reset --yes    deletes the run history
//   bun run db:reset --all --yes
//                             deletes every table and applies the migrations again
//
// The run history is each run with its steps, events, approvals, tool calls and
// transcripts, the run numbers of each agent, the missed slots and the machine
// samples. A history reset keeps the agent store, the phone subscriptions and
// the schedule controls. It also keeps the claimed schedule slots and the
// webhook delivery ids, without their run links, so a reset never starts a
// slot or a delivery again.

import { loadConfig } from "../config"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"

export const resetUsage = `Usage:
  bun run db:reset [--all] [--yes]`

/** The tables that a history reset empties, in the order of the report. */
export const historyTables = [
  "runs",
  "run_steps",
  "run_events",
  "approvals",
  "tool_calls",
  "session_entries",
  "agent_run_counters",
  "missed_slots",
  "machine_samples",
] as const

/** The states of a run that a process can still change. */
const liveStates = ["queued", "running", "waiting"]

export type ResetResult = { output: string; code: 0 | 1 }

async function countRows(db: Db): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  for (const table of historyTables) {
    const [row] = await db.query<{ count: string }>(
      `SELECT count(*) FROM ${table}`
    )
    counts.set(table, Number(row?.count ?? 0))
  }
  return counts
}

function report(counts: Map<string, number>): string {
  return historyTables
    .map((table) => `  ${table}: ${counts.get(table) ?? 0}`)
    .join("\n")
}

async function liveRuns(db: Db): Promise<number> {
  const [row] = await db.query<{ count: string }>(
    "SELECT count(*) FROM runs WHERE state = ANY($1)",
    [liveStates]
  )
  return Number(row?.count ?? 0)
}

async function resetHistory(db: Db): Promise<void> {
  const client = await db.pool.connect()
  try {
    await client.query("BEGIN")
    // The slot and delivery rows stay, so a reset never fires them again.
    // Their foreign keys are ON DELETE RESTRICT, so the links go first. A slot
    // with no run and no matching run can be claimed again after 5 minutes,
    // so each slot gets the `infinity` time that markSlotMissed uses.
    await client.query(
      `UPDATE schedule_slots SET run_id = NULL, claimed_at = 'infinity'
       WHERE run_id IS NOT NULL`
    )
    await client.query(
      "UPDATE webhook_deliveries SET run_id = NULL WHERE run_id IS NOT NULL"
    )
    // TRUNCATE refuses a table that another table references, even with no
    // linked rows, so the runs go by DELETE. The steps, events, approvals and
    // tool calls of a run go with it (ON DELETE CASCADE).
    await client.query("DELETE FROM runs")
    await client.query(
      `TRUNCATE session_entries, agent_run_counters, missed_slots,
         machine_samples RESTART IDENTITY`
    )
    await client.query("COMMIT")
  } catch (error) {
    await client.query("ROLLBACK")
    throw error
  } finally {
    client.release()
  }
}

/** The service writes its heartbeat each 15 s while it runs. */
async function serviceIsUp(db: Db): Promise<boolean> {
  const [row] = await db.query<{ up: boolean }>(
    `SELECT beat_at > now() - interval '1 minute' AS up FROM service_heartbeat`
  )
  return row?.up === true
}

async function resetAll(db: Db, databaseUrl: string): Promise<string[]> {
  // The role of the service owns the database, so it owns the public schema
  // (PostgreSQL 15 and later). V1 uses no extension that a drop would lose.
  // The queue makes its own schema again at the next start of the service.
  await db.query("DROP SCHEMA IF EXISTS graphile_worker CASCADE")
  await db.query("DROP SCHEMA public CASCADE")
  await db.query("CREATE SCHEMA public")
  return migrate(databaseUrl)
}

export async function runReset(
  args: readonly string[],
  deps: { db: Db; databaseUrl: string }
): Promise<ResetResult> {
  const known = new Set(["--all", "--yes"])
  if (args.some((arg) => !known.has(arg))) {
    return { output: resetUsage, code: 1 }
  }
  const all = args.includes("--all")
  const yes = args.includes("--yes")

  const live = await liveRuns(deps.db)
  if (live > 0) {
    return {
      output: `${live} run(s) are queued, running or waiting. Cancel them or stop the service, then reset.`,
      code: 1,
    }
  }

  const counts = await countRows(deps.db)
  if (!yes) {
    const scope = all
      ? "every table, including the agent store, the phone subscriptions and the schedule controls"
      : "the run history"
    return {
      output: `A reset deletes ${scope}. The history now holds:\n${report(counts)}\nRun it again with --yes to delete.`,
      code: 0,
    }
  }

  if (all) {
    if (await serviceIsUp(deps.db)) {
      return {
        output:
          "The service is running. Stop it first, because --all also deletes the job queue.",
        code: 1,
      }
    }
    const applied = await resetAll(deps.db, deps.databaseUrl)
    return {
      output: `Deleted every table and applied ${applied.length} migrations. Start the service again.`,
      code: 0,
    }
  }
  await resetHistory(deps.db)
  return {
    output: `Deleted the run history:\n${report(counts)}\nThe next run of each agent is #1.`,
    code: 0,
  }
}

if (import.meta.main) {
  const { databaseUrl } = loadConfig(process.env)
  const db = createDb(databaseUrl)
  try {
    const result = await runReset(process.argv.slice(2), { db, databaseUrl })
    const write = result.code === 0 ? console.log : console.error
    write(result.output)
    process.exitCode = result.code
  } finally {
    await db.close()
  }
}
