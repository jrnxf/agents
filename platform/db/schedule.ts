// The queries of the schedule controls (spec 7): pause, skip, and the late
// runs of the schedule screen.

import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { missedSlots, runs, scheduleControls, scheduleSkips } from "./schema"

function controlOf(key: ScheduleKey) {
  return and(
    eq(scheduleControls.agentId, key.agentId),
    eq(scheduleControls.scheduleIndex, key.index),
  )
}

function skipOf(key: ScheduleKey, slotKey: string) {
  return and(
    eq(scheduleSkips.agentId, key.agentId),
    eq(scheduleSkips.scheduleIndex, key.index),
    eq(scheduleSkips.slotKey, slotKey),
  )
}

export type ScheduleKey = { agentId: string; index: number }

export async function isSchedulePaused(
  db: Db,
  key: ScheduleKey,
): Promise<boolean> {
  const rows = await run(
    db.orm
      .select({ paused: scheduleControls.paused })
      .from(scheduleControls)
      .where(controlOf(key)),
  )
  return rows[0]?.paused ?? false
}

/** The paused schedules, as `agentId` and `index`. */
export async function listPausedSchedules(db: Db): Promise<ScheduleKey[]> {
  return run(
    db.orm
      .select({
        agentId: scheduleControls.agentId,
        index: scheduleControls.scheduleIndex,
      })
      .from(scheduleControls)
      .where(eq(scheduleControls.paused, true)),
  )
}

export async function setSchedulePaused(
  db: Db,
  key: ScheduleKey,
  paused: boolean,
): Promise<void> {
  await run(
    db.orm
      .insert(scheduleControls)
      .values({ agentId: key.agentId, scheduleIndex: key.index, paused })
      .onConflictDoUpdate({
        target: [scheduleControls.agentId, scheduleControls.scheduleIndex],
        set: { paused: sql`excluded.paused`, updatedAt: sql`now()` },
      }),
  )
}

/** Marks a slot as skipped. A second call for the same slot does nothing. */
export async function addScheduleSkip(
  db: Db,
  key: ScheduleKey,
  slotKey: string,
): Promise<void> {
  await run(
    db.orm
      .insert(scheduleSkips)
      .values({ agentId: key.agentId, scheduleIndex: key.index, slotKey })
      .onConflictDoNothing(),
  )
}

/** The skipped slot keys of the schedules, as `agentId`, `index` and key. */
export async function listScheduleSkips(
  db: Db,
): Promise<(ScheduleKey & { slotKey: string })[]> {
  return run(
    db.orm
      .select({
        agentId: scheduleSkips.agentId,
        index: scheduleSkips.scheduleIndex,
        slotKey: scheduleSkips.slotKey,
      })
      .from(scheduleSkips),
  )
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
  slot: { key: string; at: Date },
): Promise<boolean> {
  // A data-modifying CTE, so the statement is SQL.
  const { rows } = await run(
    db.orm.execute(
      sql`WITH taken AS (
        DELETE FROM ${scheduleSkips}
        WHERE ${skipOf(key, slot.key)}
        RETURNING ${scheduleSkips.createdAt}
      )
      INSERT INTO ${missedSlots}
        (agent_id, from_at, to_at, slot_count, first_slot, last_slot, cause)
      SELECT ${key.agentId}, created_at, ${slot.at.toISOString()}::timestamptz,
        1, ${slot.key}, ${slot.key}, 'skipped' FROM taken
      RETURNING id`,
    ),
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
  slotKey: string,
): Promise<boolean> {
  const rows = await run(
    db.orm
      .delete(scheduleSkips)
      .where(skipOf(key, slotKey))
      .returning({ slotKey: scheduleSkips.slotKey }),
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
// One field of the trigger detail of a run, as text.
function detail(field: string) {
  return sql<string>`${runs.triggerDetail}->>${field}`
}

export async function listLateScheduleRuns(
  db: Db,
  since: Date,
): Promise<LateScheduleRun[]> {
  const rows = await run(
    db.orm
      .select({
        id: runs.id,
        agentId: runs.agentId,
        number: runs.number,
        slot: detail("slot"),
        slotAt: detail("slotAt"),
        startedAt: runs.startedAt,
        createdAt: runs.createdAt,
      })
      .from(runs)
      .where(
        and(
          eq(runs.triggerKind, "schedule"),
          sql`${detail("late")} = 'true'`,
          isNotNull(detail("slot")),
          isNotNull(detail("slotAt")),
          gte(runs.createdAt, since),
        ),
      )
      .orderBy(desc(runs.createdAt), runs.id),
  )
  return rows.map((row) => ({
    runId: row.id,
    agentId: row.agentId,
    number: row.number,
    slot: row.slot,
    slotAt: new Date(row.slotAt),
    startedAt: row.startedAt ?? row.createdAt,
  }))
}
