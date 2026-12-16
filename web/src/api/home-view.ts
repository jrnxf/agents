import { formatDuration } from "@jrnxf/agents/chat/client"

// What the Home screen shows, from GET /api/agents, GET /api/schedule, the
// newest runs of each agent and the live runs of GET /api/events.
import { ago } from "./tickets-view"
import {
  addDays,
  averageCost,
  dayMonth,
  formatCost,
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

import type {
  ApiAgent,
  ApiAgentEntry,
  ApiLiveRun,
  ApiRun,
  ApiRunHandoff,
  ApiRunState,
  ApiSchedule,
} from "@platform/http/api-types"

const FINISHED: ApiRunState[] = ["succeeded", "failed", "cancelled"]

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
  if (trigger.kind === "reminder") {
    return { label: "Reminder", next: "When a reminder is due" }
  }
  if (trigger.kind === "finding") {
    return { label: "Finding", next: "When a finding repeats" }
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

/** A coming slot in few words, for a tile: "Today 18:00", "Fri 07:00". */
export function nextLabel(atMs: number, nowMs: number): string {
  const day = localDay(new Date(atMs))
  const today = localDay(new Date(nowMs))
  const time = localTime(new Date(atMs))
  return day === today ? `Today ${time}` : startedLabel(day, time, today)
}

/** The bars of a tile. Fewer runs leave empty bars on the left. */
export const TILE_BARS = 11

export type AgentTile = {
  id: string
  setup: boolean
  /** What a placeholder will do, shown in place of a state. */
  description: string
  avgCost: string
  /**
   * The dot of the state line: a live run, a run that waits for the owner,
   * the result of the last run, or none for an agent with no result yet.
   */
  dot: "live" | "attn" | "pass" | "fail" | "none"
  state: string
  /** More on the state, for the tooltip: the env variables that are not set. */
  stateNote: string
  /** Oldest first, `TILE_BARS` long. Empty with no run. */
  bars: (StripState | "empty")[]
  barsNote: string
}

/** One agent as a tile of the Home rail. */
export function agentTile(
  entry: ApiAgentEntry,
  input: {
    schedules: ApiSchedule[]
    runs: ApiRun[]
    live: ApiLiveRun[]
    nowMs: number
  },
): AgentTile {
  const row = homeAgentRow(entry, input)
  if (entry.kind === "placeholder") {
    return {
      id: entry.id,
      setup: false,
      description: entry.description,
      avgCost: "",
      dot: "none",
      state: "",
      stateNote: "",
      bars: [],
      barsNote: "",
    }
  }
  const schedules = input.schedules.filter((s) => s.agentId === entry.id)
  const slot = nextSlot(schedules)
  const ended = row.strip.findLast((s) => s !== "run" && s !== "wait")
  const result = ended === "ok" ? "pass" : ended === "fail" ? "fail" : "none"
  let dot: AgentTile["dot"] = result
  let state: string
  if (row.broken) {
    dot = "fail"
    state = "Broken"
  } else if (row.live) {
    dot =
      row.live.state === "running"
        ? "live"
        : row.live.state === "waiting"
          ? "attn"
          : result
    state =
      row.live.state === "running"
        ? "Busy now"
        : row.live.state === "waiting"
          ? "Waiting for you"
          : "Queued"
  } else if (slot !== null) {
    state = nextLabel(slot, input.nowMs)
  } else if (schedules.length > 0) {
    state = "Paused"
  } else if (entry.triggers.some((t) => t.kind === "webhook")) {
    state = "Next delivery"
  } else {
    state = "Manual start"
  }
  return {
    id: entry.id,
    setup: true,
    description: entry.description,
    avgCost: row.avgCost === "-" ? "" : row.avgCost,
    dot,
    state,
    stateNote: row.broken ? row.nextSub : "",
    bars:
      row.strip.length === 0
        ? []
        : [
            ...Array.from<"empty">({
              length: TILE_BARS - row.strip.length,
            }).fill("empty"),
            ...row.strip,
          ],
    barsNote: row.stripNote,
  }
}

export type ActivityRow = {
  id: string
  /** The thread of a run that has not ended. Null for an ended run. */
  thread: string | null
  time: string
  /**
   * The dot: the result of an ended run (a pass with a warn or an alert
   * level shows that level), or the state of a run that has not ended.
   */
  mark: "pass" | "warn" | "fail" | "cancel" | "live" | "attn" | "queued"
  /** A state that needs a word. A pass has none. */
  word: string | null
  agent: string
  n: number
  summary: string
  dur: string
  /** The start of a run that works now, so its duration counts up. */
  since: number | null
  cost: string
}

const activityMark = (run: Run): ActivityRow["mark"] => {
  if (run.status === "succeeded") {
    return run.level === "alert"
      ? "fail"
      : run.level === "warn"
        ? "warn"
        : "pass"
  }
  const marks = {
    failed: "fail",
    cancelled: "cancel",
    running: "live",
    waiting: "attn",
    scheduled: "queued",
  } as const
  return marks[run.status]
}

const activityWord: Partial<Record<Run["status"], string>> = {
  failed: "Failed",
  cancelled: "Cancelled",
  waiting: "Needs you",
  scheduled: "Queued",
}

/**
 * The newest runs of all agents, newest first. `skip` holds the runs that
 * show elsewhere on the screen: the run of a ticket shows as its node.
 */
export function activityRows(
  runs: ApiRun[],
  skip: ReadonlySet<string>,
  count: number,
  nowMs: number,
): ActivityRow[] {
  const chains = new Map(runs.map((r) => [r.id, r.chain]))
  return newestRuns(
    runs.filter((r) => !skip.has(r.id)),
    count,
    "all",
    nowMs,
  ).map((run) => {
    const ended = FINISHED.some((state) => state === run.status)
    return {
      id: run.id,
      thread: ended ? null : (chains.get(run.id) ?? null),
      time: run.started,
      mark: activityMark(run),
      word: activityWord[run.status] ?? null,
      agent: run.agent,
      n: run.n,
      summary: run.summary,
      dur: run.dur,
      since: run.status === "running" ? run.liveSince : null,
      cost: run.cost,
    }
  })
}

export type TodayStats = {
  /** "31", or "40+" when the loaded runs may not hold the whole day. */
  runs: string
  cost: string
  failed: number
  /** The next slot of any schedule, or "None". */
  next: string
}

/**
 * The runs of this calendar day, from the newest runs of each agent. Each
 * list holds at most `limit` runs. When all runs of a full list are of this
 * day, the day may hold more, so the count gets a plus.
 */
export function todayStats(
  runsByAgent: ReadonlyMap<string, ApiRun[]>,
  schedules: ApiSchedule[],
  limit: number,
  nowMs: number,
): TodayStats {
  const today = localDay(new Date(nowMs))
  const ofToday = (r: ApiRun) =>
    localDay(new Date(r.startedAt ?? r.createdAt)) === today
  const lists = [...runsByAgent.values()]
  const runs = lists.flat().filter(ofToday)
  const more = lists.some((list) => list.length >= limit && list.every(ofToday))
  const slot = nextSlot(schedules)
  return {
    runs: `${runs.length}${more ? "+" : ""}`,
    cost: formatCost(runs.reduce((sum, r) => sum + r.costUsd, 0)),
    failed: runs.filter((r) => r.state === "failed").length,
    next: slot === null ? "None" : nextLabel(slot, nowMs),
  }
}

/** How many rows "Waiting for you" shows. The rest are in the run feed. */
export const WAITING_ROWS = 5

/** An offer older than this leaves Home (findings spec 5.10). */
const OFFER_MS = 7 * 24 * 60 * 60 * 1000

/** One row of "Waiting for you" on Home (findings spec 5.9). */
export type WaitingRow =
  | {
      kind: "question"
      id: string
      /** The thread of the run, where the owner answers. */
      thread: string
      agent: string
      n: number
      text: string
      time: string
    }
  | {
      kind: "offer"
      id: string
      /** The thread of the run that offers the handoff. */
      thread: string
      agent: string
      n: number
      /** The result sentence of the run. */
      text: string
      time: string
      /** What the handoff button opens. */
      offer: {
        from: { runId: string; agentId: string; number: number }
        handoff: ApiRunHandoff
      }
    }

/**
 * The rows of "Waiting for you": each live run that waits for the owner,
 * oldest first, then each open handoff offer of the last 7d, newest first.
 * A waiting run blocks work, so it comes before an offer. An offer that a
 * run took, or that the owner dismissed, does not show, and an offer that
 * passes 7d while the page is open leaves. `more` counts the rows past
 * `count`.
 */
export function waitingRows(
  live: ApiLiveRun[],
  offers: ApiRun[],
  nowMs: number,
  count = WAITING_ROWS,
): { rows: WaitingRow[]; more: number } {
  const questions: WaitingRow[] = live
    .filter((run) => run.state === "waiting")
    .toSorted(
      (a, b) =>
        Date.parse(a.startedAt ?? a.createdAt) -
        Date.parse(b.startedAt ?? b.createdAt),
    )
    .map((run) => ({
      kind: "question",
      id: run.id,
      thread: run.chain,
      agent: run.agentId,
      n: run.number,
      text: run.title,
      time: ago(run.startedAt ?? run.createdAt, nowMs),
    }))
  const offered: WaitingRow[] = offers
    .flatMap((run) => {
      const endedAt = run.endedAt ?? run.createdAt
      if (run.handoff?.state !== "open") return []
      if (nowMs - Date.parse(endedAt) > OFFER_MS) return []
      return [{ run, handoff: run.handoff, endedAt }]
    })
    .toSorted((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt))
    .map(({ run, handoff, endedAt }) => ({
      kind: "offer",
      id: run.id,
      thread: run.chain,
      agent: run.agentId,
      n: run.number,
      text: run.resultSentence ?? run.title,
      time: ago(endedAt, nowMs),
      offer: {
        from: { runId: run.id, agentId: run.agentId, number: run.number },
        handoff,
      },
    }))
  const all = [...questions, ...offered]
  return { rows: all.slice(0, count), more: Math.max(0, all.length - count) }
}
