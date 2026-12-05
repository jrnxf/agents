import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { loadConfig } from "@/platform/config"
import type { Agent } from "@/platform/define"
import echo from "@/tests/fixtures/agents/echo"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type {
  ApiFeedEntry,
  ApiMissedSlots,
  ApiRun,
  RunListResponse,
} from "../http/api-types"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { startServer, type HttpServer } from "../http/server"
import type { Registry } from "../registry"
import { createFakeRunner } from "../runtime/fake-runner"
import { createExecutor, type Executor } from "./executor"
import { buildFeed, parseFeedFilter } from "./feed"

let nextNumber = 100

function run(
  state: ApiRun["state"],
  foldLabel: string | null = null,
  createdAt = "2026-06-10T10:00:00.000Z"
): ApiRun {
  const number = nextNumber++
  return {
    id: `id-${number}`,
    agentId: "digest",
    number,
    state,
    trigger: { kind: "schedule", detail: null },
    retryOf: null,
    input: null,
    title: `Run ${number}`,
    pool: "plan",
    resultSentence: state === "succeeded" ? "Done" : null,
    foldLabel,
    resultLevel: null,
    resultUrl: null,
    workspace: null,
    failedStep: null,
    failureMessage: null,
    failureKind: null,
    failureDetail: null,
    costUsd: 0,
    tokens: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    createdAt,
    startedAt: null,
    endedAt: null,
  }
}

function missed(to: string, slotCount = 2): ApiMissedSlots {
  return {
    id: `missed-${to}`,
    agentId: "digest",
    cause: "down",
    from: "2026-06-09T10:00:00.000Z",
    to,
    slotCount,
    firstSlot: "2026-06-09T07:00[Europe/Berlin]",
    lastSlot: "2026-06-10T07:00[Europe/Berlin]",
  }
}

// Newest first, as the route lists them.
function at(minute: number) {
  return `2026-06-10T10:${String(minute).padStart(2, "0")}:00.000Z`
}

const kinds = (entries: ApiFeedEntry[]) => entries.map((e) => e.kind)

describe("buildFeed folding", () => {
  test("folds passed runs in a row with the same label, keeps the order, and ends the fold at another label", () => {
    const runs = [
      run("failed", null, at(59)),
      ...[50, 40, 30, 20].map((m) => run("succeeded", "x", at(m))),
      run("succeeded", "y", at(10)),
    ]
    const { entries } = buildFeed({ runs, missed: [], filter: "all" })
    expect(kinds(entries)).toEqual(["run", "fold", "run"])
    expect(entries[1]).toEqual({
      kind: "fold",
      label: "x",
      runs: runs.slice(1, 5),
    })
  })

  test("an alert run never folds into a stack of quiet runs", () => {
    const alert = {
      ...run("succeeded", "x", at(30)),
      resultLevel: "alert" as const,
    }
    const runs = [
      run("succeeded", "x", at(50)),
      run("succeeded", "x", at(45)),
      run("succeeded", "x", at(40)),
      alert,
      run("succeeded", "x", at(20)),
    ]
    const { entries } = buildFeed({ runs, missed: [], filter: "all" })
    expect(kinds(entries)).toEqual(["fold", "run", "run"])
    expect(entries[1]).toEqual({ kind: "run", run: alert })
  })

  test("the newest run leads its fold", () => {
    const runs = [
      run("succeeded", "digest sent", at(40)),
      run("succeeded", "digest sent", at(30)),
      run("succeeded", "digest sent", at(20)),
      run("succeeded", "digest sent", at(10)),
    ]
    const { entries } = buildFeed({ runs, missed: [], filter: "all" })
    expect(entries).toEqual([{ kind: "fold", label: "digest sent", runs }])
  })

  test("fewer than three runs in a row do not fold", () => {
    const runs = [at(20), at(10)].map((m) => run("succeeded", "x", m))
    expect(
      kinds(buildFeed({ runs, missed: [], filter: "all" }).entries)
    ).toEqual(["run", "run"])
  })

  test("a run with another state or label breaks the row", () => {
    const runs = [
      run("succeeded", "a", at(50)),
      run("succeeded", "a", at(40)),
      run("failed", null, at(30)),
      run("succeeded", "a", at(20)),
      run("succeeded", "b", at(10)),
    ]
    expect(
      kinds(buildFeed({ runs, missed: [], filter: "all" }).entries)
    ).toEqual(["run", "run", "run", "run", "run"])
  })

  test("never folds runs of two agents into one entry", () => {
    const other = (m: number) => ({
      ...run("succeeded", "digest sent", at(m)),
      agentId: "other",
    })
    const runs = [
      run("failed", null, at(50)),
      run("succeeded", "digest sent", at(40)),
      other(30),
      run("succeeded", "digest sent", at(20)),
      run("succeeded", "digest sent", at(10)),
    ]
    const { entries } = buildFeed({ runs, missed: [], filter: "all" })
    expect(kinds(entries)).toEqual(["run", "run", "run", "run", "run"])
  })

  test("never folds runs without a label or runs that did not pass", () => {
    const none = [
      run("succeeded", null, at(30)),
      run("succeeded", null, at(20)),
      run("succeeded", null, at(10)),
    ]
    expect(
      kinds(buildFeed({ runs: none, missed: [], filter: "all" }).entries)
    ).toEqual(["run", "run", "run"])
    const failed = [
      run("failed", "x", at(30)),
      run("failed", "x", at(20)),
      run("failed", "x", at(10)),
    ]
    expect(
      kinds(buildFeed({ runs: failed, missed: [], filter: "all" }).entries)
    ).toEqual(["run", "run", "run"])
  })
})

describe("buildFeed missed slots and queued runs", () => {
  test("a missed entry carries its reason and sits by time", () => {
    const runs = [
      run("succeeded", null, at(30)),
      run("succeeded", null, at(10)),
    ]
    const gap = missed(at(20))
    const { entries } = buildFeed({ runs, missed: [gap], filter: "all" })
    expect(kinds(entries)).toEqual(["run", "missed", "run"])
    const entry = entries[1]
    expect(entry?.kind === "missed" && entry.reason).toContain(
      "The service was down"
    )
    expect(entry?.kind === "missed" && entry.reason).toContain("2 slots")
    expect(entry?.kind === "missed" && entry.reason).toBe(
      "The service was down. 2 slots fell outside the catch-up window."
    )
    expect(entry?.kind === "missed" && entry.reason).not.toMatch(/\d{4}-\d\d/)
    // One slot is said in the singular.
    const single = buildFeed({
      runs: [],
      missed: [missed(at(30), 1)],
      filter: "all",
    }).entries[0]
    expect(single?.kind === "missed" && single.reason).toContain("1 slot fell")
  })

  test("a missed entry breaks a row of passed runs", () => {
    const runs = [
      run("succeeded", "x", at(50)),
      run("succeeded", "x", at(40)),
      run("succeeded", "x", at(20)),
      run("succeeded", "x", at(10)),
    ]
    const { entries } = buildFeed({
      runs,
      missed: [missed(at(30))],
      filter: "all",
    })
    expect(kinds(entries)).toEqual(["run", "run", "missed", "run", "run"])
  })

  test("a queued run is an entry with a reason", () => {
    const queued = run("queued", null, at(30))
    const { entries } = buildFeed({ runs: [queued], missed: [], filter: "all" })
    expect(entries).toHaveLength(1)
    const entry = entries[0]
    expect(entry?.kind).toBe("queued")
    expect(entry?.kind === "queued" && entry.reason.length).toBeGreaterThan(0)
    expect(entry?.kind === "queued" && entry.run).toBe(queued)
  })
})

describe("buildFeed counts and filters", () => {
  const runs = [
    run("queued", null, at(59)),
    run("failed", null, at(58)),
    run("succeeded", "x", at(50)),
    run("succeeded", "x", at(40)),
    run("succeeded", "x", at(30)),
    run("cancelled", null, at(20)),
  ]
  const gap = [missed(at(10))]

  test("counts each run once, a fold included, over the whole feed", () => {
    const { counts } = buildFeed({ runs, missed: gap, filter: "failed" })
    expect(counts).toEqual({
      all: 6,
      queued: 1,
      running: 0,
      waiting: 0,
      succeeded: 3,
      failed: 1,
      cancelled: 1,
      missed: 1,
    })
  })

  test.each([
    ["failed", ["run"]],
    ["succeeded", ["fold"]],
    ["queued", ["queued"]],
    ["missed", ["missed"]],
    ["all", ["queued", "run", "fold", "run", "missed"]],
  ] as const)("the %s filter keeps its entries", (filter, expected) => {
    const entries = buildFeed({ runs, missed: gap, filter }).entries
    expect(kinds(entries)).toEqual([...expected])
  })

  test("a counts override replaces the counts, not the entries", () => {
    const override = {
      all: 99,
      queued: 0,
      running: 0,
      waiting: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      missed: 0,
    }
    const result = buildFeed({
      runs,
      missed: gap,
      filter: "all",
      counts: override,
    })
    expect(result.counts).toEqual(override)
    expect(result.entries).toHaveLength(5)
  })
})

describe("parseFeedFilter", () => {
  test("accepts the filters and the empty value", () => {
    expect(parseFeedFilter(null)).toBe("all")
    expect(parseFeedFilter("failed")).toBe("failed")
    expect(parseFeedFilter("missed")).toBe("missed")
    expect(parseFeedFilter("nope")).toBeNull()
  })
})

describe("GET /api/agents/:id/runs feed", () => {
  const config = loadConfig({
    DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
    PUBLIC_ORIGIN: "https://agents.example.com",
  })
  const agents: Agent[] = [echo]
  const registry: Registry = {
    list: () => agents,
    agents: () => agents,
    get: (id) => agents.find((entry) => entry.id === id),
    getAgent: (id) => agents.find((agent) => agent.id === id),
    source: () => undefined,
  }
  let postgres: TestPostgres
  let db: Db
  let executor: Executor
  let server: HttpServer
  let base = ""

  beforeAll(async () => {
    postgres = await startPostgres()
    await migrate(postgres.url)
    db = createDb(postgres.url)
    executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
    })
    server = startServer({
      config,
      deps: { registry, db, executor },
      staticDir: "/nonexistent",
      port: 0,
    })
    base = `http://127.0.0.1:${server.port}`
  }, POSTGRES_START_TIMEOUT_MS)

  afterAll(async () => {
    await server?.stop()
    await executor?.close()
    await db?.close()
    await postgres?.stop()
  })

  test("returns the feed, the counts and the filter", async () => {
    for (let index = 0; index < 2; index++) {
      const response = await fetch(`${base}/api/runs`, {
        method: "POST",
        headers: {
          origin: `http://127.0.0.1:${server.port}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ agentId: "echo", input: `n${index}` }),
      })
      expect(response.status).toBe(201)
    }
    await executor.idle()
    await db.query(
      `INSERT INTO missed_slots
         (agent_id, from_at, to_at, slot_count, first_slot, last_slot)
       VALUES ('echo', '2026-06-10T10:00:00Z', '2026-06-13T05:30:00Z', 2,
               '2026-06-11T07:00[Europe/Berlin]', '2026-06-12T07:00[Europe/Berlin]')`
    )
    const all = (await (
      await fetch(`${base}/api/agents/echo/runs`)
    ).json()) as RunListResponse
    expect(all.counts.all).toBe(2)
    expect(all.counts.missed).toBe(1)
    expect(all.feed.map((entry) => entry.kind)).toContain("missed")

    const only = (await (
      await fetch(`${base}/api/agents/echo/runs?filter=missed`)
    ).json()) as RunListResponse
    expect(only.feed.map((entry) => entry.kind)).toEqual(["missed"])
    expect(only.counts).toEqual(all.counts)
    expect(only.runs).toHaveLength(2)

    const bad = await fetch(`${base}/api/agents/echo/runs?filter=nope`)
    expect(bad.status).toBe(400)
  })
})
