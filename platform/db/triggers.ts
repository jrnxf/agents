// The queries of the schedule triggers (spec 5.5, 5.9): the heartbeat, the
// worker ids of the queue, the unique key of a slot and the missed entries.
// The queue keeps its own tables in the `graphile_worker` schema. This module
// reads only its pending jobs (`pendingJobPayloads`).

import { and, asc, desc, eq, isNull, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"

import { run, type Db } from "./pool"
import {
  missedSlots,
  runs,
  scheduleSlots,
  serviceHeartbeat,
  webhookDeliveries,
} from "./schema"

const heartbeatRow = 1

// The advisory lock that one service process holds for its whole life. The
// number is the same for every start, so a second process cannot take it.
const SERVICE_LOCK_KEY = 7_204_190_113

function slotOf(agentId: string, slotKey: string) {
  return and(
    eq(scheduleSlots.agentId, agentId),
    eq(scheduleSlots.slotKey, slotKey),
  )
}

function deliveryOf(agentId: string, deliveryId: string) {
  return and(
    eq(webhookDeliveries.agentId, agentId),
    eq(webhookDeliveries.deliveryId, deliveryId),
  )
}

// The runs of an agent that a trigger started, found by a field of their
// trigger detail.
function triggeredBy(
  agentId: string,
  kind: "schedule" | "webhook",
  field: string,
  value: string,
) {
  return and(
    eq(runs.agentId, agentId),
    eq(runs.triggerKind, kind),
    sql`${runs.triggerDetail}->>${field} = ${value}`,
  )
}

function runOf(
  agentId: string,
  kind: "schedule" | "webhook",
  field: string,
  value: string,
) {
  return sql`SELECT 1 FROM ${runs} WHERE ${triggeredBy(agentId, kind, field, value)}`
}

export async function writeHeartbeat(db: Db, at: Date): Promise<void> {
  await run(
    db.orm
      .insert(serviceHeartbeat)
      .values({ id: heartbeatRow, beatAt: at })
      .onConflictDoUpdate({
        target: serviceHeartbeat.id,
        set: { beatAt: sql`excluded.beat_at` },
      }),
  )
}

export async function readHeartbeat(db: Db): Promise<Date | null> {
  const rows = await run(
    db.orm
      .select({ beatAt: serviceHeartbeat.beatAt })
      .from(serviceHeartbeat)
      .where(eq(serviceHeartbeat.id, heartbeatRow)),
  )
  return rows[0]?.beatAt ?? null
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
  onLost: () => void = () => undefined,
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
    const { rows } = await run(
      drizzle({ client }).execute<{ locked: boolean }>(
        sql`SELECT pg_try_advisory_lock(${SERVICE_LOCK_KEY}) AS locked`,
      ),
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
  // The table belongs to the queue, so the schema does not describe it.
  const { rows } = await run(
    db.orm.execute<{ locked_by: string }>(
      sql`SELECT DISTINCT locked_by FROM graphile_worker.jobs
        WHERE locked_by IS NOT NULL ORDER BY locked_by`,
    ),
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
  slotKey: string,
): Promise<string | null> {
  const rows = await run(
    db.orm
      .insert(scheduleSlots)
      .values({ agentId, slotKey })
      .onConflictDoUpdate({
        target: [scheduleSlots.agentId, scheduleSlots.slotKey],
        set: { claimedAt: sql`now()`, claimToken: sql`gen_random_uuid()` },
        setWhere: sql`${scheduleSlots.runId} IS NULL
          AND ${scheduleSlots.claimedAt} < now() - interval '5 minutes'
          AND NOT EXISTS (${runOf(agentId, "schedule", "slot", slotKey)})`,
      })
      .returning({ claimToken: scheduleSlots.claimToken }),
  )
  return rows[0]?.claimToken ?? null
}

export async function setSlotRun(
  db: Db,
  agentId: string,
  slotKey: string,
  runId: string,
): Promise<void> {
  await run(
    db.orm.update(scheduleSlots).set({ runId }).where(slotOf(agentId, slotKey)),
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
  token: string,
): Promise<void> {
  await run(
    db.orm
      .delete(scheduleSlots)
      .where(
        and(
          slotOf(agentId, slotKey),
          eq(scheduleSlots.claimToken, token),
          isNull(scheduleSlots.runId),
        ),
      ),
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
  token: string,
): Promise<void> {
  await run(
    db.orm
      .update(scheduleSlots)
      .set({ claimedAt: "infinity" })
      .where(
        and(slotOf(agentId, slotKey), eq(scheduleSlots.claimToken, token)),
      ),
  )
}

/** The keys among `slotKeys` that an earlier run or claim holds. */
export async function claimedSlotKeys(
  db: Db,
  agentId: string,
  slotKeys: string[],
): Promise<Set<string>> {
  if (slotKeys.length === 0) return new Set()
  const rows = await run(
    db.orm
      .select({ slotKey: scheduleSlots.slotKey })
      .from(scheduleSlots)
      .where(
        and(
          eq(scheduleSlots.agentId, agentId),
          sql`${scheduleSlots.slotKey} = ANY(${sql.param(slotKeys)}::text[])`,
        ),
      ),
  )
  return new Set(rows.map((row) => row.slotKey))
}

/**
 * The payloads of the jobs of a task that still wait, run or can retry. A
 * job on its last attempt has `attempts` equal to `max_attempts` and is
 * locked, so the lock counts too. This reads the tables of the queue, which
 * is the only place that knows its pending jobs.
 */
export async function pendingJobPayloads(
  db: Db,
  taskIdentifier: string,
): Promise<unknown[]> {
  // The queue makes its schema on its first start.
  // The tables belong to the queue, so the schema does not describe them.
  const exists = await run(
    db.orm.execute<{ found: boolean }>(
      sql`SELECT to_regclass('graphile_worker._private_jobs') IS NOT NULL AS found`,
    ),
  )
  if (!exists.rows[0]?.found) return []
  const { rows } = await run(
    db.orm.execute<{ payload: unknown }>(
      sql`SELECT jobs.payload
        FROM graphile_worker._private_jobs AS jobs
        JOIN graphile_worker._private_tasks AS tasks ON tasks.id = jobs.task_id
        WHERE tasks.identifier = ${taskIdentifier}
          AND (jobs.locked_at IS NOT NULL OR jobs.attempts < jobs.max_attempts)`,
    ),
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

type MissedRow = typeof missedSlots.$inferSelect

function toMissed(row: MissedRow): MissedSlots {
  return {
    id: row.id,
    agentId: row.agentId,
    cause: row.cause as MissedCause,
    from: row.fromAt,
    to: row.toAt,
    slotCount: row.slotCount,
    firstSlot: row.firstSlot,
    lastSlot: row.lastSlot,
    createdAt: row.createdAt,
  }
}

const newestMissedFirst = [desc(missedSlots.toAt), asc(missedSlots.id)]

export async function insertMissedSlots(
  db: Db,
  entry: NewMissedSlots,
): Promise<MissedSlots> {
  const rows = await run(
    db.orm
      .insert(missedSlots)
      .values({
        agentId: entry.agentId,
        fromAt: entry.from,
        toAt: entry.to,
        slotCount: entry.slotCount,
        firstSlot: entry.firstSlot,
        lastSlot: entry.lastSlot,
        cause: entry.cause ?? "down",
      })
      .returning(),
  )
  const row = rows[0]
  if (!row) throw new Error("The insert of the missed entry returned no row.")
  return toMissed(row)
}

/** The missed entries of one agent, newest first. */
export async function listMissedSlots(
  db: Db,
  agentId: string,
): Promise<MissedSlots[]> {
  const rows = await run(
    db.orm
      .select()
      .from(missedSlots)
      .where(eq(missedSlots.agentId, agentId))
      .orderBy(...newestMissedFirst),
  )
  return rows.map(toMissed)
}

/** The missed entries of all agents, or of one, newest first. */
export async function listAllMissedSlots(
  db: Db,
  agentId?: string,
): Promise<MissedSlots[]> {
  const rows = await run(
    db.orm
      .select()
      .from(missedSlots)
      .where(
        agentId === undefined ? undefined : eq(missedSlots.agentId, agentId),
      )
      .orderBy(...newestMissedFirst),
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
  deliveryId: string,
): Promise<DeliveryClaim> {
  const taken = await run(
    db.orm
      .insert(webhookDeliveries)
      .values({ agentId, deliveryId })
      .onConflictDoUpdate({
        target: [webhookDeliveries.agentId, webhookDeliveries.deliveryId],
        set: { claimedAt: sql`now()`, claimToken: sql`gen_random_uuid()` },
        setWhere: sql`${webhookDeliveries.runId} IS NULL
          AND ${webhookDeliveries.claimedAt}
            < now() - make_interval(secs => ${deliveryClaimExpiryMs / 1000})
          AND NOT EXISTS (${runOf(agentId, "webhook", "deliveryId", deliveryId)})`,
      })
      .returning({ claimToken: webhookDeliveries.claimToken }),
  )
  const token = taken[0]?.claimToken
  if (token !== undefined) return { claimed: true, token }
  const firstRun = db.orm
    .select({ id: runs.id })
    .from(runs)
    .where(triggeredBy(agentId, "webhook", "deliveryId", deliveryId))
    .orderBy(runs.createdAt)
    .limit(1)
  const rows = await run(
    db.orm
      .select({
        runId: sql<
          string | null
        >`COALESCE(${webhookDeliveries.runId}, (${firstRun}))`,
      })
      .from(webhookDeliveries)
      .where(deliveryOf(agentId, deliveryId)),
  )
  return { claimed: false, runId: rows[0]?.runId ?? null }
}

export async function setDeliveryRun(
  db: Db,
  agentId: string,
  deliveryId: string,
  runId: string,
): Promise<void> {
  await run(
    db.orm
      .update(webhookDeliveries)
      .set({ runId })
      .where(deliveryOf(agentId, deliveryId)),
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
  token: string,
): Promise<void> {
  await run(
    db.orm
      .delete(webhookDeliveries)
      .where(
        and(
          deliveryOf(agentId, deliveryId),
          eq(webhookDeliveries.claimToken, token),
          isNull(webhookDeliveries.runId),
        ),
      ),
  )
}
