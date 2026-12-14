import { formatDuration } from "@jrnxf/agents/chat/client"

import { inWords } from "./home-view"
import { localDay, localTime, startedLabel } from "./view"

// What the Schedule screen shows, from GET /api/schedule: the coming slots
// with their wait, and the slots that the service missed in the last 7 days.
import type {
  ApiMissedSlot,
  ApiSchedule,
  ApiUnscheduled,
} from "@platform/http/api-types"

export type ScheduleRow = {
  id: string
  agentId: string
  paused: boolean
  /** "in 2h 33m", or "Paused". */
  countdown: string
  /** The time of the next run: "14:15", "Sat 07:00". Empty while paused. */
  when: string
  /** The local key of the next run, which Skip next skips. */
  nextRunKey: string | null
  /** The owner skipped the next slot, so `when` is the slot after it. */
  skipped: boolean
  /** The agent is broken, so the schedule makes no run. */
  broken: boolean
  skipNote: string | null
  /** The local key of the skipped slot, for Undo. */
  skippedSlot: string | null
  words: string
  cron: string
}

/** The label of a time on the Schedule screen: "14:15", "Sat 07:00". */
export const labelOf = (iso: string, nowMs: number) => {
  const at = new Date(iso)
  return startedLabel(localDay(at), localTime(at), localDay(new Date(nowMs)))
}

// The time of the next run, or Infinity for a paused schedule.
function nextRunAt(s: ApiSchedule): number {
  return s.nextRun === null ? Infinity : Date.parse(s.nextRun.at)
}

/** The schedules, soonest run first. A paused schedule has no run, so last. */
export function scheduleRows(
  schedules: ApiSchedule[],
  nowMs: number,
): ScheduleRow[] {
  return [...schedules]
    .toSorted((a, b) => nextRunAt(a) - nextRunAt(b) || a.id.localeCompare(b.id))
    .map((s) => {
      const skipped = s.next?.skipped === true
      return {
        id: s.id,
        agentId: s.agentId,
        paused: s.paused,
        broken: s.broken === true,
        countdown: s.nextRun
          ? inWords(Date.parse(s.nextRun.at), nowMs)
          : s.broken
            ? "Broken"
            : "Paused",
        when: s.nextRun ? labelOf(s.nextRun.at, nowMs) : "",
        nextRunKey: s.nextRun?.key ?? null,
        skipped,
        skipNote:
          skipped && s.next ? `Will skip ${labelOf(s.next.at, nowMs)}` : null,
        skippedSlot: skipped && s.next ? s.next.key : null,
        words: s.words,
        cron: s.cron,
      }
    })
}

export type MissedRow = {
  key: string
  kind: ApiMissedSlot["kind"]
  agentId: string
  /** "Missed", or "Skipped" for a slot that the owner skipped. */
  label: string
  /** The slot that did not run, in the words of its day: "07:00", "Thu 07:00". */
  slot: string
  title: string
  note: string
  runId: string | null
  runNumber: number | null
}

// A slot key reads `2026-11-26T07:00[Europe/Paris]`. The wall time of the
// schedule is in the key, so it shows as it is.
const slotWall = (key: string, nowMs: number) =>
  startedLabel(key.slice(0, 10), key.slice(11, 16), localDay(new Date(nowMs)))

/** How late a run started: "26m", "1h 5m". At least one minute. */
function lateWords(ms: number): string {
  return formatDuration(Math.max(1, Math.round(ms / 60_000)) * 60)
}

/** The missed slots of the last 7 days, newest first as the service sends. */
export function missedRows(
  missed: ApiMissedSlot[],
  nowMs: number,
): MissedRow[] {
  return missed.map((entry) => {
    if (entry.kind === "skipped") {
      return {
        key: `${entry.agentId}-${entry.slot}`,
        kind: "skipped",
        agentId: entry.agentId,
        label: "Skipped",
        slot: slotWall(entry.slot, nowMs),
        title: "Skipped by you",
        note: `Skip set ${labelOf(entry.skippedAt, nowMs)} on the Schedule screen.`,
        runId: null,
        runNumber: null,
      }
    }
    if (entry.kind === "ran_late") {
      return {
        key: `${entry.agentId}-${entry.runId}`,
        kind: "ran_late",
        agentId: entry.agentId,
        label: "Missed",
        slot: slotWall(entry.slot, nowMs),
        title: `Ran at restart, ${localTime(new Date(entry.startedAt))}`,
        note: `The run started ${lateWords(Date.parse(entry.startedAt) - Date.parse(entry.slotAt))} late.`,
        runId: entry.runId,
        runNumber: entry.runNumber,
      }
    }
    const first = slotWall(entry.firstSlot, nowMs)
    return {
      key: `${entry.agentId}-${entry.firstSlot}`,
      kind: "not_run",
      agentId: entry.agentId,
      label: "Missed",
      slot: first,
      title:
        entry.slotCount === 1
          ? "No run"
          : `No run for ${entry.slotCount} slots, until ${slotWall(entry.lastSlot, nowMs)}`,
      note: `The service was down from ${localTime(new Date(entry.downFrom))} to ${localTime(new Date(entry.downTo))}.`,
      runId: null,
      runNumber: null,
    }
  })
}

/** What an agent with no schedule says about the way it starts. */
export function unscheduledWords(triggers: ApiUnscheduled["triggers"]): string {
  const ways = [
    ...(triggers.includes("manual") ? ["by hand"] : []),
    ...(triggers.includes("webhook") ? ["by webhook"] : []),
    ...(triggers.includes("tickets") ? ["from approved tickets"] : []),
    ...(triggers.includes("reminder") ? ["from a reminder"] : []),
    ...(triggers.includes("finding") ? ["when a finding repeats"] : []),
  ]
  if (ways.length === 0) return "It has no trigger."
  return ways.length === 1
    ? `It starts ${ways[0]} only.`
    : `It starts ${ways.slice(0, -1).join(", ")} or ${ways.at(-1)}.`
}
