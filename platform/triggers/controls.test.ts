import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, listRuns } from "../db/runs"
import { insertMissedSlots, listMissedSlots } from "../db/triggers"
import {
  createScheduleControls,
  ScheduleControlError,
  upcomingSlots,
} from "./controls"
import { handleSlot, recordMissedSlots, type SubmitSlot } from "./schedule"
import {
  defineAgent,
  manual,
  schedule,
  webhook,
  type Agent,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { resetDb } from "@/platform/testing/reset-db"

import type { Registry } from "../registry"

const MINUTE = 60_000
const HOUR = 60 * MINUTE

function makeAgent(id: string, cron: string, timeZone = "Etc/UTC"): Agent {
  return defineAgent({
    id,
    description: "A schedule agent for the control tests.",
    model: "haiku",
    pool: "api",
    triggers: [manual(), schedule({ cron, timeZone, catchUp: "10m" })],
    tools: [],
    budget: { usdPerMonth: 1, atBudget: "queue" },
    limits: { maxTurns: 2 },
    title: () => "Scheduled",
    prompt: () => "Do the work.",
  })
}

function makeRegistry(agents: Agent[]): Registry {
  return {
    list: () => agents,
    agents: () => agents,
    get: (id) => agents.find((agent) => agent.id === id),
    getAgent: (id) => agents.find((agent) => agent.id === id),
    source: () => undefined,
  }
}

let postgres: TestPostgres
const open: Db[] = []

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await Promise.all(open.map((db) => db.close().catch(() => undefined)))
  await postgres?.stop()
})

async function fresh(): Promise<Db> {
  const db = createDb(postgres.url)
  open.push(db)
  await resetDb(db)
  return db
}

function storingSubmit(db: Db): SubmitSlot {
  return (input) =>
    createRun(db, {
      agentId: input.agentId,
      trigger: input.trigger,
      title: "Scheduled",
      pool: "api",
    })
}

const NOW = new Date("2026-06-10T06:30:00.000Z")

function setup(db: Db, agents: Agent[] = [makeAgent("daily", "0 7 * * *")]) {
  const registry = makeRegistry(agents)
  const submit = storingSubmit(db)
  const controls = createScheduleControls({
    db,
    registry,
    executor: { submit },
    now: () => NOW,
  })
  const fire = (agentId: string, ts: string) =>
    handleSlot(
      { db, registry, submit, now: () => new Date(Date.parse(ts) + 5_000) },
      { agentId, index: 1, _cron: { ts, backfilled: false } },
    )
  return { registry, controls, fire }
}

describe("upcomingSlots", () => {
  test("gives the next slots in order, also for a yearly schedule", () => {
    const daily = makeAgent("d", "0 7 * * *").triggers[1]
    const yearly = makeAgent("y", "0 7 1 3 *").triggers[1]
    if (daily?.kind !== "schedule" || yearly?.kind !== "schedule") {
      throw new Error("The fixture has no schedule.")
    }
    expect(
      upcomingSlots(daily, NOW.getTime(), 2).map((slot) => slot.key),
    ).toEqual(["2026-06-10T07:00[Etc/UTC]", "2026-06-11T07:00[Etc/UTC]"])
    expect(upcomingSlots(yearly, NOW.getTime(), 1)[0]?.key).toBe(
      "2027-03-01T07:00[Etc/UTC]",
    )
  })
})

describe("the overview", () => {
  test("gives the next slot and the agents with no schedule", async () => {
    const db = await fresh()
    const manualOnly = defineAgent({
      id: "by-hand",
      description: "Starts by hand.",
      model: "haiku",
      pool: "api",
      triggers: [manual()],
      tools: [],
      budget: { usdPerMonth: 1, atBudget: "queue" },
      limits: { maxTurns: 2 },
      title: () => "By hand",
      prompt: () => "Do the work.",
    })
    const hookOnly = defineAgent({
      id: "hook-only",
      description: "Starts by webhook.",
      model: "haiku",
      pool: "api",
      triggers: [webhook()],
      tools: [],
      budget: { usdPerMonth: 1, atBudget: "queue" },
      limits: { maxTurns: 2 },
      title: () => "Hook",
      prompt: () => "Do the work.",
    })
    const { controls } = setup(db, [
      makeAgent("daily", "0 7 * * *"),
      manualOnly,
      hookOnly,
    ])
    const overview = await controls.overview()
    expect(overview.unscheduled).toEqual([
      { agentId: "by-hand", triggers: ["manual"] },
      { agentId: "hook-only", triggers: ["webhook"] },
    ])
    const [row] = overview.schedules
    expect(row).toMatchObject({
      id: "daily-s1",
      paused: false,
      catchUp: "10m",
    })
    expect(row?.next).toMatchObject({
      at: Date.parse("2026-06-10T07:00:00.000Z"),
      key: "2026-06-10T07:00[Etc/UTC]",
      skipped: false,
    })
    expect(row?.nextRun?.key).toBe("2026-06-10T07:00[Etc/UTC]")
  })

  test("lists the missed slots and the late runs of the last 7 days", async () => {
    const db = await fresh()
    const { controls, registry } = setup(db)
    await insertMissedSlots(db, {
      agentId: "daily",
      from: new Date(NOW.getTime() - 2 * 24 * HOUR),
      to: new Date(NOW.getTime() - 2 * 24 * HOUR + HOUR),
      slotCount: 2,
      firstSlot: "2026-06-08T07:00[Etc/UTC]",
      lastSlot: "2026-06-09T07:00[Etc/UTC]",
    })
    await insertMissedSlots(db, {
      agentId: "daily",
      from: new Date(NOW.getTime() - 20 * 24 * HOUR),
      to: new Date(NOW.getTime() - 20 * 24 * HOUR + HOUR),
      slotCount: 1,
      firstSlot: "2026-05-21T07:00[Etc/UTC]",
      lastSlot: "2026-05-21T07:00[Etc/UTC]",
    })
    // A backfilled slot starts a run with `late: true`.
    await handleSlot(
      {
        db,
        registry,
        submit: storingSubmit(db),
        now: () => new Date("2026-06-10T07:03:00.000Z"),
      },
      {
        agentId: "daily",
        index: 1,
        _cron: { ts: "2026-06-10T07:00:00.000Z", backfilled: true },
      },
    )
    const overview = await controls.overview()
    expect(overview.missed.map((entry) => entry.kind)).toEqual([
      "ran_late",
      "not_run",
    ])
    expect(overview.missed[1]).toMatchObject({
      kind: "not_run",
      slotCount: 2,
      firstSlot: "2026-06-08T07:00[Etc/UTC]",
    })
  })
})

describe("pause and resume", () => {
  test("a paused schedule makes no run, and a resumed one does", async () => {
    const db = await fresh()
    const { controls, fire } = setup(db)
    const paused = await controls.pause("daily-s1")
    expect(paused.paused).toBe(true)
    expect(paused.nextRun).toBeNull()
    expect(paused.next?.key).toBe("2026-06-10T07:00[Etc/UTC]")

    expect(await fire("daily", "2026-06-10T07:00:00.000Z")).toBe("paused")
    expect((await listRuns(db, "daily")).runs).toHaveLength(0)
    // The paused slot is claimed. A repeat does not start it either.
    expect(await fire("daily", "2026-06-10T07:00:00.000Z")).toBe("duplicate")

    const resumed = await controls.resume("daily-s1")
    expect(resumed.paused).toBe(false)
    expect(await fire("daily", "2026-06-11T07:00:00.000Z")).toBe("started")
    expect((await listRuns(db, "daily")).runs).toHaveLength(1)
  })

  test("a paused schedule has no missed entry after a stop", async () => {
    const db = await fresh()
    const { controls, registry } = setup(db)
    const range = {
      lastBeat: new Date("2026-06-01T00:00:00.000Z"),
      now: NOW,
    }
    await controls.pause("daily-s1")
    expect(await recordMissedSlots({ db, registry }, range)).toEqual([])
    await controls.resume("daily-s1")
    const entries = await recordMissedSlots({ db, registry }, range)
    expect(entries).toHaveLength(1)
  })
})

describe("skip", () => {
  test("a skipped slot makes no run once", async () => {
    const db = await fresh()
    const { controls, fire } = setup(db)
    const skipped = await controls.skip("daily-s1")
    expect(skipped.next).toMatchObject({
      key: "2026-06-10T07:00[Etc/UTC]",
      skipped: true,
    })
    expect(skipped.nextRun?.key).toBe("2026-06-11T07:00[Etc/UTC]")

    // The skip is idempotent for the same slot. A second skip takes the next.
    const again = await controls.skip("daily-s1")
    expect(again.nextRun?.key).toBe("2026-06-12T07:00[Etc/UTC]")

    expect(await fire("daily", "2026-06-10T07:00:00.000Z")).toBe("skipped")
    expect((await listRuns(db, "daily")).runs).toHaveLength(0)
    expect(await fire("daily", "2026-06-11T07:00:00.000Z")).toBe("skipped")
    expect(await fire("daily", "2026-06-12T07:00:00.000Z")).toBe("started")
  })

  // Bug: a skipped slot left no record, so a misclicked skip looked like a
  // run that never happened (Daily Digest, 2026-11-30 07:00 UTC).
  test("a skipped slot leaves a record in the overview and the feed", async () => {
    const db = await fresh()
    const { controls, fire } = setup(db)
    await controls.skip("daily-s1")
    expect(await fire("daily", "2026-06-10T07:00:00.000Z")).toBe("skipped")

    const overview = await controls.overview()
    expect(overview.missed).toEqual([
      {
        kind: "skipped",
        agentId: "daily",
        slot: "2026-06-10T07:00[Etc/UTC]",
        slotAt: new Date("2026-06-10T07:00:00.000Z"),
        skippedAt: expect.any(Date),
      },
    ])
    const [entry] = await listMissedSlots(db, "daily")
    expect(entry).toMatchObject({
      cause: "skipped",
      slotCount: 1,
      firstSlot: "2026-06-10T07:00[Etc/UTC]",
    })
  })

  // Bug: a misclicked skip could not be taken back.
  test("a skip taken back lets the slot start its run", async () => {
    const db = await fresh()
    const { controls, fire } = setup(db)
    await controls.skip("daily-s1")
    const back = await controls.unskip("daily-s1", "2026-06-10T07:00[Etc/UTC]")
    expect(back.next).toMatchObject({ skipped: false })
    expect(back.nextRun?.key).toBe("2026-06-10T07:00[Etc/UTC]")

    const error = await controls
      .unskip("daily-s1", "2026-06-10T07:00[Etc/UTC]")
      .catch((caught: unknown) => caught)
    expect((error as ScheduleControlError).reason).toBe("no_skip")

    expect(await fire("daily", "2026-06-10T07:00:00.000Z")).toBe("started")
    expect((await controls.overview()).missed).toEqual([])
  })
})

describe("run now", () => {
  test("starts a run with the schedule as the trigger, also while paused", async () => {
    const db = await fresh()
    const { controls } = setup(db)
    await controls.pause("daily-s1")
    const run = await controls.runNow("daily-s1")
    expect(run.agentId).toBe("daily")
    expect(run.trigger).toEqual({
      kind: "schedule",
      detail: { runNow: true, schedule: "daily-s1" },
    })
  })
})

describe("an id that names no schedule", () => {
  test("is not found, for each control", async () => {
    const db = await fresh()
    const { controls } = setup(db)
    for (const id of ["nope-s1", "daily-s9"]) {
      for (const act of [
        controls.pause,
        controls.resume,
        controls.skip,
        controls.runNow,
        (id: string) => controls.unskip(id, "2026-06-10T07:00[Etc/UTC]"),
      ]) {
        const error = await act(id).catch((caught: unknown) => caught)
        expect(error).toBeInstanceOf(ScheduleControlError)
        expect((error as ScheduleControlError).reason).toBe("not_found")
      }
    }
  })
})
