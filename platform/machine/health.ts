// The health of the host (spec 7): the readings behind GET /api/machine, and
// the sampler that stores one sample every 5 minutes for the 24 h sparklines.
//
// The interval is 5 minutes: it gives 288 points for 24 hours, which is more
// than the width of a sparkline in pixels, and a sample costs one small row
// and four cheap reads. A shorter interval adds rows and no detail that the
// card can show.

import { readFile, statfs } from "node:fs/promises"
import os from "node:os"
import { dirname } from "node:path"

import {
  deleteMachineSamplesBefore,
  insertMachineSample,
  listMachineSamples,
  readDatabase,
  readRunCounts,
  type MachineSampleRow,
} from "../db/machine"
import type { Db } from "../db/pool"
import type {
  ApiMachineSample,
  ApiRelay,
  MachineResponse,
} from "../http/api-types"

export const SAMPLE_INTERVAL_MS = 5 * 60_000
export const SAMPLE_WINDOW_MS = 24 * 60 * 60_000

/** What the service reads from the host. A test passes fixed values. */
export type HostReadings = {
  cpus: () => number
  /** The load average of 1, 5 and 15 minutes. */
  loadAverage: () => [number, number, number]
  totalMemoryBytes: () => number
  /** The memory that a process can still take, with the cache counted. */
  freeMemoryBytes: () => Promise<number>
  /** The resident memory of this service process. */
  serviceMemoryBytes: () => number
  /** The disk that holds `path`. Null when it cannot be read. */
  disk: (
    path: string
  ) => Promise<{ totalBytes: number; freeBytes: number } | null>
  /** Seconds that this process has run. */
  uptimeSeconds: () => number
}

// On Linux `os.freemem()` is MemFree, which leaves out the file cache, so a
// healthy host looks full. MemAvailable is the figure that the kernel gives
// for "memory a new process can use".
async function availableMemory(): Promise<number> {
  try {
    const text = await readFile("/proc/meminfo", "utf8")
    const match = /^MemAvailable:\s+(\d+)\s+kB/m.exec(text)
    if (match?.[1] !== undefined) return Number(match[1]) * 1024
  } catch {
    // No /proc (macOS, a test host): fall through.
  }
  return os.freemem()
}

// The data folder may not exist yet. The disk of the nearest folder that
// exists is the disk that the folder will use.
async function readDisk(path: string) {
  let current = path
  for (;;) {
    try {
      const stats = await statfs(current)
      return {
        totalBytes: stats.blocks * stats.bsize,
        freeBytes: stats.bavail * stats.bsize,
      }
    } catch {
      const parent = dirname(current)
      if (parent === current) return null
      current = parent
    }
  }
}

export const systemReadings: HostReadings = {
  cpus: () => os.cpus().length,
  loadAverage: () => {
    const [one = 0, five = 0, fifteen = 0] = os.loadavg()
    return [one, five, fifteen]
  },
  totalMemoryBytes: () => os.totalmem(),
  freeMemoryBytes: availableMemory,
  serviceMemoryBytes: () => process.memoryUsage().rss,
  disk: readDisk,
  uptimeSeconds: () => process.uptime(),
}

export type MachineDeps = {
  db: Db
  /** `config.dataDir`. The disk reading is the disk of this folder. */
  dataDir: string
  /** `config.liveRunLimit`. */
  liveRunLimit: number
  /** The version of the service, or null when it is not known. */
  version: string | null
  /**
   * The state of the puller of the relay (M2 spec 5.2). With none, the relay
   * is off. The puller keeps the queue token out of the state.
   */
  relay?: () => ApiRelay
  readings?: HostReadings
  now?: () => Date
}

function toApiSample(sample: MachineSampleRow): ApiMachineSample {
  return {
    at: sample.at.toISOString(),
    load1: sample.load1,
    freeMemoryBytes: sample.freeMemoryBytes,
    diskFreeBytes: sample.diskFreeBytes,
    dbBytes: sample.dbBytes,
    liveRuns: sample.liveRuns,
    queuedRuns: sample.queuedRuns,
  }
}

/**
 * The state of the host now, with the samples of the last 24 hours. A
 * database that does not answer gives `postgres.up: false` and no samples,
 * so the screen can still show the host.
 */
export async function readMachine(deps: MachineDeps): Promise<MachineResponse> {
  const readings = deps.readings ?? systemReadings
  const now = (deps.now ?? (() => new Date()))()
  const [load1, load5, load15] = readings.loadAverage()
  const [disk, freeMemory] = await Promise.all([
    readings.disk(deps.dataDir),
    readings.freeMemoryBytes(),
  ])

  let postgres: MachineResponse["postgres"]
  let runs = { running: 0, queued: 0, oldestQueuedMs: null as number | null }
  let samples: ApiMachineSample[] = []
  try {
    const [database, counts, rows] = await Promise.all([
      readDatabase(deps.db),
      readRunCounts(deps.db),
      listMachineSamples(deps.db, new Date(now.getTime() - SAMPLE_WINDOW_MS)),
    ])
    postgres = { up: true, ...database }
    runs = counts
    samples = rows.map(toApiSample)
  } catch {
    postgres = {
      up: false,
      version: null,
      sizeBytes: null,
      connections: null,
      maxConnections: null,
    }
  }

  const uptimeSeconds = Math.floor(readings.uptimeSeconds())
  return {
    at: now.toISOString(),
    cpu: { cpus: readings.cpus(), load1, load5, load15 },
    memory: {
      totalBytes: readings.totalMemoryBytes(),
      freeBytes: freeMemory,
      serviceBytes: readings.serviceMemoryBytes(),
    },
    disk,
    postgres,
    runs: { live: runs.running, limit: deps.liveRunLimit },
    queue: {
      queued: runs.queued,
      oldestWaitSeconds:
        runs.oldestQueuedMs === null
          ? null
          : Math.max(0, Math.floor(runs.oldestQueuedMs / 1000)),
    },
    uptime: {
      startedAt: new Date(now.getTime() - uptimeSeconds * 1000).toISOString(),
      seconds: uptimeSeconds,
    },
    version: deps.version,
    // The state is in the memory of the puller, so it also comes when the
    // database is down.
    relay: deps.relay?.() ?? { status: "off" },
    samples,
  }
}

/** Reads the host once and stores one sample. Deletes the old samples. */
export async function takeSample(deps: MachineDeps): Promise<void> {
  const readings = deps.readings ?? systemReadings
  const now = (deps.now ?? (() => new Date()))()
  const [disk, freeMemory, database, counts] = await Promise.all([
    readings.disk(deps.dataDir),
    readings.freeMemoryBytes(),
    readDatabase(deps.db).catch(() => null),
    readRunCounts(deps.db),
  ])
  await insertMachineSample(deps.db, {
    at: now,
    load1: readings.loadAverage()[0],
    freeMemoryBytes: freeMemory,
    diskFreeBytes: disk?.freeBytes ?? null,
    dbBytes: database?.sizeBytes ?? null,
    liveRuns: counts.running,
    queuedRuns: counts.queued,
  })
  await deleteMachineSamplesBefore(
    deps.db,
    new Date(now.getTime() - SAMPLE_WINDOW_MS)
  )
}

export type MachineSampler = { stop(): Promise<void> }

/**
 * Takes a sample at once, then one every `intervalMs`. A failed sample goes
 * to the log and the next one tries again. `stop` waits for a sample that is
 * in flight, so the pool can close after it.
 */
export function startMachineSampler(
  deps: MachineDeps & {
    intervalMs?: number
    log?: (message: string) => void
  }
): MachineSampler {
  const log = deps.log ?? ((message: string) => console.warn(message))
  let inFlight: Promise<void> = Promise.resolve()
  let stopped = false
  const sample = () => {
    if (stopped) return
    inFlight = inFlight.then(() =>
      takeSample(deps).catch((error: unknown) => {
        log(
          `Machine sample failed: ${error instanceof Error ? error.message : String(error)}`
        )
      })
    )
  }
  sample()
  const timer = setInterval(sample, deps.intervalMs ?? SAMPLE_INTERVAL_MS)
  return {
    stop: async () => {
      stopped = true
      clearInterval(timer)
      await inFlight
    },
  }
}
