import { formatDuration } from "@jrnxf/agents/chat/client"

import {
  addDays,
  averageCost,
  dayMonth,
  localDay,
  localTime,
  startedLabel,
  stripOf,
  toViewRun,
  weekday,
  type TriggerKind,
  type Run,
  type StripState,
} from "./view"

// What the Home screen shows, from GET /api/agents, GET /api/schedule, the
// newest runs of each agent and the live runs of GET /api/events.
import type {
  ApiAgent,
  ApiAgentEntry,
  ApiLiveRun,
  ApiRun,
  ApiRunState,
  ApiSchedule,
} from "@platform/http/api-types"

const FINISHED: ApiRunState[] = ["succeeded", "failed", "cancelled"]

// The start of a run. A queued run has no start, so its createdAt stands in.
function startStamp(run: ApiLiveRun): number {
  return Date.parse(run.startedAt ?? run.createdAt)
}

/**
 * The order of the Now list: a run that waits for the owner first, then the
 * newest start. A queued run has no start, so its createdAt stands in.
 */
export function nowListOrder(a: ApiLiveRun, b: ApiLiveRun): number {
  return (
    Number(b.state === "waiting") - Number(a.state === "waiting") ||
    startStamp(b) - startStamp(a)
  )
}

/** The clock line of the Home header, in the zone of the browser. */
export function nowLabel(d: Date): string {
  const day = localDay(d)
  return `${weekday(day)} ${dayMonth(day)}, ${localTime(d)}`
}

/** The day and the time of a coming slot: "Today 07:00", "Sat 07:00". */
export function slotLabel(atMs: number, nowMs: number): string {
  const day = localDay(new Date(atMs))
  const today = localDay(new Date(nowMs))
  const time = localTime(new Date(atMs))
  if (day === today) return `Today ${time}`
  if (day === addDays(today, 1)) return `Tomorrow ${time}`
  return startedLabel(day, time, today)
}

/** The wait for a slot: "in 16h 38m", "in 2d 3h", "in 38m". */
export function inWords(atMs: number, nowMs: number): string {
  const minutes = Math.floor((atMs - nowMs) / 60_000)
  if (minutes < 1) return "in under 1m"
  return `in ${formatDuration(minutes * 60)}`
}

/** A typical length in round words: "about 4m", "about 40s". */
export function aboutDuration(secs: number): string {
  return secs < 90
    ? `about ${Math.max(1, Math.round(secs))}s`
    : `about ${Math.round(secs / 60)}m`
}

/** The mean length of the finished runs in seconds, or null with none. */
export function averageSeconds(runs: ApiRun[]): number | null {
  const lengths = runs
    .filter(
      (r) => FINISHED.includes(r.state) && r.startedAt !== null && r.endedAt,
    )
    .map(
      (r) =>
        (Date.parse(r.endedAt ?? "") - Date.parse(r.startedAt ?? "")) / 1000,
    )
  if (lengths.length === 0) return null
  return lengths.reduce((sum, s) => sum + s, 0) / lengths.length
}

const STRIP_WORDS: [StripState, string][] = [
  ["ok", "success"],
  ["fail", "fail"],
  ["cancel", "cancelled"],
  ["run", "running"],
  ["wait", "waiting"],
]

/** The strip in words: "9 success, 1 fail". */
export function stripNote(strip: StripState[]): string {
  return STRIP_WORDS.map(([state, word]) => {
    const count = strip.filter((s) => s === state).length
    return count > 0 ? `${count} ${word}` : ""
  })
    .filter(Boolean)
    .join(", ")
}

/** The live run that an agent row shows: a running run before a waiting one. */
function liveOf(live: ApiLiveRun[], agentId: string): ApiLiveRun | undefined {
  const own = live.filter((r) => r.agentId === agentId)
  return (
    own.find((r) => r.state === "running") ??
    own.find((r) => r.state === "waiting") ??
    own.find((r) => r.state === "queued")
  )
}

export type HomeAgentRow = {
  id: string
  setup: boolean
  /** A tool of the agent has an env variable that is not set. */
  broken: boolean
  /** The line under the id. */
  sub: string
  trigger: { kind: TriggerKind; label: string }
  /** The live run, when the "Next run" cell shows it and not a slot. */
  live: ApiLiveRun | undefined
  next: string
  nextSub: string
  strip: StripState[]
  stripNote: string
  avgCost: string
}

/** The next slot that makes a run, over all schedules of one agent. */
function nextSlot(schedules: ApiSchedule[]): number | null {
  const times = schedules
    .map((s) => (s.nextRun ? Date.parse(s.nextRun.at) : null))
    .filter((at): at is number => at !== null)
  return times.length > 0 ? Math.min(...times) : null
}

/** A trigger that an event starts: a webhook, an issue label or tickets. */
export type EventTrigger = Exclude<
  ApiAgent["triggers"][number],
  { kind: "schedule" | "manual" }
>

export function isEventTrigger(
  trigger: ApiAgent["triggers"][number],
): trigger is EventTrigger {
  return trigger.kind !== "schedule" && trigger.kind !== "manual"
}

/**
 * The label and the "Next run" words of an event trigger. Home and the
 * trigger card of the agent page both read it.
 */
export function eventTrigger(trigger: EventTrigger): {
  label: string
  next: string
} {
  if (trigger.kind === "tickets") {
    return { label: "Tickets", next: "When an approved ticket is ready" }
  }
  return trigger.issueLabel === null
    ? { label: "Webhook", next: "On the next delivery" }
    : { label: "Issue label", next: "When you label an issue" }
}

/** The event triggers of an agent, one for each kind, in the order of its file. */
function eventKinds(
  triggers: ApiAgent["triggers"],
): { label: string; next: string }[] {
  const kinds = new Map<string, { label: string; next: string }>()
  for (const t of triggers.filter(isEventTrigger)) {
    const words = eventTrigger(t)
    if (!kinds.has(words.label)) kinds.set(words.label, words)
  }
  return [...kinds.values()]
}

export function homeAgentRow(
  entry: ApiAgentEntry,
  input: {
    schedules: ApiSchedule[]
    runs: ApiRun[]
    live: ApiLiveRun[]
    nowMs: number
  },
): HomeAgentRow {
  if (entry.kind === "placeholder") {
    return {
      id: entry.id,
      setup: false,
      broken: false,
      sub: entry.description,
      trigger: { kind: "manual", label: "Not set up yet" },
      live: undefined,
      next: "None",
      nextSub: "",
      strip: [],
      stripNote: "",
      avgCost: "",
    }
  }
  const { nowMs } = input
  const schedules = input.schedules.filter((s) => s.agentId === entry.id)
  const events = eventKinds(entry.triggers)
  const event = events[0]
  const first = schedules[0]
  // The trigger that starts a run with no action of the owner comes first.
  const more = schedules.length + events.length - 1
  const trigger: HomeAgentRow["trigger"] = first
    ? {
        kind: "schedule",
        label: more > 0 ? `${first.words} and ${more} more` : first.words,
      }
    : event
      ? {
          kind: "event",
          label: more > 0 ? `${event.label} and ${more} more` : event.label,
        }
      : { kind: "manual", label: "Manual start" }

  const live = liveOf(input.live, entry.id)
  const newest = input.runs[0]
  const lastRun = newest
    ? `last run ${toViewRun(newest, nowMs).started}`
    : "no run yet"
  let next: string
  let nextSub: string
  const slot = nextSlot(schedules)
  const broken = entry.missingEnv !== undefined
  if (broken) {
    next = "Broken"
    nextSub = `Not set: ${entry.missingEnv?.join(", ")}`
  } else if (live) {
    next =
      live.state === "running"
        ? "Running now"
        : live.state === "waiting"
          ? "Waiting for you"
          : "Queued"
    nextSub = `run #${live.number}`
  } else if (slot !== null) {
    next = slotLabel(slot, nowMs)
    nextSub = inWords(slot, nowMs)
  } else if (event) {
    // Events of more than one kind: no one of them comes first. A paused
    // schedule does not stop an event trigger, so the event words come first.
    next = events.length > 1 ? "On the next event" : event.next
    nextSub = schedules.length > 0 ? `schedule paused, ${lastRun}` : lastRun
  } else if (schedules.length > 0) {
    next = "Paused"
    nextSub = lastRun
  } else {
    next = "When you start it"
    nextSub = lastRun
  }

  const strip = stripOf(
    entry.id,
    input.runs.map((r) => toViewRun(r, nowMs)),
  )
  const seconds = averageSeconds(input.runs)
  const pool = entry.pool === "plan" ? "plan limits" : "API credits"
  return {
    id: entry.id,
    setup: true,
    broken,
    sub:
      seconds === null
        ? `${entry.model} on ${pool}`
        : `${entry.model} on ${pool}, ${aboutDuration(seconds)}`,
    trigger,
    live: broken ? undefined : live,
    next,
    nextSub,
    strip,
    stripNote: stripNote(strip),
    avgCost: averageCost(input.runs),
  }
}

export type UpcomingRow = {
  key: string
  agentId: string
  when: string
  detail: string
  estimate: string
}

/** The coming slots of all schedules, soonest first. */
export function upcomingRows(
  schedules: ApiSchedule[],
  runsByAgent: Map<string, ApiRun[]>,
  nowMs: number,
  count = 3,
): UpcomingRow[] {
  return schedules
    .flatMap((s) => (s.nextRun ? [{ schedule: s, at: s.nextRun }] : []))
    .toSorted((a, b) => Date.parse(a.at.at) - Date.parse(b.at.at))
    .slice(0, count)
    .map(({ schedule, at }) => {
      const atMs = Date.parse(at.at)
      const day = localDay(new Date(atMs))
      const seconds = averageSeconds(runsByAgent.get(schedule.agentId) ?? [])
      return {
        key: `${schedule.id}-${at.key}`,
        agentId: schedule.agentId,
        when: startedLabel(
          day,
          localTime(new Date(atMs)),
          localDay(new Date(nowMs)),
        ),
        detail: `${schedule.words}, ${inWords(atMs, nowMs)}`,
        estimate:
          seconds === null
            ? ""
            : seconds < 60
              ? `${Math.max(1, Math.round(seconds))}s est.`
              : `${Math.round(seconds / 60)}m est.`,
      }
    })
}

/** The newest of the given runs, newest first. */
export function newestRuns(
  runs: ApiRun[],
  count: number,
  only: "finished" | "all",
  nowMs: number,
): Run[] {
  return runs
    .filter((r) => only === "all" || FINISHED.includes(r.state))
    .toSorted(
      (a, b) =>
        Date.parse(b.startedAt ?? b.createdAt) -
        Date.parse(a.startedAt ?? a.createdAt),
    )
    .slice(0, count)
    .map((r) => toViewRun(r, nowMs))
}
