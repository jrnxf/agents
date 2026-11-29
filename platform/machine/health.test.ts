import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/tests/support/postgres"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun } from "../db/runs"
import { listMachineSamples } from "../db/machine"
import {
  readMachine,
  startMachineSampler,
  takeSample,
  type HostReadings,
  type MachineDeps,
} from "./health"

const GIB = 1024 ** 3
const MINUTE = 60_000

function readings(overrides: Partial<HostReadings> = {}): HostReadings {
  return {
    cpus: () => 12,
    loadAverage: () => [1.5, 1.1, 0.9],
    totalMemoryBytes: () => 16 * GIB,
    freeMemoryBytes: async () => 5 * GIB,
    serviceMemoryBytes: () => GIB,
    disk: async () => ({ totalBytes: 500 * GIB, freeBytes: 46 * GIB }),
    uptimeSeconds: () => 3600.7,
    ...overrides,
  }
}

let postgres: TestPostgres
const open: Db[] = []

beforeAll(async () => {
  postgres = await startPostgres()
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await Promise.all(open.map((db) => db.close().catch(() => undefined)))
  await postgres.stop()
})

async function fresh(): Promise<Db> {
  const url = await postgres.createDatabase()
  await migrate(url)
  const db = createDb(url)
  open.push(db)
  return db
}

function deps(db: Db, at: string, extra: Partial<MachineDeps> = {}) {
  return {
    db,
    dataDir: "./data",
    liveRunLimit: 4,
    version: "1.2.3",
    readings: readings(),
    now: () => new Date(at),
    ...extra,
  }
}

describe("readMachine", () => {
  test("reads the host, Postgres, the runs and the queue", async () => {
    const db = await fresh()
    const run = await createRun(db, {
      agentId: "a",
      trigger: { kind: "manual" },
      title: "T",
      pool: "api",
    })
    expect(run.state).toBe("queued")

    const body = await readMachine(deps(db, "2026-06-10T12:00:00.000Z"))
    expect(body.cpu).toEqual({ cpus: 12, load1: 1.5, load5: 1.1, load15: 0.9 })
    expect(body.memory).toEqual({
      totalBytes: 16 * GIB,
      freeBytes: 5 * GIB,
      serviceBytes: GIB,
    })
    expect(body.disk).toEqual({ totalBytes: 500 * GIB, freeBytes: 46 * GIB })
    expect(body.postgres.up).toBe(true)
    if (body.postgres.up) {
      expect(body.postgres.sizeBytes).toBeGreaterThan(0)
      expect(body.postgres.connections).toBeGreaterThan(0)
      expect(body.postgres.maxConnections).toBeGreaterThan(0)
      expect(body.postgres.version).toMatch(/^\d+/)
    }
    expect(body.runs).toEqual({ live: 0, limit: 4 })
    expect(body.queue.queued).toBe(1)
    expect(body.queue.oldestWaitSeconds).toBeGreaterThanOrEqual(0)
    expect(body.uptime).toEqual({
      startedAt: "2026-06-10T11:00:00.000Z",
      seconds: 3600,
    })
    expect(body.version).toBe("1.2.3")
    expect(body.samples).toEqual([])
  })

  test("a disk that cannot be read is null", async () => {
    const db = await fresh()
    const body = await readMachine(
      deps(db, "2026-06-10T12:00:00.000Z", {
        readings: readings({ disk: async () => null }),
      })
    )
    expect(body.disk).toBeNull()
  })

  test("a database that does not answer gives postgres.up false", async () => {
    const db = await fresh()
    const broken: Db = {
      ...db,
      query: () => Promise.reject(new Error("down")),
    }
    const body = await readMachine(
      deps(db, "2026-06-10T12:00:00.000Z", { db: broken })
    )
    expect(body.postgres).toEqual({
      up: false,
      version: null,
      sizeBytes: null,
      connections: null,
      maxConnections: null,
    })
    expect(body.samples).toEqual([])
  })
})

describe("samples", () => {
  test("a sample is stored, and one older than 24 hours is deleted", async () => {
    const db = await fresh()
    await takeSample(deps(db, "2026-06-09T09:00:00.000Z"))
    await takeSample(deps(db, "2026-06-10T10:00:00.000Z"))
    await takeSample(
      deps(db, "2026-06-10T10:05:00.000Z", {
        readings: readings({
          loadAverage: () => [2.5, 1, 1],
          disk: async () => null,
        }),
      })
    )
    const rows = await listMachineSamples(db, new Date(0))
    // The first sample is 25 h older than the second, so the second take
    // deletes it.
    expect(rows.map((row) => row.at.toISOString())).toEqual([
      "2026-06-10T10:00:00.000Z",
      "2026-06-10T10:05:00.000Z",
    ])
    expect(rows[0]).toMatchObject({
      load1: 1.5,
      freeMemoryBytes: 5 * GIB,
      diskFreeBytes: 46 * GIB,
      liveRuns: 0,
      queuedRuns: 0,
    })
    expect(rows[0]?.dbBytes).toBeGreaterThan(0)
    expect(rows[1]).toMatchObject({ load1: 2.5, diskFreeBytes: null })
  })

  test("the samples come back in the response after a new service starts", async () => {
    const db = await fresh()
    const first = startMachineSampler({
      ...deps(db, "2026-06-10T10:00:00.000Z"),
      intervalMs: 60 * MINUTE,
    })
    await first.stop()
    // A restart: a new sampler, a new read, the same table.
    const second = startMachineSampler({
      ...deps(db, "2026-06-10T10:05:00.000Z"),
      intervalMs: 60 * MINUTE,
    })
    await second.stop()
    const body = await readMachine(deps(db, "2026-06-10T10:06:00.000Z"))
    expect(body.samples.map((sample) => sample.at)).toEqual([
      "2026-06-10T10:00:00.000Z",
      "2026-06-10T10:05:00.000Z",
    ])
    expect(body.samples[0]).toMatchObject({ load1: 1.5, liveRuns: 0 })
  })

  test("a failed sample goes to the log and the sampler goes on", async () => {
    const db = await fresh()
    const lines: string[] = []
    const sampler = startMachineSampler({
      ...deps(db, "2026-06-10T10:00:00.000Z", {
        readings: readings({
          freeMemoryBytes: () => Promise.reject(new Error("no memory")),
        }),
      }),
      log: (line) => lines.push(line),
      intervalMs: 60 * MINUTE,
    })
    await sampler.stop()
    expect(lines).toEqual(["Machine sample failed: no memory"])
  })
})
