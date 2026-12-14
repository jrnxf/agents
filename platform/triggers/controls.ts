// The schedule screen (spec 7): the next slot of each schedule, the missed
// slots, and the controls: pause, resume, skip the next slot and run now.
// The scheduler reads the same state (`handleSlot`), so a control here is a
// control there.

import cronstrue from "cronstrue"

import {
  addScheduleSkip,
  listLateScheduleRuns,
  listPausedSchedules,
  listScheduleSkips,
  removeScheduleSkip,
  setSchedulePaused,
} from "../db/schedule"
import { listMissedSlots } from "../db/triggers"
import {
  parseScheduleId,
  scheduleId,
  scheduleItems,
  slotsBetween,
  type ScheduleItem,
} from "./schedule"

import type { Db } from "../db/pool"
import type { RunRecord } from "../db/runs"
import type { ScheduleTrigger } from "../define"
import type { Registry } from "../registry"
import type { Executor } from "../runs/executor"
import type { LocalSlot } from "./slots"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** The missed slots of the last 7 days show on the screen. */
export const MISSED_WINDOW_MS = 7 * DAY

export type ScheduleView = {
  id: string
  agentId: string
  index: number
  cron: string
  timeZone: string
  /** The cron in words, with the time zone. */
  words: string
  catchUp: string
  catchUpMs: number
  paused: boolean
  /** A tool of the agent has an env variable that is not set. */
  broken?: true
  /** The next slot after now, also when the owner skipped it. */
  next: (LocalSlot & { skipped: boolean }) | null
  /** The next slot that makes a run. Null while paused or broken. */
  nextRun: LocalSlot | null
}

export type MissedView =
  | {
      kind: "not_run"
      agentId: string
      from: Date
      to: Date
      slotCount: number
      firstSlot: string
      lastSlot: string
    }
  | {
      kind: "ran_late"
      agentId: string
      slot: string
      slotAt: Date
      runId: string
      runNumber: number
      startedAt: Date
    }
  | {
      /** A slot that the owner skipped. It made no run. */
      kind: "skipped"
      agentId: string
      slot: string
      slotAt: Date
      /** The time the owner set the skip. */
      skippedAt: Date
    }

export type UnscheduledView = {
  agentId: string
  triggers: Array<"manual" | "webhook" | "tickets" | "reminder" | "finding">
}

export type ScheduleOverview = {
  now: Date
  schedules: ScheduleView[]
  /** Agents with no schedule, each with the other ways it can start. */
  unscheduled: UnscheduledView[]
  /** Newest first. */
  missed: MissedView[]
}

export type ScheduleControlErrorReason = "not_found" | "no_slot" | "no_skip"

export class ScheduleControlError extends Error {
  readonly reason: ScheduleControlErrorReason
  constructor(reason: ScheduleControlErrorReason, message: string) {
    super(message)
    this.name = "ScheduleControlError"
    this.reason = reason
  }
}

/** The cron in words, with the time zone: "At 07:00 (Etc/UTC)". */
export function cronInWords(trigger: {
  cron: string
  timeZone: string
}): string {
  const words = cronstrue.toString(trigger.cron, {
    use24HourTimeFormat: true,
    throwExceptionOnParseError: false,
  })
  return `${words} (${trigger.timeZone})`
}

/**
 * The next `count` slots after `from`, in order, one for each local key.
 * It looks 2 days ahead, then 30 days, then 366 days, so a daily schedule
 * costs one short scan and a yearly one still has an answer.
 */
export function upcomingSlots(
  trigger: ScheduleTrigger,
  from: number,
  count: number,
): LocalSlot[] {
  let found: LocalSlot[] = []
  for (const days of [2, 30, 366]) {
    const seen = new Set<string>()
    found = slotsBetween(trigger, from, from + days * DAY).filter((slot) => {
      if (seen.has(slot.key)) return false
      seen.add(slot.key)
      return true
    })
    if (found.length >= count) break
  }
  return found.slice(0, count)
}

export type ScheduleControls = {
  overview(): Promise<ScheduleOverview>
  pause(id: string): Promise<ScheduleView>
  resume(id: string): Promise<ScheduleView>
  /** Skips the next slot that makes a run. */
  skip(id: string): Promise<ScheduleView>
  /** Takes back the skip of a slot that has not fired yet. */
  unskip(id: string, slotKey: string): Promise<ScheduleView>
  /** Starts a run now. A paused schedule can run now. */
  runNow(id: string): Promise<RunRecord>
}

export function createScheduleControls(deps: {
  db: Db
  registry: Registry
  executor: Pick<Executor, "submit">
  now?: () => Date
}): ScheduleControls {
  const now = deps.now ?? (() => new Date())

  function find(id: string): ScheduleItem {
    const parsed = parseScheduleId(id)
    const item =
      parsed === null
        ? undefined
        : scheduleItems(deps.registry).find(
            (candidate) =>
              candidate.agentId === parsed.agentId &&
              candidate.index === parsed.index,
          )
    if (item === undefined) {
      throw new ScheduleControlError(
        "not_found",
        `No schedule with id "${id}".`,
      )
    }
    return item
  }

  async function stateOf(): Promise<{
    paused: Set<string>
    skips: Map<string, Set<string>>
  }> {
    const [pausedKeys, skipRows] = await Promise.all([
      listPausedSchedules(deps.db),
      listScheduleSkips(deps.db),
    ])
    const skips = new Map<string, Set<string>>()
    for (const row of skipRows) {
      const id = scheduleId(row)
      skips.set(id, (skips.get(id) ?? new Set()).add(row.slotKey))
    }
    return { paused: new Set(pausedKeys.map(scheduleId)), skips }
  }

  function viewOf(
    item: ScheduleItem,
    state: { paused: Set<string>; skips: Map<string, Set<string>> },
    at: Date,
  ): ScheduleView {
    const id = scheduleId(item)
    const skipped = state.skips.get(id) ?? new Set<string>()
    const paused = state.paused.has(id)
    // One more slot than the skips, so one of them is not skipped.
    const upcoming = upcomingSlots(item.trigger, at.getTime(), skipped.size + 1)
    const first = upcoming[0]
    const nextRun = upcoming.find((slot) => !skipped.has(slot.key))
    const broken = Boolean(deps.registry.missingEnv?.(item.agentId).length)
    return {
      id,
      agentId: item.agentId,
      index: item.index,
      cron: item.trigger.cron,
      timeZone: item.trigger.timeZone,
      words: cronInWords(item.trigger),
      catchUp: item.trigger.catchUp,
      catchUpMs: item.trigger.catchUpMs,
      paused,
      next: first ? { ...first, skipped: skipped.has(first.key) } : null,
      nextRun: paused || broken ? null : (nextRun ?? null),
      ...(broken && { broken }),
    }
  }

  async function viewById(id: string): Promise<ScheduleView> {
    const item = find(id)
    return viewOf(item, await stateOf(), now())
  }

  return {
    async overview() {
      const at = now()
      const items = scheduleItems(deps.registry)
      const state = await stateOf()
      const scheduled = new Set(items.map((item) => item.agentId))
      const since = new Date(at.getTime() - MISSED_WINDOW_MS)

      const missed: MissedView[] = []
      const agentIds = [...scheduled]
      for (const agentId of agentIds) {
        for (const entry of await listMissedSlots(deps.db, agentId)) {
          if (entry.to < since) continue
          if (entry.cause === "skipped") {
            missed.push({
              kind: "skipped",
              agentId,
              slot: entry.firstSlot,
              slotAt: entry.to,
              skippedAt: entry.from,
            })
            continue
          }
          missed.push({
            kind: "not_run",
            agentId,
            from: entry.from,
            to: entry.to,
            slotCount: entry.slotCount,
            firstSlot: entry.firstSlot,
            lastSlot: entry.lastSlot,
          })
        }
      }
      for (const run of await listLateScheduleRuns(deps.db, since)) {
        if (!scheduled.has(run.agentId)) continue
        missed.push({
          kind: "ran_late",
          agentId: run.agentId,
          slot: run.slot,
          slotAt: run.slotAt,
          runId: run.runId,
          runNumber: run.number,
          startedAt: run.startedAt,
        })
      }
      const when = (entry: MissedView) => {
        switch (entry.kind) {
          case "not_run":
            return entry.to.getTime()
          case "ran_late":
            return entry.startedAt.getTime()
          case "skipped":
            return entry.slotAt.getTime()
        }
      }
      missed.sort((a, b) => when(b) - when(a))

      return {
        now: at,
        schedules: items.map((item) => viewOf(item, state, at)),
        unscheduled: deps.registry
          .agents()
          .filter((agent) => !scheduled.has(agent.id))
          .map((agent) => ({
            agentId: agent.id,
            triggers: agent.triggers.flatMap((trigger) =>
              trigger.kind === "schedule" ? [] : [trigger.kind],
            ),
          })),
        missed,
      }
    },

    async pause(id) {
      const item = find(id)
      await setSchedulePaused(deps.db, item, true)
      return viewById(id)
    },

    async resume(id) {
      const item = find(id)
      await setSchedulePaused(deps.db, item, false)
      return viewById(id)
    },

    async skip(id) {
      const item = find(id)
      const state = await stateOf()
      const skipped = state.skips.get(scheduleId(item)) ?? new Set<string>()
      const slot = upcomingSlots(
        item.trigger,
        now().getTime(),
        skipped.size + 1,
      ).find((candidate) => !skipped.has(candidate.key))
      if (slot === undefined) {
        throw new ScheduleControlError(
          "no_slot",
          "This schedule has no slot to skip.",
        )
      }
      await addScheduleSkip(deps.db, item, slot.key)
      return viewById(id)
    },

    async unskip(id, slotKey) {
      const item = find(id)
      if (!(await removeScheduleSkip(deps.db, item, slotKey))) {
        throw new ScheduleControlError(
          "no_skip",
          "This slot has no skip to take back. It may have passed.",
        )
      }
      return viewById(id)
    },

    async runNow(id) {
      const item = find(id)
      return deps.executor.submit({
        agentId: item.agentId,
        trigger: {
          kind: "schedule",
          detail: { runNow: true, schedule: scheduleId(item) },
        },
      })
    },
  }
}
