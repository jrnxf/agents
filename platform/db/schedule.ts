// The queries of the schedule controls (spec 7): pause, skip, and the late
// runs of the schedule screen.

import type { Db } from "./pool"

export type ScheduleKey = { agentId: string; index: number }

export async function isSchedulePaused(
  db: Db,
  key: ScheduleKey
): Promise<boolean> {
  const rows = await db.query<{ paused: boolean }>(
    `SELECT paused FROM schedule_controls
     WHERE agent_id = $1 AND schedule_index = $2`,
    [key.agentId, key.index]
  )
  return rows[0]?.paused ?? false
}

/** The paused schedules, as `agentId` and `index`. */
export async function listPausedSchedules(db: Db): Promise<ScheduleKey[]> {
  const rows = await db.query<{ agent_id: string; schedule_index: number }>(
    "SELECT agent_id, schedule_index FROM schedule_controls WHERE paused"
  )
  return rows.map((row) => ({
    agentId: row.agent_id,
    index: row.schedule_index,
  }))
}

export async function setSchedulePaused(
  db: Db,
  key: ScheduleKey,
  paused: boolean
): Promise<void> {
  await db.query(
    `INSERT INTO schedule_controls (agent_id, schedule_index, paused)
     VALUES ($1, $2, $3)
     ON CONFLICT (agent_id, schedule_index)
     DO UPDATE SET paused = EXCLUDED.paused, updated_at = now()`,
    [key.agentId, key.index, paused]
  )
}

/** Marks a slot as skipped. A second call for the same slot does nothing. */
export async function addScheduleSkip(
  db: Db,
  key: ScheduleKey,
  slotKey: string
): Promise<void> {
  await db.query(
    `INSERT INTO schedule_skips (agent_id, schedule_index, slot_key)
     VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [key.agentId, key.index, slotKey]
  )
}

/** The skipped slot keys of the schedules, as `agentId`, `index` and key. */
export async function listScheduleSkips(
  db: Db
): Promise<(ScheduleKey & { slotKey: string })[]> {
  const rows = await db.query<{
    agent_id: string
    schedule_index: number
    slot_key: string
  }>("SELECT agent_id, schedule_index, slot_key FROM schedule_skips")
  return rows.map((row) => ({
    agentId: row.agent_id,
    index: row.schedule_index,
    slotKey: row.slot_key,
  }))
}

/**
 * Takes a skip for a slot that fires, and stores its entry with the cause
 * "skipped" in the same statement. Returns true when the slot was skipped.
 * The skip row goes with the take, so the skip counts once. One statement
 * means a failed write keeps the skip for the retry of the slot.
 */
export async function takeScheduleSkip(
  db: Db,
  key: ScheduleKey,
  slot: { key: string; at: Date }
): Promise<boolean> {
  const rows = await db.query(
    `WITH taken AS (
       DELETE FROM schedule_skips
       WHERE agent_id = $1 AND schedule_index = $2 AND slot_key = $3
       RETURNING created_at
     )
     INSERT INTO missed_slots
       (agent_id, from_at, to_at, slot_count, first_slot, last_slot, cause)
     SELECT $1, created_at, $4, 1, $3, $3, 'skipped' FROM taken
     RETURNING id`,
    [key.agentId, key.index, slot.key, slot.at]
  )
  return rows.length > 0
}

/**
 * Removes the skip of a slot that has not fired yet. Returns false when the
 * slot had no skip.
 */
export async function removeScheduleSkip(
  db: Db,
  key: ScheduleKey,
  slotKey: string
): Promise<boolean> {
  const rows = await db.query(
    `DELETE FROM schedule_skips
     WHERE agent_id = $1 AND schedule_index = $2 AND slot_key = $3
     RETURNING slot_key`,
    [key.agentId, key.index, slotKey]
  )
  return rows.length > 0
}

export type LateScheduleRun = {
  runId: string
  agentId: string
  number: number
  /** The local slot key of the run. */
  slot: string
  /** The UTC minute of the slot. */
  slotAt: Date
  startedAt: Date
}

/**
 * The runs of schedule slots that started late since `since`: the slots that
 * the queue ran after a restart.
 */
export async function listLateScheduleRuns(
  db: Db,
  since: Date
): Promise<LateScheduleRun[]> {
  const rows = await db.query<{
    id: string
    agent_id: string
    number: number
    slot: string
    slot_at: string
    started_at: Date | null
    created_at: Date
  }>(
    `SELECT id, agent_id, number, trigger_detail->>'slot' AS slot,
            trigger_detail->>'slotAt' AS slot_at, started_at, created_at
     FROM runs
     WHERE trigger_kind = 'schedule'
       AND trigger_detail->>'late' = 'true'
       AND trigger_detail->>'slot' IS NOT NULL
       AND trigger_detail->>'slotAt' IS NOT NULL
       AND created_at >= $1
     ORDER BY created_at DESC, id`,
    [since]
  )
  return rows.map((row) => ({
    runId: row.id,
    agentId: row.agent_id,
    number: row.number,
    slot: row.slot,
    slotAt: new Date(row.slot_at),
    startedAt: row.started_at ?? row.created_at,
  }))
}
