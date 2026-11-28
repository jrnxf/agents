// Schedule triggers on top of the queue (spec 5.9). The crontab has one UTC
// line for each schedule of each agent, with `fill` equal to the catch-up
// window. The task of a line asks `matchSlot` if the minute is a slot in the
// time zone of the agent, and starts one run for each local slot. The unique
// key (agent, local slot key) holds this across a backfill, a live fire and
// the repeated hour of an autumn change.
import { z } from "zod"

import type { Agent, ScheduleTrigger } from "../define"
import {
  claimSlot,
  claimedSlotKeys,
  insertMissedSlots,
  releaseSlot,
  setSlotRun,
  type MissedSlots,
} from "../db/triggers"
import type { Db } from "../db/pool"
import type { Registry } from "../registry"
import type { Executor } from "../runs/executor"
import { matchSlot, utcCandidateLine } from "./slots"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

// A stop longer than this is not scanned for missed slots beyond it.
const MAX_SCAN_MS = 366 * DAY

export const SCHEDULE_TASK = "schedule"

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

function itemIdentifier(item: ScheduleItem): string {
  return `${item.agentId}-s${item.index}`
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
      return `${line} ${SCHEDULE_TASK} ?id=${itemIdentifier(item)}&fill=${fill} ${payload}`
    })
    .join("\n")
}

const slotPayload = z.object({
  agentId: z.string(),
  index: z.number().int().nonnegative(),
  _cron: z.object({ ts: z.string(), backfilled: z.boolean() }),
})

export type SlotOutcome = "started" | "duplicate" | "no-match" | "unknown"

export type SlotDeps = {
  db: Db
  registry: Registry
  submit: SubmitSlot
}

function scheduleOf(
  registry: Registry,
  agentId: string,
  index: number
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
 * A run that starts from a backfill, or at the first minute after a spring
 * change for a time that did not exist, gets `late: true` in its trigger
 * detail. The run view shows "Started late: slot <key>, started <time>" from
 * the detail and the start time of the run.
 */
export async function handleSlot(
  deps: SlotDeps,
  rawPayload: unknown
): Promise<SlotOutcome> {
  const payload = slotPayload.parse(rawPayload)
  const found = scheduleOf(deps.registry, payload.agentId, payload.index)
  if (!found) return "unknown"
  const at = new Date(payload._cron.ts)
  const match = matchSlot(found.trigger.cron, found.trigger.timeZone, at)
  if (!match) return "no-match"
  if (!(await claimSlot(deps.db, payload.agentId, match.key))) {
    return "duplicate"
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
          late: payload._cron.backfilled || match.late,
        },
      },
    })
  } catch (error) {
    // The queue retries the job, and the retry needs the slot.
    await releaseSlot(deps.db, payload.agentId, match.key)
    throw error
  }
  await setSlotRun(deps.db, payload.agentId, match.key, run.id)
  return "started"
}

type SlotAt = { at: number; key: string }

// The slots of a schedule with `from < slot < before`, as UTC minutes. The
// candidate minutes of the UTC line cut the scan to a part of each hour.
function slotsBetween(
  trigger: ScheduleTrigger,
  from: number,
  before: number
): SlotAt[] {
  const [minuteField = "*"] = utcCandidateLine(
    trigger.cron,
    trigger.timeZone
  ).split(" ")
  const candidates =
    minuteField === "*" ? null : new Set(minuteField.split(",").map(Number))
  const slots: SlotAt[] = []
  const first = Math.floor(from / MINUTE) * MINUTE + MINUTE
  const start = Math.max(
    first,
    Math.ceil((before - MAX_SCAN_MS) / MINUTE) * MINUTE
  )
  for (let at = start; at < before; at += MINUTE) {
    if (candidates && !candidates.has(new Date(at).getUTCMinutes())) continue
    const match = matchSlot(trigger.cron, trigger.timeZone, new Date(at))
    if (match) slots.push({ at, key: match.key })
  }
  return slots
}

/**
 * Stores one missed entry for each agent that has slots which the service
 * did not run: the slots after the last heartbeat and before the catch-up
 * window (`now` minus `catchUp`). The queue runs the slots inside the window,
 * and a slot that has a run or a claim is not missed. The range of the entry
 * is the stop, from the last heartbeat to `now`.
 */
export async function recordMissedSlots(
  deps: { db: Db; registry: Registry },
  range: { lastBeat: Date; now: Date }
): Promise<MissedSlots[]> {
  const byAgent = new Map<string, SlotAt[]>()
  for (const item of scheduleItems(deps.registry)) {
    const cutoff = range.now.getTime() - item.trigger.catchUpMs
    const slots = slotsBetween(item.trigger, range.lastBeat.getTime(), cutoff)
    byAgent.set(item.agentId, [...(byAgent.get(item.agentId) ?? []), ...slots])
  }
  const entries: MissedSlots[] = []
  for (const [agentId, slots] of byAgent) {
    const taken = await claimedSlotKeys(
      deps.db,
      agentId,
      slots.map((slot) => slot.key)
    )
    // The repeated hour of an autumn change gives one key twice.
    const missed = new Map<string, SlotAt>()
    for (const slot of slots.toSorted((a, b) => a.at - b.at)) {
      if (!taken.has(slot.key) && !missed.has(slot.key)) {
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
      })
    )
  }
  return entries
}
