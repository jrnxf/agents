// The data of the Schedule and Machine screens for the browser tests and
// the screenshots. The fake service has no schedule and a quiet host, so the
// answers of GET /api/schedule and GET /api/machine are built here. Each
// answer agrees with itself: the cron of a schedule gives its next slot, a
// missed slot is a slot of its schedule, and the samples of the host have a
// hole where the service was down.
import type { Page } from "@playwright/test"

import type {
  AgentListResponse,
  ApiMachineSample,
  ApiRelay,
  ApiMissedSlot,
  ApiSchedule,
  ApiTrigger,
  ApiUnscheduled,
  MachineResponse,
} from "../../platform/http/api-types"
import { cronInWords } from "../../platform/triggers/controls"

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR
export const GIB = 1024 ** 3
export const MIB = 1024 ** 2

/** The zone of every schedule here. The tests run the browser in it too. */
export const timeZone = "Etc/UTC"

const iso = (ms: number) => new Date(ms).toISOString()
const minuteOf = (ms: number) => Math.floor(ms / MINUTE) * MINUTE
const slotKey = (ms: number) => `${iso(ms).slice(0, 16)}[${timeZone}]`

/**
 * A schedule that runs once a day, at the minute that comes `waitMs` after
 * now. The slot stands 30 s after that wait, so the words of the wait
 * ("in 2h 33m") hold for the length of a test. `also` adds hours to the
 * cron, for a schedule with more than one run in a day.
 */
export function scheduleOf(
  id: string,
  agentId: string,
  waitMs: number,
  over: Partial<ApiSchedule> & { also?: number[] } = {}
): ApiSchedule {
  const { also = [], ...rest } = over
  const at = Date.now() + waitMs + 30_000
  const slot = new Date(at)
  const hours = [...new Set([slot.getUTCHours(), ...also])].sort(
    (a, b) => a - b
  )
  const cron = `${slot.getUTCMinutes()} ${hours.join(",")} * * *`
  const next = { at: iso(at), key: slotKey(at) }
  return {
    id,
    agentId,
    cron,
    timeZone,
    words: cronInWords({ cron, timeZone }),
    catchUp: "1h",
    catchUpMs: HOUR,
    paused: false,
    next: { ...next, skipped: false },
    nextRun: next,
    ...rest,
  }
}

/**
 * Gives the agents of the service the triggers of `schedules`, as a service
 * with these schedules lists them. The fixture agents have no schedule of
 * their own. It returns the agents that still have none, in the order of the
 * service, for `unscheduled` of GET /api/schedule.
 */
export async function serveScheduledAgents(
  page: Page,
  baseURL: string | undefined,
  schedules: ApiSchedule[]
): Promise<ApiUnscheduled[]> {
  const answer = await page.request.get(`${baseURL}/api/agents`)
  const list = (await answer.json()) as AgentListResponse
  const agents = list.agents.map((agent) => {
    if (agent.kind !== "agent") return agent
    const triggers: ApiTrigger[] = [
      ...schedules
        .filter((schedule) => schedule.agentId === agent.id)
        .map((schedule) => ({
          kind: "schedule" as const,
          cron: schedule.cron,
          timeZone: schedule.timeZone,
          catchUp: schedule.catchUp,
          catchUpMs: schedule.catchUpMs,
        })),
      ...agent.triggers.filter((trigger) => trigger.kind !== "schedule"),
    ]
    return { ...agent, triggers }
  })
  await page.route(/\/api\/agents$/, (route) =>
    route.fulfill({ json: { agents } satisfies AgentListResponse })
  )
  return agents
    .flatMap((agent) =>
      agent.kind === "agent" &&
      !agent.triggers.some((trigger) => trigger.kind === "schedule")
        ? [agent]
        : []
    )
    .map((agent) => ({
      agentId: agent.id,
      triggers: agent.triggers.flatMap((trigger) =>
        trigger.kind === "schedule" ? [] : [trigger.kind]
      ),
    }))
}

/** The slot of a schedule `days` before its next one. */
const earlierSlot = (schedule: ApiSchedule, days: number) =>
  minuteOf(Date.parse(schedule.next?.at ?? iso(Date.now()))) - days * DAY

/**
 * A slot of the schedule that the queue ran after a restart: the service
 * was down at the slot, and the run started 26 minutes late.
 */
export function ranLate(schedule: ApiSchedule, days = 1): ApiMissedSlot {
  const slot = earlierSlot(schedule, days)
  return {
    kind: "ran_late",
    agentId: schedule.agentId,
    slot: slotKey(slot),
    slotAt: iso(slot),
    runId: "00000000-0000-4000-8000-000000000027",
    runNumber: 27,
    startedAt: iso(slot + 26 * MINUTE),
  }
}

/**
 * A slot of the schedule that did not run: the service came back after the
 * catch-up time of the slot.
 */
export function notRun(schedule: ApiSchedule, days = 2): ApiMissedSlot {
  const slot = earlierSlot(schedule, days)
  return {
    kind: "not_run",
    agentId: schedule.agentId,
    slotCount: 1,
    firstSlot: slotKey(slot),
    lastSlot: slotKey(slot),
    downFrom: iso(slot - 20 * MINUTE),
    downTo: iso(slot + 110 * MINUTE),
  }
}

// The uptime of the host of the tests: the service started 4 h 17 min ago,
// after a stop of 80 minutes.
const UP_MS = 4 * HOUR + 17 * MINUTE
const STOP_MS = 80 * MINUTE

/** The live runs of sample `i` of 288: a few busy hours in a quiet day. */
function liveAt(i: number): number {
  const busy: [number, number, number][] = [
    [18, 24, 1],
    [66, 80, 1],
    [70, 74, 2],
    [128, 152, 2],
    [134, 146, 3],
    [138, 143, 4],
    [196, 204, 1],
    [238, 262, 1],
    [244, 252, 2],
    [280, 287, 2],
  ]
  return Math.max(
    0,
    ...busy.map(([from, to, runs]) => (i >= from && i <= to ? runs : 0))
  )
}

/** The queue of sample `i`: jobs wait while four runs are live, and now. */
function queuedAt(i: number): number {
  const waits: Record<number, number> = {
    138: 1,
    139: 3,
    140: 6,
    141: 4,
    142: 2,
    143: 1,
    246: 1,
    285: 1,
    286: 2,
    287: 3,
  }
  return waits[i] ?? 0
}

/**
 * 24 hours of samples, one in 5 minutes, ending now. The values follow the
 * live runs, and no sample stands in the stop of the service.
 */
export function machineSamples(endMs: number = Date.now()): ApiMachineSample[] {
  // A fixed sequence in place of random noise, so each run draws the same.
  let seed = 7
  const noise = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    return seed / 2_147_483_648
  }
  const stopTo = endMs - UP_MS
  const stopFrom = stopTo - STOP_MS
  return Array.from({ length: 288 }, (_, i) => {
    const at = endMs - (287 - i) * 5 * MINUTE
    const live = liveAt(i)
    const sample: ApiMachineSample = {
      at: iso(at),
      load1: 0.3 + 0.5 * live + 0.25 * noise(),
      freeMemoryBytes: (6.3 - 0.6 * live + 0.1 * noise()) * GIB,
      diskFreeBytes: (58 - (12 * i) / 287) * GIB,
      dbBytes: (178 + Math.floor(i / 48)) * MIB,
      liveRuns: live,
      queuedRuns: queuedAt(i),
    }
    return at > stopFrom && at < stopTo ? [] : [sample]
  }).flat()
}

/**
 * The puller of the relay, with a good pull 12 s ago. With no counts it had
 * a quiet hour with no problem and no error.
 */
export function relayOn(
  over: {
    lastHour?: Partial<Extract<ApiRelay, { status: "on" }>["lastHour"]>
    lastError?: { text: string; agoMs: number }
    refusedMs?: number
  } = {},
  now: number = Date.now()
): ApiRelay {
  return {
    status: "on",
    lastGoodPullAt: iso(now - 12_000 - (over.refusedMs ?? 0)),
    lastHour: {
      started: 3,
      repeat: 1,
      ignored: 14,
      rejected: 0,
      busy: 0,
      error: 0,
      ...over.lastHour,
    },
    lastError: over.lastError
      ? { at: iso(now - over.lastError.agoMs), text: over.lastError.text }
      : null,
    refusedSince: over.refusedMs ? iso(now - over.refusedMs) : null,
  }
}

/**
 * The answer of GET /api/machine: a low disk, a restart 4 h 17 min ago, and
 * a relay with two problems in the last hour.
 */
export function machineBody(
  over: Partial<MachineResponse> = {}
): MachineResponse {
  const now = Date.now()
  return {
    at: iso(now),
    cpu: { cpus: 12, load1: 1.42, load5: 1.3, load15: 1.1 },
    memory: {
      totalBytes: 16 * GIB,
      freeBytes: 5.1 * GIB,
      serviceBytes: 410 * MIB,
    },
    disk: { totalBytes: 512 * GIB, freeBytes: 46 * GIB },
    postgres: {
      up: true,
      version: "17.2",
      sizeBytes: 184 * MIB,
      connections: 6,
      maxConnections: 100,
    },
    runs: { live: 2, limit: 4 },
    queue: { queued: 3, oldestWaitSeconds: 12 },
    uptime: { startedAt: iso(now - UP_MS), seconds: UP_MS / 1000 },
    version: "0.9.3",
    relay: relayOn(
      {
        lastHour: { started: 2, ignored: 11, rejected: 1, error: 1 },
        lastError: {
          text: "The message 7c1d could not be handled: the connection was refused.",
          agoMs: 3 * MINUTE,
        },
      },
      now
    ),
    samples: machineSamples(now),
    ...over,
  }
}
