// The queries of the schedule triggers (spec 5.5, 5.9): the heartbeat, the
// worker ids of the queue, the unique key of a slot and the missed entries.
// The queue keeps its own tables in the `graphile_worker` schema, and this
// module does not read them.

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
 */
export async function tryServiceLock(
  databaseUrl: string,
  applicationName: string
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
  return { release: () => client.end() }
}

export async function recordWorker(db: Db, workerId: string): Promise<void> {
  await db.query(
    "INSERT INTO queue_workers (worker_id) VALUES ($1) ON CONFLICT DO NOTHING",
    [workerId]
  )
}

export async function listWorkerIds(db: Db): Promise<string[]> {
  const rows = await db.query<{ worker_id: string }>(
    "SELECT worker_id FROM queue_workers ORDER BY started_at"
  )
  return rows.map((row) => row.worker_id)
}

export async function forgetWorkers(
  db: Db,
  workerIds: string[]
): Promise<void> {
  await db.query(
    "DELETE FROM queue_workers WHERE worker_id = ANY($1::text[])",
    [workerIds]
  )
}

/**
 * Takes the slot of an agent. True when this call took it, false when a run
 * or a recent claim holds it. The primary key makes two calls at once safe. A
 * claim that has no run after 5 minutes is the trace of a crash between the
 * claim and the start, so the next call takes it over.
 */
export async function claimSlot(
  db: Db,
  agentId: string,
  slotKey: string
): Promise<boolean> {
  const rows = await db.query(
    `INSERT INTO schedule_slots (agent_id, slot_key) VALUES ($1, $2)
     ON CONFLICT (agent_id, slot_key) DO UPDATE SET claimed_at = now()
       WHERE schedule_slots.run_id IS NULL
         AND schedule_slots.claimed_at < now() - interval '5 minutes'
     RETURNING slot_key`,
    [agentId, slotKey]
  )
  return rows.length === 1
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

/** Gives a claim back, for a start that failed. */
export async function releaseSlot(
  db: Db,
  agentId: string,
  slotKey: string
): Promise<void> {
  await db.query(
    "DELETE FROM schedule_slots WHERE agent_id = $1 AND slot_key = $2",
    [agentId, slotKey]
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

export type MissedSlots = {
  id: string
  agentId: string
  /** The last heartbeat before the stop. */
  from: Date
  /** The start of the service that found the slots. */
  to: Date
  slotCount: number
  /** The first and the last slot, as local slot keys. */
  firstSlot: string
  lastSlot: string
  createdAt: Date
}

export type NewMissedSlots = Omit<MissedSlots, "id" | "createdAt">

type MissedRow = {
  id: string
  agent_id: string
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
       (agent_id, from_at, to_at, slot_count, first_slot, last_slot)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      entry.agentId,
      entry.from,
      entry.to,
      entry.slotCount,
      entry.firstSlot,
      entry.lastSlot,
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

export type DeliveryClaim =
  | { claimed: true }
  // The delivery is known. `runId` is null while the first request still
  // starts its run.
  | { claimed: false; runId: string | null }

/**
 * Takes a webhook delivery id of an agent. A claim that has no run after 5
 * minutes is the trace of a crash between the claim and the start, so the
 * next call takes it over, as claimSlot does for a schedule slot.
 */
export async function claimDelivery(
  db: Db,
  agentId: string,
  deliveryId: string
): Promise<DeliveryClaim> {
  const taken = await db.query(
    `INSERT INTO webhook_deliveries (agent_id, delivery_id) VALUES ($1, $2)
     ON CONFLICT (agent_id, delivery_id) DO UPDATE SET claimed_at = now()
       WHERE webhook_deliveries.run_id IS NULL
         AND webhook_deliveries.claimed_at < now() - interval '5 minutes'
     RETURNING delivery_id`,
    [agentId, deliveryId]
  )
  if (taken.length === 1) return { claimed: true }
  const rows = await db.query<{ run_id: string | null }>(
    "SELECT run_id FROM webhook_deliveries WHERE agent_id = $1 AND delivery_id = $2",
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

/** Gives a claim back, for a start that failed, so the sender may retry. */
export async function releaseDelivery(
  db: Db,
  agentId: string,
  deliveryId: string
): Promise<void> {
  await db.query(
    "DELETE FROM webhook_deliveries WHERE agent_id = $1 AND delivery_id = $2 AND run_id IS NULL",
    [agentId, deliveryId]
  )
}
