// The title of a thread (needs-you sidebar, issue 05). A thread starts with
// the template title of its first run. A model call writes a title from the
// task, and later from the task and the result. A rename by the owner locks
// the title, and only "Generate a new title" writes over it.

import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm"

import { run, type Db } from "./pool"
import { runs, threads, titleCalls } from "./schema"

import type { RunPool } from "./runs"

export type TitleSource = "template" | "task" | "result" | "owner"

/** A source that a model call writes. */
export type CallSource = Extract<TitleSource, "task" | "result">

/**
 * The title that a thread shows: its own title, else the template title of
 * its first run. `root` is the first run of the thread, and the query must
 * join `threads` on its chain.
 */
export function threadTitleOf(root: { title: SQLWrapper }): SQL<string> {
  return sql<string>`coalesce(${threads.title}, ${root.title})`
}

/** What a title call reads of a thread. Null when no thread has the chain. */
export type TitleSubject = {
  chain: string
  agentId: string
  pool: RunPool
  /** The input of the first run: the task. */
  input: unknown
  title: string
  source: TitleSource
  /** The result of the newest run that ended, as a title reads it. */
  result: string
  /**
   * The input of the newest run that ended, when it is a follow-up. Null
   * when that run is the first run, or none ended.
   */
  followUp: unknown
}

/** The result of an ended run for a title: its sentence or its failure. */
export function resultText(run: {
  state: string
  resultSentence: string | null
  failureMessage: string | null
}): string {
  if (run.resultSentence !== null) return run.resultSentence
  if (run.state === "failed") {
    return `The run failed: ${run.failureMessage ?? "no reason"}`
  }
  return ""
}

export async function readTitleSubject(
  db: Db,
  chain: string,
): Promise<TitleSubject | null> {
  const [row] = await run(
    db.orm
      .select({
        chain: runs.id,
        agentId: runs.agentId,
        pool: runs.pool,
        input: runs.input,
        title: threadTitleOf(runs),
        source: sql<TitleSource>`coalesce(${threads.titleSource}, 'template')`,
      })
      .from(runs)
      .leftJoin(threads, eq(threads.chain, runs.id))
      .where(and(eq(runs.id, chain), eq(runs.chain, chain))),
  )
  if (row === undefined) return null
  const [ended] = await run(
    db.orm
      .select({
        id: runs.id,
        input: runs.input,
        state: runs.state,
        resultSentence: runs.resultSentence,
        failureMessage: runs.failureMessage,
      })
      .from(runs)
      .where(and(eq(runs.chain, chain), isNotNull(runs.endedAt)))
      .orderBy(desc(runs.createdAt), desc(runs.number))
      .limit(1),
  )
  return {
    ...row,
    pool: row.pool as RunPool,
    result: ended === undefined ? "" : resultText(ended),
    followUp:
      ended === undefined || ended.id === chain ? null : (ended.input ?? null),
  }
}

/**
 * Writes a title from a model call. `startedAt` is the start of the call: a
 * title written by a call or a rename that started later stays. An owner
 * title stays too, unless `force` (Generate a new title) removes the lock.
 * True when the title was written.
 */
export async function writeCallTitle(
  db: Db,
  input: {
    chain: string
    title: string
    source: CallSource
    startedAt: Date
    force: boolean
  },
): Promise<boolean> {
  const unlocked = input.force
    ? sql`TRUE`
    : sql`${threads.titleSource} <> 'owner'`
  const rows = await run(
    db.orm
      .insert(threads)
      .values({
        chain: input.chain,
        title: input.title,
        titleSource: input.source,
        titleAt: input.startedAt,
      })
      .onConflictDoUpdate({
        target: threads.chain,
        set: {
          title: sql`excluded.title`,
          titleSource: sql`excluded.title_source`,
          titleAt: sql`excluded.title_at`,
        },
        setWhere: sql`${unlocked} AND (${threads.titleAt} IS NULL OR ${threads.titleAt} <= excluded.title_at)`,
      })
      .returning({ chain: threads.chain }),
  )
  return rows.length > 0
}

/**
 * The owner names the thread. The title is locked: a model call skips it.
 * False when no thread has the chain.
 */
export async function renameThread(
  db: Db,
  chain: string,
  title: string,
  at: Date = new Date(),
): Promise<boolean> {
  const [found] = await run(
    db.orm
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.id, chain), eq(runs.chain, chain))),
  )
  if (found === undefined) return false
  await run(
    db.orm
      .insert(threads)
      .values({ chain, title, titleSource: "owner", titleAt: at })
      .onConflictDoUpdate({
        target: threads.chain,
        set: { title, titleSource: "owner", titleAt: at },
      }),
  )
  return true
}

/**
 * The titles that threads hold of their own, by chain. A chain with no own
 * title is not in the map: it shows the template title of its first run.
 */
export async function threadTitles(
  db: Db,
  chains: readonly string[],
): Promise<Map<string, string>> {
  if (chains.length === 0) return new Map()
  const rows = await run(
    db.orm
      .select({ chain: threads.chain, title: threads.title })
      .from(threads)
      .where(
        and(inArray(threads.chain, [...chains]), isNotNull(threads.title)),
      ),
  )
  return new Map(
    rows.flatMap((row) => (row.title === null ? [] : [[row.chain, row.title]])),
  )
}

/** One title call, for the budget of the agent. */
export async function insertTitleCall(
  db: Db,
  call: {
    chain: string
    agentId: string
    pool: RunPool
    model: string
    ok: boolean
    usd: number
    durationMs: number
  },
): Promise<void> {
  await run(
    db.orm
      .insert(titleCalls)
      .values({ ...call, durationMs: Math.round(call.durationMs) }),
  )
}
