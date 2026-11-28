// The queries of the machine screen (spec 7): the samples of the host, and
// the readings of the database and the runs.

import type { Db } from "./pool"

export type MachineSampleRow = {
  at: Date
  load1: number
  freeMemoryBytes: number
  diskFreeBytes: number | null
  dbBytes: number | null
  liveRuns: number
  queuedRuns: number
}

type SampleRow = {
  at: Date
  load1: number
  free_memory_bytes: string
  disk_free_bytes: string | null
  db_bytes: string | null
  live_runs: number
  queued_runs: number
}

const nullableNumber = (value: string | null) =>
  value === null ? null : Number(value)

export async function insertMachineSample(
  db: Db,
  sample: MachineSampleRow
): Promise<void> {
  await db.query(
    `INSERT INTO machine_samples
       (at, load1, free_memory_bytes, disk_free_bytes, db_bytes, live_runs,
        queued_runs)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (at) DO NOTHING`,
    [
      sample.at,
      sample.load1,
      Math.round(sample.freeMemoryBytes),
      sample.diskFreeBytes === null ? null : Math.round(sample.diskFreeBytes),
      sample.dbBytes === null ? null : Math.round(sample.dbBytes),
      sample.liveRuns,
      sample.queuedRuns,
    ]
  )
}

/** Deletes the samples older than `before`. Returns how many it deleted. */
export async function deleteMachineSamplesBefore(
  db: Db,
  before: Date
): Promise<number> {
  const rows = await db.query(
    "DELETE FROM machine_samples WHERE at < $1 RETURNING at",
    [before]
  )
  return rows.length
}

/** The samples since `since`, oldest first. */
export async function listMachineSamples(
  db: Db,
  since: Date
): Promise<MachineSampleRow[]> {
  const rows = await db.query<SampleRow>(
    "SELECT * FROM machine_samples WHERE at >= $1 ORDER BY at",
    [since]
  )
  return rows.map((row) => ({
    at: row.at,
    load1: row.load1,
    freeMemoryBytes: Number(row.free_memory_bytes),
    diskFreeBytes: nullableNumber(row.disk_free_bytes),
    dbBytes: nullableNumber(row.db_bytes),
    liveRuns: row.live_runs,
    queuedRuns: row.queued_runs,
  }))
}

export type DatabaseReading = {
  version: string
  sizeBytes: number
  connections: number
  maxConnections: number
}

export async function readDatabase(db: Db): Promise<DatabaseReading> {
  const rows = await db.query<{
    version: string
    size: string
    connections: string
    max_connections: string
  }>(
    `SELECT current_setting('server_version') AS version,
            pg_database_size(current_database()) AS size,
            (SELECT count(*) FROM pg_stat_activity
             WHERE datname = current_database()) AS connections,
            current_setting('max_connections') AS max_connections`
  )
  const row = rows[0]
  if (!row) throw new Error("The database reading returned no row.")
  return {
    version: row.version,
    sizeBytes: Number(row.size),
    connections: Number(row.connections),
    maxConnections: Number(row.max_connections),
  }
}

export type RunCounts = {
  running: number
  queued: number
  /** The age of the oldest queued run, in milliseconds. Null with none. */
  oldestQueuedMs: number | null
}

export async function readRunCounts(db: Db): Promise<RunCounts> {
  const rows = await db.query<{
    running: string
    queued: string
    oldest_ms: string | null
  }>(
    `SELECT count(*) FILTER (WHERE state = 'running') AS running,
            count(*) FILTER (WHERE state = 'queued') AS queued,
            (extract(epoch FROM now() - min(created_at)
               FILTER (WHERE state = 'queued')) * 1000) AS oldest_ms
     FROM runs WHERE state IN ('running', 'queued')`
  )
  const row = rows[0]
  return {
    running: Number(row?.running ?? 0),
    queued: Number(row?.queued ?? 0),
    oldestQueuedMs: row?.oldest_ms == null ? null : Number(row.oldest_ms),
  }
}
