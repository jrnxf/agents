// The title calls of the threads (needs-you sidebar, issue 05), with a fake
// model call and a real database.

import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, type RunRecord } from "../db/runs"
import { readTitleSubject, renameThread } from "../db/thread-titles"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { createTitler, type Titler } from "./titles"

import type { RouterCall, RouterReply } from "../model-pick/router"
import type { ExecutorNotice } from "../runs/executor"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

function newThread(): Promise<RunRecord> {
  return createRun(db, {
    agentId: "titled",
    trigger: { kind: "manual" },
    input: { text: "Fix the flaky login test on the settings page" },
    title: "titled run",
    pool: "api",
  })
}

/** A titler that listens to a fake executor, and the emit of its notices. */
function listening(titler: Titler): (notice: ExecutorNotice) => void {
  let listener: ((notice: ExecutorNotice) => void) | undefined
  titler.listen({
    subscribeAll(next) {
      listener = next
      return () => {}
    },
  })
  return (notice) => listener?.(notice)
}

const reply = (title: string): RouterReply => ({
  output: { title },
  usd: 0.001,
  inputTokens: 300,
  outputTokens: 12,
})

// The bug: a generated title replaces the name that the owner typed.
test("a call at the end of a run keeps the owner's name, also when the owner renames during the call, and Generate removes the lock", async () => {
  const thread = await newThread()
  let release: (() => void) | undefined
  const call: RouterCall = async () => {
    // The owner renames while the call works.
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return reply("A generated title")
  }
  const titler = createTitler({ db, call, timeoutMs: 5_000 })
  const emit = listening(titler)

  // The call starts before the rename, so a write guard on the source alone
  // would let it win.
  emit({
    type: "state",
    run: { ...thread, state: "succeeded", resultSentence: "Fixed it." },
  })
  while (release === undefined) await Bun.sleep(5)
  await renameThread(db, thread.chain, "My own name")
  release()
  await titler.idle()
  expect(await readTitleSubject(db, thread.chain)).toMatchObject({
    title: "My own name",
    source: "owner",
  })

  // A later end of a run skips the owner's name with no call.
  let calls = 0
  const counted = createTitler({
    db,
    call: async () => {
      calls += 1
      return reply("Another generated title")
    },
  })
  listening(counted)({
    type: "state",
    run: { ...thread, state: "failed", failureMessage: "It broke." },
  })
  await counted.idle()
  expect(calls).toBe(0)
  expect((await readTitleSubject(db, thread.chain))?.title).toBe("My own name")

  // Generate a new title writes over it and removes the lock.
  expect(await counted.generate(thread.chain)).toBe("Another generated title")
  expect(await readTitleSubject(db, thread.chain)).toMatchObject({
    title: "Another generated title",
    source: "task",
  })
})

// The bug: a title call that fails stops the run.
test("a title call that fails or hangs never throws into the run and keeps the title", async () => {
  for (const [call, hangs] of [
    [
      (async () => {
        throw new Error("the model call ended with error_during_execution")
      }) satisfies RouterCall,
      false,
    ],
    // Never answers: the 15s limit (here 20ms) ends it.
    [(() => new Promise<RouterReply>(() => {})) satisfies RouterCall, true],
  ] as const) {
    const thread = await newThread()
    const lines: string[] = []
    const titler = createTitler({
      db,
      call,
      timeoutMs: 20,
      log: (line) => lines.push(line),
    })
    const emit = listening(titler)
    // The executor sends its notices in its own path: the emit must return
    // at once, with no throw, at the start and at the end of the run.
    expect(() => emit({ type: "state", run: thread })).not.toThrow()
    expect(() =>
      emit({
        type: "state",
        run: { ...thread, state: "succeeded", resultSentence: "Done." },
      }),
    ).not.toThrow()
    await titler.idle()
    expect(await readTitleSubject(db, thread.chain)).toMatchObject({
      title: "titled run",
      source: "template",
    })
    expect(lines).toHaveLength(2)
    // Each failed call still counts in the budget of the agent.
    const [stored] = await db.query<{ calls: number; usd: number }>(
      "SELECT count(*)::int AS calls, sum(usd)::float8 AS usd FROM title_calls WHERE chain = $1 AND NOT ok",
      [thread.chain],
    )
    expect(stored?.calls).toBe(2)
    // Bug: a call that times out spent, but counts $0 in the budget.
    if (hangs) expect(stored?.usd).toBeGreaterThan(0)
  }
})
