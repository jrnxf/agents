import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { InvalidRunMoveError } from "../runs/lifecycle"
import type { ResultEvent, StoredEvent } from "../runtime/events"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../../tests/support/postgres"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import {
  RunNotFoundError,
  RunNotInStateError,
  addStepMetrics,
  appendEvents,
  appendServiceEvents,
  createRun,
  getRun,
  getRunWithSteps,
  listRuns,
  listLiveRuns,
  listRunsInState,
  moveRun,
  readEventsAfter,
  readPendingNotes,
  setRunSession,
  setRunUsage,
  storeRunResult,
  upsertStep,
  type NewRun,
} from "./runs"

let postgres: TestPostgres
let db: Db
let agentCounter = 0

// Each test uses its own agent id, so the numbers start at 1 in each test.
function freshAgent(): string {
  agentCounter += 1
  return `agent-${agentCounter}`
}

function newRun(agentId: string, extra: Partial<NewRun> = {}): NewRun {
  return {
    agentId,
    trigger: { kind: "manual" },
    input: { topic: "feeds" },
    title: "Morning digest",
    pool: "api",
    ...extra,
  }
}

function event(seq: number, extra: Record<string, unknown> = {}): StoredEvent {
  return {
    type: "step.start",
    step: seq,
    kind: "text",
    seq,
    ...extra,
  } as StoredEvent
}

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db.close()
  await postgres.stop()
})

describe("createRun", () => {
  test("starts queued and counts up for each agent", async () => {
    const a = freshAgent()
    const b = freshAgent()
    const first = await createRun(db, newRun(a))
    const second = await createRun(db, newRun(a))
    const other = await createRun(db, newRun(b))
    expect(first.state).toBe("queued")
    expect([first.number, second.number, other.number]).toEqual([1, 2, 1])
    expect(first.id).not.toBe(second.id)
  })

  test("gives every parallel insert of one agent its own number", async () => {
    const agent = freshAgent()
    const runs = await Promise.all(
      Array.from({ length: 25 }, () => createRun(db, newRun(agent)))
    )
    const numbers = runs.map((run) => run.number).sort((a, b) => a - b)
    expect(numbers).toEqual(Array.from({ length: 25 }, (_, i) => i + 1))
  })

  test("keeps the trigger, the input, the title and the pool", async () => {
    const agent = freshAgent()
    const original = await createRun(db, newRun(agent, { pool: "plan" }))
    const retry = await createRun(
      db,
      newRun(agent, {
        trigger: { kind: "retry", detail: { from: "failed-step" } },
        input: { text: "a\u0000b" },
        retryOf: original.id,
      })
    )
    const read = await getRun(db, retry.id)
    expect(read?.trigger).toEqual({
      kind: "retry",
      detail: { from: "failed-step" },
    })
    expect(read?.input).toEqual({ text: "a\u0000b" })
    expect(read?.retryOf).toBe(original.id)
    expect(read?.title).toBe("Morning digest")
    expect((await getRun(db, original.id))?.pool).toBe("plan")
  })

  test("rejects an unknown trigger kind", async () => {
    await expect(
      createRun(
        db,
        newRun(freshAgent(), {
          trigger: { kind: "email" } as unknown as NewRun["trigger"],
        })
      )
    ).rejects.toThrow()
  })

  test("a failed insert does not use up a number", async () => {
    const agent = freshAgent()
    await createRun(db, newRun(agent))
    await expect(
      createRun(db, newRun(agent, { pool: "bad" as "api" }))
    ).rejects.toThrow()
    const next = await createRun(db, newRun(agent))
    expect(next.number).toBe(2)
  })
})

describe("moveRun", () => {
  test("walks the moves of a run and sets the times", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    expect(run.startedAt).toBeNull()
    const running = await moveRun(db, run.id, "running")
    expect(running.state).toBe("running")
    expect(running.startedAt).not.toBeNull()
    expect(running.endedAt).toBeNull()
    const waiting = await moveRun(db, run.id, "waiting")
    expect(waiting.state).toBe("waiting")
    const again = await moveRun(db, run.id, "running")
    expect(again.startedAt?.getTime()).toBe(running.startedAt?.getTime())
    const done = await moveRun(db, run.id, "succeeded")
    expect(done.state).toBe("succeeded")
    expect(done.endedAt).not.toBeNull()
  })

  test("throws on a move that is not allowed and leaves the row alone", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await expect(moveRun(db, run.id, "succeeded")).rejects.toThrow(
      InvalidRunMoveError
    )
    expect((await getRun(db, run.id))?.state).toBe("queued")
    await moveRun(db, run.id, "cancelled")
    await expect(moveRun(db, run.id, "running")).rejects.toThrow(
      InvalidRunMoveError
    )
  })

  test("stores the failed step and the message", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await moveRun(db, run.id, "running")
    const failed = await moveRun(db, run.id, "failed", {
      failure: { message: "The tool timed out.", step: 4 },
    })
    expect(failed.failedStep).toBe(4)
    expect(failed.failureMessage).toBe("The tool timed out.")
    expect(failed.resultSentence).toBe("The tool timed out.")
  })

  test("keeps a result sentence that is already there", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await moveRun(db, run.id, "running")
    await storeRunResult(db, run.id, {
      structuredOutput: { sentence: "Half done" },
      text: null,
    })
    const failed = await moveRun(db, run.id, "failed", {
      failure: { message: "Then it broke.", step: null },
    })
    expect(failed.resultSentence).toBe("Half done")
    expect(failed.failedStep).toBeNull()
  })

  test("a move to failed without a failure throws", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await moveRun(db, run.id, "running")
    await expect(moveRun(db, run.id, "failed")).rejects.toThrow(
      InvalidRunMoveError
    )
    expect((await getRun(db, run.id))?.state).toBe("running")
  })

  test("an unknown run throws RunNotFoundError", async () => {
    await expect(
      moveRun(db, "00000000-0000-4000-8000-000000000000", "running")
    ).rejects.toThrow(RunNotFoundError)
  })

  test("of two writers, one moves the run and the other throws", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await moveRun(db, run.id, "running")
    const results = await Promise.allSettled([
      moveRun(db, run.id, "succeeded"),
      moveRun(db, run.id, "cancelled"),
      moveRun(db, run.id, "waiting"),
    ])
    const fulfilled = results.filter((r) => r.status === "fulfilled")
    expect(fulfilled).toHaveLength(1)
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(InvalidRunMoveError)
      }
    }
    const winner = fulfilled[0]
    const final = await getRun(db, run.id)
    expect(winner?.status === "fulfilled" ? winner.value.state : null).toBe(
      final?.state ?? null
    )
  })
})

describe("storeRunResult", () => {
  test("stores the sentence and the fold label of structured output", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    const derived = await storeRunResult(db, run.id, {
      structuredOutput: {
        sentence: "Digest sent, 4 items",
        foldLabel: "digest sent",
      },
      text: "Sent.",
    })
    expect(derived.source).toBe("structured")
    const read = await getRun(db, run.id)
    expect(read?.resultSentence).toBe("Digest sent, 4 items")
    expect(read?.foldLabel).toBe("digest sent")
  })

  test("with output that does not parse, it shows the text", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await storeRunResult(db, run.id, {
      structuredOutput: { sentence: 12 },
      text: "I sent the mail.\nBye.",
    })
    const read = await getRun(db, run.id)
    expect(read?.resultSentence).toBe("I sent the mail.")
    expect(read?.foldLabel).toBeNull()
  })

  test("a later result replaces the earlier one", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await storeRunResult(db, run.id, { structuredOutput: null, text: "First" })
    await storeRunResult(db, run.id, { structuredOutput: null, text: "Second" })
    expect((await getRun(db, run.id))?.resultSentence).toBe("Second")
  })

  test("with nothing to show it keeps the column empty", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await storeRunResult(db, run.id, { structuredOutput: null, text: null })
    expect((await getRun(db, run.id))?.resultSentence).toBeNull()
  })
})

describe("session, usage and steps", () => {
  test("saves the session id and the mapper state", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await setRunSession(db, run.id, {
      sessionId: "session-1",
      mapperState: { nextStep: 3, text: "a\u0000b\ud800" },
    })
    const read = await getRun(db, run.id)
    expect(read?.sessionId).toBe("session-1")
    expect(read?.mapperState).toEqual({ nextStep: 3, text: "a\u0000b\ud800" })
  })

  test("saves cost and tokens, and starts at zero", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    expect(run.costUsd).toBe(0)
    expect(run.tokens.inputTokens).toBe(0)
    await setRunUsage(db, run.id, {
      costUsd: 0.0123,
      tokens: {
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 3,
        cacheCreationTokens: 4,
        thinkingTokens: 5,
      },
    })
    const read = await getRun(db, run.id)
    expect(read?.costUsd).toBeCloseTo(0.0123, 6)
    expect(read?.tokens).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 3,
      cacheCreationTokens: 4,
      thinkingTokens: 5,
    })
  })

  test("writes a step, then updates it with the fields that arrive later", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await upsertStep(db, run.id, {
      step: 1,
      kind: "tool",
      status: "running",
      toolName: "feeds.fetch",
      toolUseId: "toolu_1",
    })
    await upsertStep(db, run.id, {
      step: 1,
      kind: "tool",
      status: "done",
      durationMs: 420,
      costUsd: 0.002,
      tokens: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        thinkingTokens: 0,
      },
    })
    await upsertStep(db, run.id, { step: 2, kind: "text", status: "done" })
    const read = await getRunWithSteps(db, run.id)
    expect(read?.steps.map((step) => step.step)).toEqual([1, 2])
    expect(read?.steps[0]).toMatchObject({
      step: 1,
      kind: "tool",
      status: "done",
      toolName: "feeds.fetch",
      toolUseId: "toolu_1",
      durationMs: 420,
      costUsd: 0.002,
    })
    expect(read?.steps[0]?.tokens?.inputTokens).toBe(10)
    expect(read?.steps[1]?.durationMs).toBeNull()
    expect(read?.steps[1]?.tokens).toBeNull()
  })

  test("getRunWithSteps returns null for an unknown run", async () => {
    expect(
      await getRunWithSteps(db, "00000000-0000-4000-8000-000000000000")
    ).toBeNull()
  })
})

describe("events", () => {
  test("appends in seq order and reads after a seq", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    // The batch arrives out of order. The log must hold it in seq order.
    await appendEvents(db, run.id, [event(3), event(1), event(2)])
    const all = await readEventsAfter(db, run.id, 0)
    expect(all.map((e) => e.seq)).toEqual([1, 2, 3])
    const after = await readEventsAfter(db, run.id, 1)
    expect(after.map((e) => e.seq)).toEqual([2, 3])
    expect(await readEventsAfter(db, run.id, 3)).toEqual([])
  })

  test("a replay does not duplicate an event", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    expect(await appendEvents(db, run.id, [event(1), event(2)])).toBe(2)
    expect(await appendEvents(db, run.id, [event(2), event(3)])).toBe(1)
    expect(await appendEvents(db, run.id, [event(1), event(2), event(3)])).toBe(
      0
    )
    expect((await readEventsAfter(db, run.id, 0)).map((e) => e.seq)).toEqual([
      1, 2, 3,
    ])
  })

  test("an empty batch is a no-op", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    expect(await appendEvents(db, run.id, [])).toBe(0)
  })

  test("keeps a NUL escape and a lone surrogate from tool output", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    const output = "before\u0000after \ud83d end \udc00 x"
    await appendEvents(db, run.id, [
      {
        type: "tool.result",
        step: 1,
        toolUseId: "toolu_1",
        isError: false,
        output,
        seq: 1,
      },
    ])
    const [read] = await readEventsAfter(db, run.id, 0)
    expect(read).toMatchObject({ type: "tool.result", seq: 1 })
    expect((read as { output: string }).output).toBe(output)
  })

  test("limits the number of events read", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await appendEvents(
      db,
      run.id,
      [1, 2, 3, 4, 5].map((n) => event(n))
    )
    const page = await readEventsAfter(db, run.id, 1, { limit: 2 })
    expect(page.map((e) => e.seq)).toEqual([2, 3])
  })

  test("rejects a seq that is not a positive whole number", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await expect(appendEvents(db, run.id, [event(0)])).rejects.toThrow(/seq/)
    await expect(appendEvents(db, run.id, [event(1.5)])).rejects.toThrow(/seq/)
  })

  test("two events with one seq in one batch throw", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await expect(
      appendEvents(db, run.id, [event(1), event(1, { step: 9 })])
    ).rejects.toThrow(/seq/)
  })

  test("events of a run that does not exist are refused", async () => {
    await expect(
      appendEvents(db, "00000000-0000-4000-8000-000000000000", [event(1)])
    ).rejects.toThrow()
  })
})

describe("appendServiceEvents", () => {
  test("appends after the last event of the log", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await appendEvents(db, run.id, [event(1), event(2)])
    const written = await appendServiceEvents(db, run.id, [
      { type: "steer.drop", id: "steer-01" },
      { type: "steer.drop", id: "steer-02" },
    ])
    expect(written).toEqual([
      { type: "steer.drop", id: "steer-01", seq: 3 },
      { type: "steer.drop", id: "steer-02", seq: 4 },
    ])
    expect((await readEventsAfter(db, run.id, 2)).map((e) => e.seq)).toEqual([
      3, 4,
    ])
  })

  test("follows the saved mapper state, and moves it on for the resume", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await appendEvents(db, run.id, [event(1)])
    // The mapper gave seq numbers that the log does not hold, as a deltas
    // only tail. The next stream starts at nextSeq, so the service must too.
    await setRunSession(db, run.id, {
      sessionId: "00000000-0000-4000-8000-000000000001",
      mapperState: {
        nextSeq: 5,
        nextStep: 2,
        costBaselineUsd: 0,
        waitingTools: [],
      },
    })
    const [note] = await appendServiceEvents(db, run.id, [
      { type: "note", id: "note-01", text: "Use the short form." },
    ])
    expect(note?.seq).toBe(5)
    expect((await getRun(db, run.id))?.mapperState).toEqual({
      nextSeq: 6,
      nextStep: 2,
      costBaselineUsd: 0,
      waitingTools: [],
    })
  })

  test("with a state to check, a run in another state gets nothing", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    const write = appendServiceEvents(
      db,
      run.id,
      [{ type: "note", id: "note-02", text: "Hi." }],
      { inState: "waiting" }
    )
    await expect(write).rejects.toBeInstanceOf(RunNotInStateError)
    expect(await readEventsAfter(db, run.id, 0)).toEqual([])
  })

  test("an unknown run throws RunNotFoundError", async () => {
    await expect(
      appendServiceEvents(db, "00000000-0000-4000-8000-000000000000", [
        { type: "steer.drop", id: "steer-03" },
      ])
    ).rejects.toBeInstanceOf(RunNotFoundError)
  })
})

describe("readPendingNotes", () => {
  test("gives the notes after the last result, in order", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    const result: ResultEvent = {
      type: "result",
      status: "deferred",
      subtype: "success",
      stopReason: null,
      terminalReason: "tool_deferred",
      totalCostUsd: 0,
      costIsEstimate: true,
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        thinkingTokens: 0,
      },
      text: null,
      structuredOutput: null,
      errors: [],
    }
    await appendEvents(db, run.id, [
      { ...result, seq: 1 },
      { type: "note", id: "old", text: "An old note.", seq: 2 },
      { ...result, seq: 3 },
      { type: "note", id: "a", text: "First.", seq: 4 },
      { type: "steer.drop", id: "s", seq: 5 },
      { type: "note", id: "b", text: "Second.", seq: 6 },
    ])
    expect(await readPendingNotes(db, run.id)).toEqual([
      { type: "note", id: "a", text: "First.", seq: 4 },
      { type: "note", id: "b", text: "Second.", seq: 6 },
    ])
  })

  test("a run with no note gives none", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    expect(await readPendingNotes(db, run.id)).toEqual([])
  })
})

describe("listRuns", () => {
  test("lists the newest first, with a limit and a cursor", async () => {
    const agent = freshAgent()
    for (let i = 0; i < 5; i += 1) await createRun(db, newRun(agent))
    await createRun(db, newRun(freshAgent()))

    const first = await listRuns(db, agent, { limit: 2 })
    expect(first.runs.map((run) => run.number)).toEqual([5, 4])
    expect(first.nextCursor).toBe(4)

    const second = await listRuns(db, agent, {
      limit: 2,
      before: first.nextCursor ?? undefined,
    })
    expect(second.runs.map((run) => run.number)).toEqual([3, 2])
    expect(second.nextCursor).toBe(2)

    const last = await listRuns(db, agent, { limit: 2, before: 2 })
    expect(last.runs.map((run) => run.number)).toEqual([1])
    expect(last.nextCursor).toBeNull()
  })

  test("returns no cursor when the page holds the last run", async () => {
    const agent = freshAgent()
    await createRun(db, newRun(agent))
    await createRun(db, newRun(agent))
    const page = await listRuns(db, agent, { limit: 2 })
    expect(page.runs).toHaveLength(2)
    expect(page.nextCursor).toBeNull()
  })

  test("uses a default limit and returns nothing for an unknown agent", async () => {
    expect((await listRuns(db, "no-such-agent")).runs).toEqual([])
  })

  test("refuses a limit outside 1 to 200", async () => {
    await expect(listRuns(db, "a", { limit: 0 })).rejects.toThrow(/limit/)
    await expect(listRuns(db, "a", { limit: 201 })).rejects.toThrow(/limit/)
  })
})

describe("schema", () => {
  test("has the indexes that the cost sums need", async () => {
    const rows = await db.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'runs'"
    )
    const names = rows.map((row) => row.indexname)
    expect(names).toContain("runs_pool_created_idx")
    expect(names).toContain("runs_agent_created_idx")
    expect(names).toContain("runs_pool_ended_idx")
  })

  test("the cost sums of a pool and of an agent can use their indexes", async () => {
    const client = await db.pool.connect()
    try {
      // A small table prefers a scan, so the test forbids it to see which
      // index the planner picks.
      // The number index also starts with agent_id, so the test drops it
      // inside a transaction that it rolls back.
      await client.query("BEGIN")
      await client.query("SET LOCAL enable_seqscan = off")
      await client.query("DROP INDEX runs_agent_number_idx")
      const plan = async (where: string) =>
        (
          await client.query<{ "QUERY PLAN": string }>(
            `EXPLAIN SELECT sum(cost_usd) FROM runs WHERE ${where}`
          )
        ).rows
          .map((row) => row["QUERY PLAN"])
          .join("\n")
      // The sum of a pool counts a run in the period where it ended.
      expect(
        await plan(
          "pool = 'api' AND (ended_at IS NULL OR (ended_at >= now() - interval '30 days' AND ended_at < now()))"
        )
      ).toContain("runs_pool_ended_idx")
      expect(
        await plan("agent_id = 'a' AND created_at >= now() - interval '7 days'")
      ).toContain("runs_agent_created_idx")
    } finally {
      await client.query("ROLLBACK")
      client.release()
    }
  })

  test("deleting a run deletes its steps and events", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await upsertStep(db, run.id, { step: 1, kind: "text", status: "done" })
    await appendEvents(db, run.id, [event(1)])
    await db.query("DELETE FROM runs WHERE id = $1", [run.id])
    const [counts] = await db.query<{ steps: string; events: string }>(
      `SELECT (SELECT count(*) FROM run_steps WHERE run_id = $1) AS steps,
              (SELECT count(*) FROM run_events WHERE run_id = $1) AS events`,
      [run.id]
    )
    expect(counts).toEqual({ steps: "0", events: "0" })
  })
})

describe("addStepMetrics", () => {
  const tokens = {
    inputTokens: 3,
    outputTokens: 5,
    cacheReadTokens: 7,
    cacheCreationTokens: 11,
    thinkingTokens: 2,
  }

  test("adds tokens and cost to a step and keeps its other fields", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    await upsertStep(db, run.id, {
      step: 1,
      kind: "tool",
      status: "done",
      toolName: "demo.read_note",
      durationMs: 40,
    })
    expect(await addStepMetrics(db, run.id, 1, { tokens })).toBe(true)
    expect(await addStepMetrics(db, run.id, 1, { costUsd: 0.0125 })).toBe(true)
    const read = await getRunWithSteps(db, run.id)
    expect(read?.steps[0]).toMatchObject({
      kind: "tool",
      status: "done",
      toolName: "demo.read_note",
      durationMs: 40,
      tokens,
      costUsd: 0.0125,
    })
  })

  test("returns false for a step that does not exist", async () => {
    const run = await createRun(db, newRun(freshAgent()))
    expect(await addStepMetrics(db, run.id, 9, { costUsd: 1 })).toBe(false)
  })
})

describe("listLiveRuns", () => {
  test("returns the queued, running and waiting runs in one list, oldest first", async () => {
    const agent = freshAgent()
    const queued = await createRun(db, newRun(agent))
    const running = await createRun(db, newRun(agent))
    const waiting = await createRun(db, newRun(agent))
    const done = await createRun(db, newRun(agent))
    await moveRun(db, running.id, "running")
    await moveRun(db, waiting.id, "running")
    await moveRun(db, waiting.id, "waiting")
    await moveRun(db, done.id, "running")
    await moveRun(db, done.id, "succeeded")
    const live = (await listLiveRuns(db)).filter((run) => run.agentId === agent)
    expect(live.map((run) => run.id)).toEqual([
      queued.id,
      running.id,
      waiting.id,
    ])
  })
})

describe("listRunsInState", () => {
  test("returns the runs of one state, oldest first", async () => {
    const agent = freshAgent()
    const first = await createRun(db, newRun(agent))
    const second = await createRun(db, newRun(agent))
    const third = await createRun(db, newRun(agent))
    await moveRun(db, second.id, "running")
    const queued = (await listRunsInState(db, "queued")).filter(
      (run) => run.agentId === agent
    )
    expect(queued.map((run) => run.id)).toEqual([first.id, third.id])
    const running = (await listRunsInState(db, "running")).filter(
      (run) => run.agentId === agent
    )
    expect(running.map((run) => run.id)).toEqual([second.id])
  })
})
