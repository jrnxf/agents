// Schedule triggers on top of the queue (spec 5.9). The crontab has one UTC
// line for each schedule of each agent, with `fill` equal to the catch-up
// window. The task of a line asks `matchSlot` if the minute is a slot in the
// time zone of the agent, and starts one run for each local slot. The unique
// key (agent, local slot key) holds this across a backfill, a live fire and
// the repeated hour of an autumn change.
import { z } from "zod"

import {
  isSchedulePaused,
  listPausedSchedules,
  takeScheduleSkip,
} from "../db/schedule"
import {
  claimSlot,
  claimedSlotKeys,
  insertMissedSlots,
  markSlotMissed,
  pendingJobPayloads,
  releaseSlot,
  setSlotRun,
  type MissedSlots,
} from "../db/triggers"
import {
  matchSlot,
  slotsInRange,
  utcCandidateLine,
  type LocalSlot,
} from "./slots"

import type { Db } from "../db/pool"
import type { Agent, ScheduleTrigger } from "../define"
import type { Registry } from "../registry"
import type { Executor } from "../runs/executor"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

// A stop longer than this is not scanned for missed slots beyond it.
const MAX_SCAN_MS = 366 * DAY

export const SCHEDULE_TASK = "schedule"

// A run that starts more than this after its slot is marked late. The queue
// fires a minute a few seconds after it starts, so a short delay is normal.
const LATE_AFTER_MS = MINUTE

// The queue retries a failed job with a growing delay (about 1.5 minutes in
// all for 4 attempts). The age check of `handleSlot` stops a retry that comes
// after the catch-up window, so a short cap is enough.
const SLOT_MAX_ATTEMPTS = 4

export type SubmitSlot = Executor["submit"]

export type ScheduleItem = {
  agentId: string
  /** The place of the trigger in `agent.triggers`. */
  index: number
  trigger: ScheduleTrigger
}

export function scheduleItems(registry: Registry): ScheduleItem[] {
  const items: ScheduleItem[] = []
  for (const agent of registry.agents()) {
    for (const [index, trigger] of agent.triggers.entries()) {
      if (trigger.kind === "schedule") {
        items.push({ agentId: agent.id, index, trigger })
      }
    }
  }
  return items
}

/** The id of a schedule: the agent id and the place of its trigger. */
export function scheduleId(item: { agentId: string; index: number }): string {
  return `${item.agentId}-s${item.index}`
}

/** The parts of a schedule id, or null when the text is not one. */
export function parseScheduleId(
  id: string,
): { agentId: string; index: number } | null {
  const match = /^(.+)-s(\d+)$/.exec(id)
  if (!match?.[1] || match[2] === undefined) return null
  return { agentId: match[1], index: Number(match[2]) }
}

/**
 * The crontab text for the queue: one line for each schedule. `fill` is the
 * catch-up window in whole minutes, rounded up, so the queue runs the slots
 * that were missed inside it when the service starts again.
 */
export function crontabFor(registry: Registry): string {
  return scheduleItems(registry)
    .map((item) => {
      const { cron, timeZone, catchUpMs } = item.trigger
      const line = utcCandidateLine(cron, timeZone)
      const fill = `${Math.ceil(catchUpMs / MINUTE)}m`
      const payload = JSON.stringify({
        agentId: item.agentId,
        index: item.index,
      })
      return `${line} ${SCHEDULE_TASK} ?id=${scheduleId(item)}&fill=${fill}&max=${SLOT_MAX_ATTEMPTS} ${payload}`
    })
    .join("\n")
}

const slotPayload = z.object({
  agentId: z.string(),
  index: z.number().int().nonnegative(),
  _cron: z.object({ ts: z.string(), backfilled: z.boolean() }),
})

export type SlotOutcome =
  | "started"
  | "duplicate"
  | "no-match"
  | "unknown"
  | "missed"
  /** The owner paused the schedule. The slot makes no run. */
  | "paused"
  /** The owner skipped this slot. It makes no run. */
  | "skipped"
  /** A tool of the agent has an env variable that is not set. No run. */
  | "broken"

export type SlotDeps = {
  db: Db
  registry: Registry
  submit: SubmitSlot
  /** The clock. A test sets it. */
  now?: () => Date
}

function scheduleOf(
  registry: Registry,
  agentId: string,
  index: number,
): { agent: Agent; trigger: ScheduleTrigger } | null {
  const agent = registry.getAgent(agentId)
  const trigger = agent?.triggers[index]
  if (!agent || trigger?.kind !== "schedule") return null
  return { agent, trigger }
}

/**
 * The task of one cron minute. It starts a run when the minute is a slot of
 * the schedule in its time zone and the slot has no run yet. A job for an
 * agent or a schedule that no longer exists does nothing.
 *
 * The age of the slot decides, whatever the queue says: a job that is older
 * than the catch-up window (a job of a crashed worker, or a retry after a
 * backoff) starts no run and stores a missed entry (spec 5.9). A run that
 * starts from a backfill, more than a minute after its slot, or at the first
 * minute after a spring change for a time that did not exist, gets
 * `late: true` in its trigger detail. The run view shows "Started late: slot
 * <key>, started <time>" from the detail and the start time of the run.
 */
export async function handleSlot(
  deps: SlotDeps,
  rawPayload: unknown,
): Promise<SlotOutcome> {
  const payload = slotPayload.parse(rawPayload)
  const found = scheduleOf(deps.registry, payload.agentId, payload.index)
  if (!found) return "unknown"
  // The executor refuses the run, and no retry of the job can pass: the env
  // changes only with a restart.
  if (deps.registry.missingEnv?.(payload.agentId).length) return "broken"
  const at = new Date(payload._cron.ts)
  const match = matchSlot(found.trigger.cron, found.trigger.timeZone, at)
  if (!match) return "no-match"
  const now = (deps.now ?? (() => new Date()))()
  const age = now.getTime() - at.getTime()
  const token = await claimSlot(deps.db, payload.agentId, match.key)
  if (token === null) return "duplicate"
  // A paused schedule and a skipped slot make no run. The slot stays
  // claimed, so a backfill or a retry cannot start it later. A skipped slot
  // stores an entry with the cause "skipped", so the feed shows where the run
  // went. A paused schedule stores none: the screen shows the pause.
  const key = { agentId: payload.agentId, index: payload.index }
  let held: "paused" | "skipped" | null = null
  try {
    if (await takeScheduleSkip(deps.db, key, { key: match.key, at })) {
      held = "skipped"
    } else if (await isSchedulePaused(deps.db, key)) held = "paused"
  } catch (error) {
    await releaseSlot(deps.db, payload.agentId, match.key, token)
    throw error
  }
  if (held !== null) {
    await markSlotMissed(deps.db, payload.agentId, match.key, token)
    return held
  }
  if (age > found.trigger.catchUpMs) {
    try {
      await insertMissedSlots(deps.db, {
        agentId: payload.agentId,
        from: at,
        to: now,
        slotCount: 1,
        firstSlot: match.key,
        lastSlot: match.key,
      })
    } catch (error) {
      await releaseSlot(deps.db, payload.agentId, match.key, token)
      throw error
    }
    await markSlotMissed(deps.db, payload.agentId, match.key, token)
    return "missed"
  }
  let run
  try {
    run = await deps.submit({
      agentId: payload.agentId,
      trigger: {
        kind: "schedule",
        detail: {
          slot: match.key,
          slotAt: at.toISOString(),
          late: payload._cron.backfilled || match.late || age > LATE_AFTER_MS,
        },
      },
    })
  } catch (error) {
    // The queue retries the job, and the retry needs the slot.
    await releaseSlot(deps.db, payload.agentId, match.key, token)
    throw error
  }
  // The run exists from here on. A failed write of its id keeps the claim,
  // and the claim is not taken over while a run of the slot exists.
  await setSlotRun(deps.db, payload.agentId, match.key, run.id)
  return "started"
}

type SlotAt = LocalSlot

// The slots of a schedule with `from < slot < before`, as UTC minutes. A
// stop longer than a year is not scanned beyond its last year.
export function slotsBetween(
  trigger: ScheduleTrigger,
  from: number,
  before: number,
): SlotAt[] {
  const first = Math.floor(from / MINUTE) * MINUTE + MINUTE
  const start = Math.max(
    first,
    Math.ceil((before - MAX_SCAN_MS) / MINUTE) * MINUTE,
  )
  return slotsInRange(trigger.cron, trigger.timeZone, start, before)
}

// The local slot keys of the jobs that wait in the queue, for each agent.
async function pendingSlotKeys(deps: {
  db: Db
  registry: Registry
}): Promise<Map<string, Set<string>>> {
  const keys = new Map<string, Set<string>>()
  for (const raw of await pendingJobPayloads(deps.db, SCHEDULE_TASK)) {
    const parsed = slotPayload.safeParse(raw)
    if (!parsed.success) continue
    const found = scheduleOf(
      deps.registry,
      parsed.data.agentId,
      parsed.data.index,
    )
    if (!found) continue
    const match = matchSlot(
      found.trigger.cron,
      found.trigger.timeZone,
      new Date(parsed.data._cron.ts),
    )
    if (!match) continue
    const forAgent = keys.get(parsed.data.agentId) ?? new Set<string>()
    forAgent.add(match.key)
    keys.set(parsed.data.agentId, forAgent)
  }
  return keys
}

/**
 * Stores one missed entry for each agent that has slots which the service
 * did not run: the slots after the last heartbeat and before the catch-up
 * window (`now` minus `catchUp`). The queue runs the slots inside the window,
 * and a slot that has a run or a claim is not missed. The range of the entry
 * is the stop, from the last heartbeat to `now`.
 *
 * A slot that still has a live job in the queue is not counted. At the start
 * the queue has not run the jobs of the dead worker yet. Such a job decides
 * for itself when it runs: it starts the run inside the window and stores a
 * missed entry outside it.
 */
export async function recordMissedSlots(
  deps: { db: Db; registry: Registry },
  range: { lastBeat: Date; now: Date },
): Promise<MissedSlots[]> {
  const waiting = await pendingSlotKeys(deps)
  // A paused schedule misses nothing: the owner stopped it.
  const paused = new Set(
    (await listPausedSchedules(deps.db)).map((key) => scheduleId(key)),
  )
  const byAgent = new Map<string, SlotAt[]>()
  for (const item of scheduleItems(deps.registry)) {
    if (paused.has(scheduleId(item))) continue
    const cutoff = range.now.getTime() - item.trigger.catchUpMs
    const slots = slotsBetween(item.trigger, range.lastBeat.getTime(), cutoff)
    byAgent.set(item.agentId, [...(byAgent.get(item.agentId) ?? []), ...slots])
  }
  const entries: MissedSlots[] = []
  for (const [agentId, slots] of byAgent) {
    const taken = await claimedSlotKeys(
      deps.db,
      agentId,
      slots.map((slot) => slot.key),
    )
    // The repeated hour of an autumn change gives one key twice.
    const missed = new Map<string, SlotAt>()
    for (const slot of slots.toSorted((a, b) => a.at - b.at)) {
      if (
        !taken.has(slot.key) &&
        !waiting.get(agentId)?.has(slot.key) &&
        !missed.has(slot.key)
      ) {
        missed.set(slot.key, slot)
      }
    }
    const keys = [...missed.keys()]
    const firstSlot = keys[0]
    const lastSlot = keys[keys.length - 1]
    if (firstSlot === undefined || lastSlot === undefined) continue
    entries.push(
      await insertMissedSlots(deps.db, {
        agentId,
        from: range.lastBeat,
        to: range.now,
        slotCount: keys.length,
        firstSlot,
        lastSlot,
      }),
    )
  }
  return entries
}
