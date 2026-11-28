import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"

import { loadConfig } from "@/platform/config"
import type { Agent } from "@/platform/define"
import failingTool, { failOn } from "@/tests/fixtures/agents/failing-tool"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/tests/support/postgres"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  getRun,
  getRunWithSteps,
  listRetries,
  readEventsAfter,
  setRunUsage,
  type RunRecord,
} from "../db/runs"
import type {
  ApiError,
  RetryRunResponse,
  RunDetailResponse,
} from "../http/api-types"
import { startServer, type HttpServer } from "../http/server"
import type { Registry } from "../registry"
import { createExecutor, type Executor } from "../runs/executor"
import type { StoredEvent } from "../runtime/events"
import { createFakeRunner } from "../runtime/fake-runner"
import { createCanceller } from "./cancel"
import { createRetrier, RetryError, type Retrier } from "./retry"

const origin = "https://agents.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
  PUBLIC_ORIGIN: origin,
})

const agents: Agent[] = [failingTool]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db.close()
  await postgres.stop()
})

beforeEach(() => {
  failOn.note = "groceries"
})

// The start plays notes-plan and fails at its read of groceries (step 4).
// A resume, and so a fork, plays echo-read: it reads groceries again and
// ends with a text.
function setup(options: { liveRunLimit?: number; delayMs?: number } = {}): {
  executor: Executor
  retrier: Retrier
} {
  const executor = createExecutor({
    db,
    registry,
    liveRunLimit: options.liveRunLimit ?? 4,
    log: () => undefined,
    runner: createFakeRunner({
      recordings: { start: "notes-plan", resumes: ["echo-read"] },
      runTools: true,
      delayMs: options.delayMs ?? 0,
    }),
  })
  return { executor, retrier: createRetrier({ db, executor }) }
}

const manual = { kind: "manual" } as const

async function waitFor(
  check: () => Promise<boolean> | boolean,
  what: string,
  timeoutMs = 10_000
): Promise<void> {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function mustGet(runId: string): Promise<RunRecord> {
  const run = await getRun(db, runId)
  if (run === null) throw new Error(`No run ${runId}.`)
  return run
}

// A run of the failing-tool agent that failed at step 4.
async function failedRun(executor: Executor): Promise<RunRecord> {
  const run = await executor.submit({
    agentId: "failing-tool",
    trigger: manual,
    input: "for the week",
  })
  await executor.idle()
  const failed = await mustGet(run.id)
  expect(failed.state).toBe("failed")
  expect(failed.failedStep).toBe(4)
  expect(failed.sessionId).not.toBeNull()
  return failed
}

/** The stored rows of a run as text, for a compare byte for byte. */
async function snapshot(runId: string): Promise<string[]> {
  const run = await db.query<{ row: string }>(
    "SELECT row_to_json(r)::text AS row FROM runs r WHERE id = $1",
    [runId]
  )
  const steps = await db.query<{ row: string }>(
    "SELECT row_to_json(s)::text AS row FROM run_steps s WHERE run_id = $1 ORDER BY step",
    [runId]
  )
  const events = await db.query<{ row: string }>(
    "SELECT row_to_json(e)::text AS row FROM run_events e WHERE run_id = $1 ORDER BY seq",
    [runId]
  )
  return [...run, ...steps, ...events].map((r) => r.row)
}

function stepStarts(events: StoredEvent[]) {
  return events.flatMap((event) =>
    event.type === "step.start"
      ? [{ step: event.step, kind: event.kind, reused: event.reused === true }]
      : []
  )
}

describe("retry from the failed step", () => {
  test("forks the session, reuses steps 1 to 3 and goes on at step 4", async () => {
    const { executor, retrier } = setup()
    const failed = await failedRun(executor)
    const before = await snapshot(failed.id)
    const failedEvents = await readEventsAfter(db, failed.id, 0)

    failOn.note = null
    const queued = await retrier.retry(failed.id, "step")
    expect(queued.trigger).toEqual({
      kind: "retry",
      detail: {
        from: "step",
        retryOfNumber: failed.number,
        step: 4,
        reusedSteps: [1, 2, 3],
      },
    })
    expect(queued.retryOf).toBe(failed.id)
    expect(queued.input).toEqual(failed.input)
    expect(queued.agentId).toBe("failing-tool")
    await executor.idle()

    const retry = await mustGet(queued.id)
    expect(retry.state).toBe("succeeded")
    // A fork has its own session. The failed session stays as it was.
    expect(retry.sessionId).not.toBeNull()
    expect(retry.sessionId).not.toBe(failed.sessionId)
    expect(await snapshot(failed.id)).toEqual(before)

    const events = await readEventsAfter(db, retry.id, 0)
    // One log with no gap: the copied steps first, then the new attempt.
    expect(events.map((event) => event.seq)).toEqual(
      events.map((_, index) => index + 1)
    )
    const starts = stepStarts(events)
    expect(starts.slice(0, 3)).toEqual([
      { step: 1, kind: "thinking", reused: true },
      { step: 2, kind: "tool", reused: true },
      { step: 3, kind: "text", reused: true },
    ])
    expect(starts[3]).toEqual({ step: 4, kind: "tool", reused: false })
    expect(starts.slice(3).every((start) => !start.reused)).toBe(true)
    // The copied steps hold what they held in the failed run.
    const copied = (steps: StoredEvent[]) =>
      steps
        .filter(
          (event) =>
            (event.type === "step.end" ||
              event.type === "tool.input" ||
              event.type === "tool.result") &&
            event.step !== null &&
            event.step < 4
        )
        // The seq differs on purpose: the copy is numbered from 1.
        .map((event) => ({ ...event, seq: 0 }))
    expect(copied(events)).toEqual(copied(failedEvents))
    // The new attempt reads the note again, and the read now works.
    const read = events.find(
      (event) => event.type === "tool.result" && event.step === 4
    )
    expect(read).toMatchObject({ isError: false })
    // The new run counts only its own spend: no copied usage or cost.
    expect(
      events.some(
        (event) =>
          (event.type === "step.usage" && event.step < 4) ||
          (event.type === "cost" && event.steps.some((s) => s.step < 4))
      )
    ).toBe(false)
    expect(events.some((event) => event.type === "approval.request")).toBe(
      false
    )

    const detail = await getRunWithSteps(db, retry.id)
    expect(detail?.steps.map((step) => [step.step, step.status])).toEqual([
      [1, "done"],
      [2, "done"],
      [3, "done"],
      [4, "done"],
      [5, "done"],
    ])
    expect(detail?.steps.slice(0, 3).every((s) => s.costUsd === null)).toBe(
      true
    )
    await executor.close()
  })

  test("counts the spend of the fork alone when the totals of the session go on", async () => {
    const { executor, retrier } = setup()
    const failed = await failedRun(executor)
    failOn.note = null
    // The failed run saved no result, so there is nothing to take off: the
    // retry has the totals that the recording reports.
    const plain = await retrier.retry(failed.id, "step")
    await executor.idle()
    const reported = await mustGet(plain.id)
    expect(reported.costUsd).toBeGreaterThan(0.0001)

    // As for a failed run that waited for an approval: the session saved a
    // result, and a fork goes on from its totals.
    const base = {
      inputTokens: 2,
      outputTokens: 10,
      cacheReadTokens: 100,
      cacheCreationTokens: 50,
      thinkingTokens: 0,
    }
    await setRunUsage(db, failed.id, { costUsd: 0.0001, tokens: base })
    const queued = await retrier.retry(failed.id, "step")
    await executor.idle()
    const retry = await mustGet(queued.id)
    // cost_usd keeps six places.
    expect(retry.costUsd).toBeCloseTo(reported.costUsd - 0.0001, 6)
    expect(retry.tokens).toEqual({
      inputTokens: reported.tokens.inputTokens - base.inputTokens,
      outputTokens: reported.tokens.outputTokens - base.outputTokens,
      cacheReadTokens: reported.tokens.cacheReadTokens - base.cacheReadTokens,
      cacheCreationTokens:
        reported.tokens.cacheCreationTokens - base.cacheCreationTokens,
      thinkingTokens: reported.tokens.thinkingTokens,
    })

    // A total below the base is a new count, and it stays as it is.
    await setRunUsage(db, failed.id, { costUsd: 1, tokens: base })
    const again = await retrier.retry(failed.id, "step")
    await executor.idle()
    expect((await mustGet(again.id)).costUsd).toBe(reported.costUsd)
    await executor.close()
  })

  test("a retry of a retry takes off the totals of the whole session chain", async () => {
    const { executor, retrier } = setup()
    const failed = await failedRun(executor)
    failOn.note = null
    // The totals that every resume of the fake runner reports.
    const plain = await retrier.retry(failed.id, "step")
    await executor.idle()
    const reported = await mustGet(plain.id)

    const base = {
      inputTokens: 2,
      outputTokens: 10,
      cacheReadTokens: 100,
      cacheCreationTokens: 50,
      thinkingTokens: 0,
    }
    await setRunUsage(db, failed.id, { costUsd: 0.0001, tokens: base })
    // A first fork of the session that fails again. The session now has the
    // reported totals, and the fork stores its part of them.
    failOn.note = "groceries"
    const first = await retrier.retry(failed.id, "step")
    await executor.idle()
    expect((await mustGet(first.id)).state).toBe("failed")
    await setRunUsage(db, first.id, {
      costUsd: reported.costUsd - 0.0001,
      tokens: {
        ...reported.tokens,
        inputTokens: reported.tokens.inputTokens - base.inputTokens,
        outputTokens: reported.tokens.outputTokens - base.outputTokens,
        cacheReadTokens: reported.tokens.cacheReadTokens - base.cacheReadTokens,
        cacheCreationTokens:
          reported.tokens.cacheCreationTokens - base.cacheCreationTokens,
      },
    })

    // The second fork goes on from the whole session of the first fork. The
    // fake reports the same totals again, so this fork spent nothing.
    failOn.note = null
    const second = await retrier.retry(first.id, "step")
    await executor.idle()
    const secondRun = await mustGet(second.id)
    expect(secondRun.state).toBe("succeeded")
    expect(secondRun.costUsd).toBeCloseTo(0, 6)
    expect(secondRun.tokens.outputTokens).toBe(0)
    await executor.close()
  })

  test("a retry twice gives two runs with their own sessions", async () => {
    const { executor, retrier } = setup()
    const failed = await failedRun(executor)
    const before = await snapshot(failed.id)
    failOn.note = null
    const first = await retrier.retry(failed.id, "step")
    const second = await retrier.retry(failed.id, "step")
    await executor.idle()
    const runs = await Promise.all([mustGet(first.id), mustGet(second.id)])
    expect(runs.map((run) => run.state)).toEqual(["succeeded", "succeeded"])
    expect(second.number).toBe(first.number + 1)
    const sessions = new Set(runs.map((run) => run.sessionId))
    expect(sessions.size).toBe(2)
    expect(sessions.has(failed.sessionId)).toBe(false)
    expect(await snapshot(failed.id)).toEqual(before)
    expect(await listRetries(db, failed.id)).toEqual([
      { id: first.id, number: first.number, state: "succeeded" },
      { id: second.id, number: second.number, state: "succeeded" },
    ])
    await executor.close()
  })

  test("waits in the queue for a slot", async () => {
    const { executor, retrier } = setup({ liveRunLimit: 1, delayMs: 5 })
    const failed = await failedRun(executor)
    failOn.note = null
    const blocker = await executor.submit({
      agentId: "failing-tool",
      trigger: manual,
    })
    await waitFor(() => executor.slots().live === 1, "a live run")
    const queued = await retrier.retry(failed.id, "step")
    expect(executor.slots()).toEqual({ live: 1, queued: 1 })
    expect((await mustGet(queued.id)).state).toBe("queued")
    await executor.idle()
    expect((await mustGet(blocker.id)).state).toBe("succeeded")
    expect((await mustGet(queued.id)).state).toBe("succeeded")
    await executor.close()
  })

  test("a queued fork still forks after a restart", async () => {
    const first = setup({ liveRunLimit: 1, delayMs: 5 })
    const failed = await failedRun(first.executor)
    failOn.note = null
    const blocker = await first.executor.submit({
      agentId: "failing-tool",
      trigger: manual,
    })
    await waitFor(() => first.executor.slots().live === 1, "a live run")
    const queued = await first.retrier.retry(failed.id, "step")
    // The service stops before the retry gets a slot.
    expect(first.executor.dequeue(queued.id)).toBe(true)
    await createCanceller({ db, executor: first.executor }).cancel(blocker.id)
    await first.executor.close()
    expect((await mustGet(queued.id)).state).toBe("queued")

    const second = setup()
    const report = await second.executor.recover()
    expect(report.requeued).toEqual([queued.id])
    await second.executor.idle()
    const retry = await mustGet(queued.id)
    expect(retry.state).toBe("succeeded")
    expect(retry.sessionId).not.toBe(failed.sessionId)
    const starts = stepStarts(await readEventsAfter(db, retry.id, 0))
    expect(starts.filter((start) => start.reused)).toHaveLength(3)
    expect(starts[3]).toEqual({ step: 4, kind: "tool", reused: false })
    await second.executor.close()
  })
})

describe("retry from the start", () => {
  test("starts a new session with the same input", async () => {
    const { executor, retrier } = setup()
    const failed = await failedRun(executor)
    const before = await snapshot(failed.id)
    failOn.note = null
    const queued = await retrier.retry(failed.id, "start")
    expect(queued.trigger).toEqual({
      kind: "retry",
      detail: {
        from: "start",
        retryOfNumber: failed.number,
        step: null,
        reusedSteps: [],
      },
    })
    expect(queued.retryOf).toBe(failed.id)
    expect(queued.input).toEqual(failed.input)
    expect(queued.sessionId).toBeNull()
    await executor.idle()

    const retry = await mustGet(queued.id)
    expect(retry.state).toBe("succeeded")
    const events = await readEventsAfter(db, retry.id, 0)
    // A start, not a resume: the stream begins at step 1 with no reuse.
    expect(events[0]).toMatchObject({ type: "run.start", resumed: false })
    const starts = stepStarts(events)
    expect(starts[0]).toEqual({ step: 1, kind: "thinking", reused: false })
    expect(starts.some((start) => start.reused)).toBe(false)
    expect(await snapshot(failed.id)).toEqual(before)
    await executor.close()
  })
})

describe("what cannot be retried", () => {
  async function reasonOf(work: Promise<unknown>): Promise<string> {
    try {
      await work
    } catch (error) {
      if (error instanceof RetryError) return error.reason
      throw error
    }
    return "no error"
  }

  test("an unknown run is not found", async () => {
    const { executor, retrier } = setup()
    expect(
      await reasonOf(
        retrier.retry("00000000-0000-4000-8000-000000000000", "step")
      )
    ).toBe("not_found")
    await executor.close()
  })

  test("a running run is a conflict, and nothing is created", async () => {
    const { executor, retrier } = setup({ delayMs: 20 })
    const run = await executor.submit({
      agentId: "failing-tool",
      trigger: manual,
    })
    await waitFor(
      async () => (await mustGet(run.id)).state === "running",
      "a running run"
    )
    expect(await reasonOf(retrier.retry(run.id, "step"))).toBe("conflict")
    expect(await reasonOf(retrier.retry(run.id, "start"))).toBe("conflict")
    expect(await listRetries(db, run.id)).toEqual([])
    await createCanceller({ db, executor }).cancel(run.id)
    await executor.close()
  })

  test("a cancelled run and a run that succeeded are conflicts", async () => {
    const { executor, retrier } = setup({ delayMs: 20 })
    const cancelled = await executor.submit({
      agentId: "failing-tool",
      trigger: manual,
    })
    await waitFor(() => executor.slots().live === 1, "a live run")
    await createCanceller({ db, executor }).cancel(cancelled.id)
    expect(await reasonOf(retrier.retry(cancelled.id, "start"))).toBe(
      "conflict"
    )

    failOn.note = null
    const { executor: quick, retrier: quickRetrier } = setup()
    const done = await quick.submit({
      agentId: "failing-tool",
      trigger: manual,
    })
    await quick.idle()
    expect((await mustGet(done.id)).state).toBe("succeeded")
    expect(await reasonOf(quickRetrier.retry(done.id, "start"))).toBe(
      "conflict"
    )
    await executor.close()
    await quick.close()
  })

  test("a retry from the step needs a failed step and a session", async () => {
    const { executor, retrier } = setup()
    const failed = await failedRun(executor)
    await db.query("UPDATE runs SET failed_step = NULL WHERE id = $1", [
      failed.id,
    ])
    expect(await reasonOf(retrier.retry(failed.id, "step"))).toBe("conflict")
    // From the start needs neither.
    failOn.note = null
    expect((await retrier.retry(failed.id, "start")).retryOf).toBe(failed.id)
    await executor.idle()
    await executor.close()
  })
})

describe("the retry route", () => {
  let server: HttpServer
  let executor: Executor
  let base: string

  beforeAll(() => {
    executor = setup().executor
    server = startServer({
      config,
      deps: { registry, db, executor },
      staticDir: "/nonexistent",
      port: 0,
    })
    base = `http://127.0.0.1:${server.port}`
  })

  afterAll(async () => {
    await executor.close()
    await server.stop()
  })

  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: {
        host: new URL(origin).host,
        origin,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    })
  const get = (path: string) =>
    fetch(`${base}${path}`, { headers: { host: new URL(origin).host } })

  test("creates the retry with 201, and both runs link to each other", async () => {
    const failed = await failedRun(executor)
    failOn.note = null
    const response = await post(`/api/runs/${failed.id}/retry`, {
      from: "step",
    })
    expect(response.status).toBe(201)
    const { run } = (await response.json()) as RetryRunResponse
    expect(run.retryOf).toBe(failed.id)
    expect(run.trigger).toEqual({
      kind: "retry",
      detail: {
        from: "step",
        retryOfNumber: failed.number,
        step: 4,
        reusedSteps: [1, 2, 3],
      },
    })
    await executor.idle()

    const failedDetail = (await (
      await get(`/api/runs/${failed.id}`)
    ).json()) as RunDetailResponse
    expect(failedDetail.retries).toEqual([
      { id: run.id, number: run.number, state: "succeeded" },
    ])
    const retryDetail = (await (
      await get(`/api/runs/${run.id}`)
    ).json()) as RunDetailResponse
    expect(retryDetail.run.retryOf).toBe(failed.id)
    expect(retryDetail.retries).toEqual([])
  })

  test("answers 409 for a run that did not fail and 404 for no run", async () => {
    const failed = await failedRun(executor)
    failOn.note = null
    const { run } = (await (
      await post(`/api/runs/${failed.id}/retry`, { from: "start" })
    ).json()) as RetryRunResponse
    await executor.idle()
    const conflict = await post(`/api/runs/${run.id}/retry`, { from: "start" })
    expect(conflict.status).toBe(409)
    expect(((await conflict.json()) as ApiError).error.code).toBe("conflict")
    expect(
      (
        await post("/api/runs/00000000-0000-4000-8000-000000000000/retry", {
          from: "step",
        })
      ).status
    ).toBe(404)
    expect(
      (await post("/api/runs/not-an-id/retry", { from: "step" })).status
    ).toBe(404)
  })

  test("answers 400 for a body without a valid mode", async () => {
    const failed = await failedRun(executor)
    expect((await post(`/api/runs/${failed.id}/retry`, {})).status).toBe(400)
    expect(
      (await post(`/api/runs/${failed.id}/retry`, { from: "middle" })).status
    ).toBe(400)
    expect(
      (
        await post(`/api/runs/${failed.id}/retry`, {
          from: "step",
          extra: true,
        })
      ).status
    ).toBe(400)
    expect(await listRetries(db, failed.id)).toEqual([])
  })
})
