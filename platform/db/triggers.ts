// The queries of the schedule triggers (spec 5.5, 5.9): the heartbeat, the
// worker ids of the queue, the unique key of a slot and the missed entries.
// The queue keeps its own tables in the `graphile_worker` schema. This module
// reads only its pending jobs (`pendingJobPayloads`).

import { Client } from "pg"

import type { Db } from "./pool"

const heartbeatRow = 1

// The advisory lock that one service process holds for its whole life. The
// number is the same for every start, so a second process cannot take it.
const SERVICE_LOCK_KEY = 7_204_190_113

export async function writeHeartbeat(db: Db, at: Date): Promise<void> {
  await db.query(
    `INSERT INTO service_heartbeat (id, beat_at) VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET beat_at = EXCLUDED.beat_at`,
    [heartbeatRow, at]
  )
}

export async function readHeartbeat(db: Db): Promise<Date | null> {
  const rows = await db.query<{ beat_at: Date }>(
    "SELECT beat_at FROM service_heartbeat WHERE id = $1",
    [heartbeatRow]
  )
  return rows[0]?.beat_at ?? null
}

export type ServiceLock = { release: () => Promise<void> }

/**
 * Takes the single-process lock of the service on a connection of its own.
 * Postgres drops the lock when the connection ends, also after a kill, so a
 * held lock means that a live service holds it. Returns null when it is held.
 * `onLost` runs once when the connection ends before `release`: the lock is
 * gone, and a new start can take it while this process still runs.
 */
export async function tryServiceLock(
  databaseUrl: string,
  applicationName: string,
  onLost: () => void = () => undefined
): Promise<ServiceLock | null> {
  const client = new Client({
    connectionString: databaseUrl,
    application_name: applicationName,
  })
  // A lost connection also drops the lock. The queue reports its own loss,
  // so the error here only needs a listener.
  client.on("error", () => undefined)
  await client.connect()
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS locked",
      [SERVICE_LOCK_KEY]
    )
    if (!rows[0]?.locked) {
      await client.end()
      return null
    }
  } catch (error) {
    await client.end().catch(() => undefined)
    throw error
  }
  let released = false
  client.once("end", () => {
    if (!released) onLost()
  })
  return {
    release: () => {
      released = true
      return client.end()
    },
  }
}

/**
 * The ids that hold a job of the queue. Call it only with the service lock
 * held: then each one is the worker pool of a process that is gone (spec
 * 5.5). A locked named queue is always locked by the pool of one of its
 * jobs, so these ids free the queues too.
 */
export async function listJobLockers(db: Db): Promise<string[]> {
  const rows = await db.query<{ locked_by: string }>(
    `SELECT DISTINCT locked_by FROM graphile_worker.jobs
     WHERE locked_by IS NOT NULL ORDER BY locked_by`
  )
  return rows.map((row) => row.locked_by)
}

/**
 * Takes the slot of an agent. Returns the token of the claim when this call
 * took it, and null when a run or a recent claim holds it. The primary key
 * makes two calls at once safe. A claim that has no run after 5 minutes is the
 * trace of a crash between the claim and the start, so the next call takes it
 * over with a new token. A slot that has a run already (the write of the run
 * id failed) is not taken over.
 */
export async function claimSlot(
  db: Db,
  agentId: string,
  slotKey: string
): Promise<string | null> {
  const rows = await db.query<{ claim_token: string }>(
    `INSERT INTO schedule_slots (agent_id, slot_key) VALUES ($1, $2)
     ON CONFLICT (agent_id, slot_key) DO UPDATE
       SET claimed_at = now(), claim_token = gen_random_uuid()
       WHERE schedule_slots.run_id IS NULL
         AND schedule_slots.claimed_at < now() - interval '5 minutes'
         AND NOT EXISTS (
           SELECT 1 FROM runs
           WHERE runs.agent_id = $1 AND runs.trigger_kind = 'schedule'
             AND runs.trigger_detail->>'slot' = $2)
     RETURNING claim_token`,
    [agentId, slotKey]
  )
  return rows[0]?.claim_token ?? null
}

export async function setSlotRun(
  db: Db,
  agentId: string,
  slotKey: string,
  runId: string
): Promise<void> {
  await db.query(
    "UPDATE schedule_slots SET run_id = $3 WHERE agent_id = $1 AND slot_key = $2",
    [agentId, slotKey, runId]
  )
}

/**
 * Gives a claim back, for a start that failed. It deletes the claim that
 * `token` made and only while it has no run, so a job whose claim another job
 * took over cannot delete the claim of the new owner.
 */
export async function releaseSlot(
  db: Db,
  agentId: string,
  slotKey: string,
  token: string
): Promise<void> {
  await db.query(
    `DELETE FROM schedule_slots
     WHERE agent_id = $1 AND slot_key = $2 AND claim_token = $3
       AND run_id IS NULL`,
    [agentId, slotKey, token]
  )
}

/**
 * Marks a claim as a missed slot: no run starts for it and the claim is never
 * taken over. The `infinity` time keeps the 5 minute takeover rule away.
 */
export async function markSlotMissed(
  db: Db,
  agentId: string,
  slotKey: string,
  token: string
): Promise<void> {
  await db.query(
    `UPDATE schedule_slots SET claimed_at = 'infinity'
     WHERE agent_id = $1 AND slot_key = $2 AND claim_token = $3`,
    [agentId, slotKey, token]
  )
}

/** The keys among `slotKeys` that an earlier run or claim holds. */
export async function claimedSlotKeys(
  db: Db,
  agentId: string,
  slotKeys: string[]
): Promise<Set<string>> {
  if (slotKeys.length === 0) return new Set()
  const rows = await db.query<{ slot_key: string }>(
    `SELECT slot_key FROM schedule_slots
     WHERE agent_id = $1 AND slot_key = ANY($2::text[])`,
    [agentId, slotKeys]
  )
  return new Set(rows.map((row) => row.slot_key))
}

/**
 * The payloads of the jobs of a task that still wait, run or can retry. A
 * job on its last attempt has `attempts` equal to `max_attempts` and is
 * locked, so the lock counts too. This reads the tables of the queue, which
 * is the only place that knows its pending jobs.
 */
export async function pendingJobPayloads(
  db: Db,
  taskIdentifier: string
): Promise<unknown[]> {
  // The queue makes its schema on its first start.
  const [exists] = await db.query<{ found: boolean }>(
    "SELECT to_regclass('graphile_worker._private_jobs') IS NOT NULL AS found"
  )
  if (!exists?.found) return []
  const rows = await db.query<{ payload: unknown }>(
    `SELECT jobs.payload
     FROM graphile_worker._private_jobs AS jobs
     JOIN graphile_worker._private_tasks AS tasks ON tasks.id = jobs.task_id
     WHERE tasks.identifier = $1
       AND (jobs.locked_at IS NOT NULL OR jobs.attempts < jobs.max_attempts)`,
    [taskIdentifier]
  )
  return rows.map((row) => row.payload)
}

/**
 * Why a slot made no run: the service was down past the catch-up window, or
 * the owner skipped it on the Schedule screen.
 */
export type MissedCause = "down" | "skipped"

export type MissedSlots = {
  id: string
  agentId: string
  cause: MissedCause
  /**
   * The last heartbeat before the stop. For a skipped slot, the time the
   * owner set the skip.
   */
  from: Date
  /**
   * The start of the service that found the slots. For a skipped slot, the
   * time of the slot.
   */
  to: Date
  slotCount: number
  /** The first and the last slot, as local slot keys. */
  firstSlot: string
  lastSlot: string
  createdAt: Date
}

export type NewMissedSlots = Omit<MissedSlots, "id" | "createdAt" | "cause"> & {
  /** The default is "down". */
  cause?: MissedCause
}

type MissedRow = {
  id: string
  agent_id: string
  cause: MissedCause
  from_at: Date
  to_at: Date
  slot_count: number
  first_slot: string
  last_slot: string
  created_at: Date
}

function toMissed(row: MissedRow): MissedSlots {
  return {
    id: row.id,
    agentId: row.agent_id,
    cause: row.cause,
    from: row.from_at,
    to: row.to_at,
    slotCount: row.slot_count,
    firstSlot: row.first_slot,
    lastSlot: row.last_slot,
    createdAt: row.created_at,
  }
}

export async function insertMissedSlots(
  db: Db,
  entry: NewMissedSlots
): Promise<MissedSlots> {
  const rows = await db.query<MissedRow>(
    `INSERT INTO missed_slots
       (agent_id, from_at, to_at, slot_count, first_slot, last_slot, cause)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      entry.agentId,
      entry.from,
      entry.to,
      entry.slotCount,
      entry.firstSlot,
      entry.lastSlot,
      entry.cause ?? "down",
    ]
  )
  const row = rows[0]
  if (!row) throw new Error("The insert of the missed entry returned no row.")
  return toMissed(row)
}

/** The missed entries of one agent, newest first. */
export async function listMissedSlots(
  db: Db,
  agentId: string
): Promise<MissedSlots[]> {
  const rows = await db.query<MissedRow>(
    "SELECT * FROM missed_slots WHERE agent_id = $1 ORDER BY to_at DESC, id",
    [agentId]
  )
  return rows.map(toMissed)
}

/** The missed entries of all agents, or of one, newest first. */
export async function listAllMissedSlots(
  db: Db,
  agentId?: string
): Promise<MissedSlots[]> {
  const rows = await db.query<MissedRow>(
    `SELECT * FROM missed_slots
     WHERE ($1::text IS NULL OR agent_id = $1)
     ORDER BY to_at DESC, id`,
    [agentId ?? null]
  )
  return rows.map(toMissed)
}

export type DeliveryClaim =
  // `token` identifies this claim, for `releaseDelivery`.
  | { claimed: true; token: string }
  // The delivery is known. `runId` is null while the first request still
  // starts its run.
  | { claimed: false; runId: string | null }

/** The age at which the next call takes over a delivery claim with no run. */
export const deliveryClaimExpiryMs = 5 * 60_000

/**
 * Takes a webhook delivery id of an agent. A claim that has no run after
 * `deliveryClaimExpiryMs` is the trace of a crash between the claim and the
 * start, so the next call takes it over, as claimSlot does for a schedule
 * slot. A delivery
 * that has a run (found by the delivery id in the detail of the run) is never
 * taken over, also when the write of the run id failed.
 */
export async function claimDelivery(
  db: Db,
  agentId: string,
  deliveryId: string
): Promise<DeliveryClaim> {
  const taken = await db.query<{ claim_token: string }>(
    `INSERT INTO webhook_deliveries (agent_id, delivery_id) VALUES ($1, $2)
     ON CONFLICT (agent_id, delivery_id) DO UPDATE
       SET claimed_at = now(), claim_token = gen_random_uuid()
       WHERE webhook_deliveries.run_id IS NULL
         AND webhook_deliveries.claimed_at < now() - make_interval(secs => $3)
         AND NOT EXISTS (
           SELECT 1 FROM runs
           WHERE runs.agent_id = $1 AND runs.trigger_kind = 'webhook'
             AND runs.trigger_detail->>'deliveryId' = $2)
     RETURNING claim_token`,
    [agentId, deliveryId, deliveryClaimExpiryMs / 1000]
  )
  const token = taken[0]?.claim_token
  if (token !== undefined) return { claimed: true, token }
  const rows = await db.query<{ run_id: string | null }>(
    `SELECT COALESCE(
       run_id,
       (SELECT runs.id FROM runs
        WHERE runs.agent_id = $1 AND runs.trigger_kind = 'webhook'
          AND runs.trigger_detail->>'deliveryId' = $2
        ORDER BY runs.created_at LIMIT 1)) AS run_id
     FROM webhook_deliveries WHERE agent_id = $1 AND delivery_id = $2`,
    [agentId, deliveryId]
  )
  return { claimed: false, runId: rows[0]?.run_id ?? null }
}

export async function setDeliveryRun(
  db: Db,
  agentId: string,
  deliveryId: string,
  runId: string
): Promise<void> {
  await db.query(
    "UPDATE webhook_deliveries SET run_id = $3 WHERE agent_id = $1 AND delivery_id = $2",
    [agentId, deliveryId, runId]
  )
}

/**
 * Gives a claim back, for a start that failed, so the sender may retry. Only
 * the claim that `token` made, and only while it has no run.
 */
export async function releaseDelivery(
  db: Db,
  agentId: string,
  deliveryId: string,
  token: string
): Promise<void> {
  await db.query(
    `DELETE FROM webhook_deliveries
     WHERE agent_id = $1 AND delivery_id = $2 AND claim_token = $3
       AND run_id IS NULL`,
    [agentId, deliveryId, token]
  )
}
