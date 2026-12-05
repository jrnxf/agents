// The queries of runs, steps and the event log (spec 5.3, 5.4). The state
// machine is in platform/runs/lifecycle.ts. The functions here call it, so no
// caller moves a run in a way that spec 5.3 forbids.

import type { PoolClient, QueryResultRow } from "pg"
import type { z } from "zod"

import type { AgentResult } from "../define"
import {
  deriveResult,
  isRunState,
  isTerminalState,
  transition,
  type DerivedResult,
  type FailureKind,
  type MoveDetail,
  type RunState,
} from "../runs/lifecycle"
import type {
  ApprovalEvent,
  ApprovalUpdateEvent,
  Json,
  ModelSpendEvent,
  NoteEvent,
  RunCancelEvent,
  StepKind,
  StepStatus,
  SteerDropEvent,
  StoredEvent,
  TokenCounts,
} from "../runtime/events"
import type { Db } from "./pool"

export type TriggerKind = "schedule" | "webhook" | "manual" | "retry" | "ticket"
export type RunTrigger = { kind: TriggerKind; detail?: Json }
export type RunPool = "plan" | "api"

export type NewRun = {
  agentId: string
  trigger: RunTrigger
  input?: Json
  title: string
  pool: RunPool
  /** Runs of one agent with the same key do not run at one time (M2 5.3). */
  groupKey?: string
  /** The failed run that a retry follows (spec 5.8). */
  retryOf?: string
  /** A retry from the failed step: what the new run starts with. */
  fork?: RunFork
  /** The ticket of a ticket run. Only the claim code of the service sets it. */
  ticket?: RunTicket
}

/**
 * The ticket of a ticket run (ticket loop spec 5.3): the issue and the attempt
 * of its claim. `pr.open` names its branch after them (M4 6.7). It is never a
 * tool input, so the model cannot choose it.
 */
export type RunTicket = { issue: number; attempt: number }

/**
 * The start of a run that forks the session of a failed run (spec 5.8). The
 * run is stored with these, so a fork that waits in the queue still forks
 * after a restart.
 */
export type RunFork = {
  /** The failed session. The fork gets a new id when it starts. */
  sessionId: string
  /** The MapperState the fork goes on from. */
  mapperState: Json
  /** The copied events of the reused steps, with seq 1 to n. */
  events: StoredEvent[]
  /** The rows of the reused steps. */
  steps: StepWrite[]
}

export type RetryLink = { id: string; number: number; state: RunState }

export type RunRecord = {
  id: string
  agentId: string
  number: number
  state: RunState
  trigger: { kind: TriggerKind; detail: Json | null }
  retryOf: string | null
  input: Json | null
  title: string
  pool: RunPool
  groupKey: string | null
  ticket: RunTicket | null
  resultSentence: string | null
  foldLabel: string | null
  /** As stored. The API checks it again before it sends it. */
  resultUrl: string | null
  failedStep: number | null
  failureMessage: string | null
  /** Null for a run that is not failed, or that failed before the kind was kept. */
  failureKind: FailureKind | null
  /** The error of the SDK when the message is the last text of the model. */
  failureDetail: string | null
  sessionId: string | null
  /** The saved MapperState of the runner. This module does not read it. */
  mapperState: Json | null
  costUsd: number
  tokens: TokenCounts
  createdAt: Date
  startedAt: Date | null
  endedAt: Date | null
}

export type StepWrite = {
  step: number
  kind: StepKind
  status: StepStatus | "running"
  toolName?: string
  toolUseId?: string
  /** The Agent call of a step of a subagent (M4 8, E6). */
  parentToolUseId?: string
  durationMs?: number
  tokens?: TokenCounts
  costUsd?: number
}

export type StepRecord = {
  step: number
  kind: StepKind
  status: StepStatus | "running"
  toolName: string | null
  toolUseId: string | null
  /** The Agent call of a step of a subagent (M4 8, E6). */
  parentToolUseId: string | null
  durationMs: number | null
  tokens: TokenCounts | null
  costUsd: number | null
}

export class RunNotFoundError extends Error {
  constructor(runId: string) {
    super(`The run ${runId} does not exist.`)
    this.name = "RunNotFoundError"
  }
}

export class RunNotInStateError extends Error {
  readonly state: RunState

  constructor(runId: string, state: RunState, wanted: RunState) {
    super(`The run ${runId} is ${state}, not ${wanted}.`)
    this.name = "RunNotInStateError"
    this.state = state
  }
}

type RunRow = {
  id: string
  agent_id: string
  number: number
  state: string
  trigger_kind: TriggerKind
  trigger_detail: Json | null
  retry_of: string | null
  input: Json | null
  title: string
  pool: RunPool
  group_key: string | null
  ticket_issue: number | null
  ticket_attempt: number | null
  result_sentence: string | null
  fold_label: string | null
  result_url: string | null
  failed_step: number | null
  failure_message: string | null
  failure_kind: FailureKind | null
  failure_detail: string | null
  session_id: string | null
  mapper_state: Json | null
  cost_usd: string
  input_tokens: string
  output_tokens: string
  cache_read_tokens: string
  cache_creation_tokens: string
  thinking_tokens: string
  created_at: Date
  started_at: Date | null
  ended_at: Date | null
}

function toRun(row: RunRow): RunRecord {
  if (!isRunState(row.state)) {
    throw new Error(`The run ${row.id} has an unknown state "${row.state}".`)
  }
  return {
    id: row.id,
    agentId: row.agent_id,
    number: row.number,
    state: row.state,
    trigger: { kind: row.trigger_kind, detail: row.trigger_detail },
    retryOf: row.retry_of,
    input: row.input,
    title: row.title,
    pool: row.pool,
    groupKey: row.group_key,
    ticket:
      row.ticket_issue === null || row.ticket_attempt === null
        ? null
        : { issue: row.ticket_issue, attempt: row.ticket_attempt },
    resultSentence: row.result_sentence,
    foldLabel: row.fold_label,
    resultUrl: row.result_url,
    failedStep: row.failed_step,
    failureMessage: row.failure_message,
    failureKind: row.failure_kind,
    failureDetail: row.failure_detail,
    sessionId: row.session_id,
    mapperState: row.mapper_state,
    costUsd: Number(row.cost_usd),
    tokens: {
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      cacheReadTokens: Number(row.cache_read_tokens),
      cacheCreationTokens: Number(row.cache_creation_tokens),
      thinkingTokens: Number(row.thinking_tokens),
    },
    createdAt: row.created_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  }
}

type StepRow = {
  step: number
  kind: StepKind
  status: StepStatus | "running"
  tool_name: string | null
  tool_use_id: string | null
  parent_tool_use_id: string | null
  duration_ms: number | null
  input_tokens: string | null
  output_tokens: string | null
  cache_read_tokens: string | null
  cache_creation_tokens: string | null
  thinking_tokens: string | null
  cost_usd: string | null
}

function toStep(row: StepRow): StepRecord {
  const hasTokens = row.input_tokens !== null
  return {
    step: row.step,
    kind: row.kind,
    status: row.status,
    toolName: row.tool_name,
    toolUseId: row.tool_use_id,
    parentToolUseId: row.parent_tool_use_id,
    durationMs: row.duration_ms,
    tokens: hasTokens
      ? {
          inputTokens: Number(row.input_tokens),
          outputTokens: Number(row.output_tokens),
          cacheReadTokens: Number(row.cache_read_tokens),
          cacheCreationTokens: Number(row.cache_creation_tokens),
          thinkingTokens: Number(row.thinking_tokens),
        }
      : null,
    costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
  }
}

// A Json value goes in as text with a ::json cast. The driver would turn a
// string value into a JSON string on its own, which is not what is meant.
function jsonText(value: Json | undefined | null): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value)
}

/** Runs `work` in one transaction on one client of the pool. */
export async function inTransaction<T>(
  db: Db,
  work: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await db.pool.connect()
  try {
    await client.query("BEGIN")
    const result = await work(client)
    await client.query("COMMIT")
    return result
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/** Runs one statement on a client of a transaction and returns the rows. */
type Query = Db["query"]

function queryOf(client: PoolClient): Query {
  return async <Row extends QueryResultRow>(text: string, values?: unknown[]) =>
    (await client.query<Row>(text, values)).rows
}

/**
 * Creates a queued run with the next number of its agent. A run with a fork
 * gets its session, its mapper state, the copied events and the step rows
 * in the same transaction, so no reader sees a fork without its steps.
 */
export async function createRun(db: Db, run: NewRun): Promise<RunRecord> {
  return inTransaction(db, (client) => createRunIn(client, run))
}

/**
 * `createRun` in the open transaction of the caller. The run commits or rolls
 * back with the other writes of that transaction, as the claim of a ticket
 * needs (ticket loop spec 5.3). The caller must call it after `BEGIN`.
 */
export async function createRunIn(
  client: PoolClient,
  run: NewRun
): Promise<RunRecord> {
  // The upsert takes a row lock until the commit, so two creates for one
  // agent run one after the other. A rollback gives the number back.
  const counter = await client.query<{ last_number: number }>(
    `INSERT INTO agent_run_counters (agent_id, last_number)
     VALUES ($1, 1)
     ON CONFLICT (agent_id)
     DO UPDATE SET last_number = agent_run_counters.last_number + 1
     RETURNING last_number`,
    [run.agentId]
  )
  const number = counter.rows[0]?.last_number
  const { rows } = await client.query<RunRow>(
    `INSERT INTO runs
       (agent_id, number, trigger_kind, trigger_detail, retry_of, input,
        title, pool, session_id, mapper_state, group_key, ticket_issue,
        ticket_attempt)
     VALUES ($1, $2, $3, $4::json, $5, $6::json, $7, $8, $9, $10::json, $11,
             $12, $13)
     RETURNING *`,
    [
      run.agentId,
      number,
      run.trigger.kind,
      jsonText(run.trigger.detail),
      run.retryOf ?? null,
      jsonText(run.input),
      run.title,
      run.pool,
      run.fork?.sessionId ?? null,
      jsonText(run.fork?.mapperState),
      run.groupKey ?? null,
      run.ticket?.issue ?? null,
      run.ticket?.attempt ?? null,
    ]
  )
  const row = rows[0]
  if (!row) throw new Error("The insert of the run returned no row.")
  if (run.fork !== undefined) {
    const query = queryOf(client)
    await appendEventsWith(query, row.id, run.fork.events)
    for (const step of run.fork.steps) {
      await upsertStepWith(query, row.id, step)
    }
  }
  return toRun(row)
}

/**
 * True when another run of the same agent with the same group key has started
 * and not ended. False for a run with no key.
 */
export async function isGroupKeyTaken(db: Db, runId: string): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM runs mine JOIN runs other
       ON other.agent_id = mine.agent_id AND other.group_key = mine.group_key
     WHERE mine.id = $1 AND other.id <> mine.id
       AND other.state IN ('running', 'waiting')
     LIMIT 1`,
    [runId]
  )
  return rows.length > 0
}

/**
 * True for the error of a move that would start a second run of one group key:
 * another worker started one after the check of isGroupKeyTaken.
 */
export function isGroupKeyConflict(error: unknown): boolean {
  const { code, constraint } = (error ?? {}) as {
    code?: string
    constraint?: string
  }
  return code === "23505" && constraint === "runs_group_key_idx"
}

/** The retries of a run, oldest first: the other end of `retryOf`. */
export async function listRetries(db: Db, runId: string): Promise<RetryLink[]> {
  const rows = await db.query<{ id: string; number: number; state: string }>(
    "SELECT id, number, state FROM runs WHERE retry_of = $1 ORDER BY number",
    [runId]
  )
  return rows.map((row) => {
    if (!isRunState(row.state)) {
      throw new Error(`The run ${row.id} has an unknown state "${row.state}".`)
    }
    return { id: row.id, number: row.number, state: row.state }
  })
}

export async function getRun(db: Db, runId: string): Promise<RunRecord | null> {
  const rows = await db.query<RunRow>("SELECT * FROM runs WHERE id = $1", [
    runId,
  ])
  const row = rows[0]
  return row ? toRun(row) : null
}

export async function getRunWithSteps(
  db: Db,
  runId: string
): Promise<{ run: RunRecord; steps: StepRecord[] } | null> {
  const run = await getRun(db, runId)
  if (!run) return null
  const rows = await db.query<StepRow>(
    "SELECT * FROM run_steps WHERE run_id = $1 ORDER BY step",
    [runId]
  )
  return { run, steps: rows.map(toStep) }
}

/**
 * Moves a run through the state machine. The row lock makes two writers wait
 * for each other: the second one sees the new state, and throws
 * InvalidRunMoveError if the move from it is not allowed.
 */
export async function moveRun(
  db: Db,
  runId: string,
  to: RunState,
  detail: MoveDetail = {}
): Promise<RunRecord> {
  return inTransaction(db, (client) => moveRunIn(client, runId, to, detail))
}

/** Locks the row of a run until the end of the transaction of `client`. */
export async function lockRunIn(
  client: PoolClient,
  runId: string
): Promise<RunRecord> {
  const { rows } = await client.query<RunRow>(
    "SELECT * FROM runs WHERE id = $1 FOR UPDATE",
    [runId]
  )
  const row = rows[0]
  if (!row) throw new RunNotFoundError(runId)
  return toRun(row)
}

/** moveRun in the transaction of `client`. */
export async function moveRunIn(
  client: PoolClient,
  runId: string,
  to: RunState,
  detail: MoveDetail = {}
): Promise<RunRecord> {
  const from = (await lockRunIn(client, runId)).state
  const next = transition(from, to, detail)
  const { rows } = await client.query<RunRow>(
    `UPDATE runs SET
       state = $2,
       started_at = CASE WHEN $2 = 'running'
         THEN COALESCE(started_at, now()) ELSE started_at END,
       ended_at = CASE WHEN $3 THEN now() ELSE ended_at END,
       failed_step = $4,
       failure_message = $5,
       failure_kind = $6,
       failure_detail = $7,
       -- A failed run shows its failure when no result sentence came first.
       result_sentence = COALESCE(result_sentence, $5)
     WHERE id = $1
     RETURNING *`,
    [
      runId,
      next.state,
      isTerminalState(next.state),
      next.failure?.step ?? null,
      next.failure?.message ?? null,
      next.failure === null ? null : (next.failure.kind ?? "platform"),
      next.failure?.detail ?? null,
    ]
  )
  const updated = rows[0]
  if (!updated) throw new RunNotFoundError(runId)
  return toRun(updated)
}

/**
 * Stores the result sentence, the fold label and the link when the result arrives
 * (spec 5.3). A later call replaces an earlier one, as a resumed run ends with
 * a new result.
 */
export async function storeRunResult(
  db: Db,
  runId: string,
  result: {
    structuredOutput: unknown
    text: string | null
    schema?: z.ZodType<AgentResult>
    /**
     * The link that the service itself found, in place of the link of the
     * result. A run with a workspace passes the pull request that `pr.open`
     * opened, or null (M4 6.7).
     */
    url?: string | null
  }
): Promise<DerivedResult> {
  const derived = {
    ...deriveResult(result),
    ...(result.url === undefined ? {} : { url: result.url }),
  }
  const rows = await db.query(
    `UPDATE runs SET result_sentence = $2, fold_label = $3, result_url = $4
     WHERE id = $1 RETURNING id`,
    [runId, derived.sentence, derived.foldLabel, derived.url]
  )
  if (rows.length === 0) throw new RunNotFoundError(runId)
  return derived
}

/** Saves what a resume needs (spec 5.5): the session and the mapper state. */
export async function setRunSession(
  db: Db,
  runId: string,
  session: { sessionId: string | null; mapperState: Json }
): Promise<void> {
  const rows = await db.query(
    `UPDATE runs SET session_id = $2, mapper_state = $3::json
     WHERE id = $1 RETURNING id`,
    [runId, session.sessionId, JSON.stringify(session.mapperState)]
  )
  if (rows.length === 0) throw new RunNotFoundError(runId)
}

/** Sets the totals of a run. The SDK reports running totals, so it replaces. */
export async function setRunUsage(
  db: Db,
  runId: string,
  usage: { costUsd: number; tokens: TokenCounts }
): Promise<void> {
  const rows = await db.query(
    `UPDATE runs SET cost_usd = $2, input_tokens = $3, output_tokens = $4,
       cache_read_tokens = $5, cache_creation_tokens = $6, thinking_tokens = $7
     WHERE id = $1 RETURNING id`,
    [
      runId,
      usage.costUsd,
      usage.tokens.inputTokens,
      usage.tokens.outputTokens,
      usage.tokens.cacheReadTokens,
      usage.tokens.cacheCreationTokens,
      usage.tokens.thinkingTokens,
    ]
  )
  if (rows.length === 0) throw new RunNotFoundError(runId)
}

/**
 * Adds USD to the cost of a run. For a stream that ended with no result,
 * whose settled queries still cost money.
 */
export async function addRunCost(
  db: Db,
  runId: string,
  costUsd: number
): Promise<void> {
  const rows = await db.query(
    "UPDATE runs SET cost_usd = cost_usd + $2 WHERE id = $1 RETURNING id",
    [runId, costUsd]
  )
  if (rows.length === 0) throw new RunNotFoundError(runId)
}

/** The milliseconds that a run spent in `running` so far (M4 6.9). */
export async function getRunningMs(db: Db, runId: string): Promise<number> {
  const rows = await db.query<{ running_ms: string }>(
    "SELECT running_ms FROM runs WHERE id = $1",
    [runId]
  )
  const row = rows[0]
  if (row === undefined) throw new RunNotFoundError(runId)
  return Number(row.running_ms)
}

/** Marks the start of a stream, for the recovery after a crash. */
export async function markRunningSince(db: Db, runId: string): Promise<void> {
  const rows = await db.query(
    "UPDATE runs SET running_since = now() WHERE id = $1 RETURNING id",
    [runId]
  )
  if (rows.length === 0) throw new RunNotFoundError(runId)
}

/** Adds the time of one stream to the running time of a run. */
export async function addRunningMs(
  db: Db,
  runId: string,
  ms: number
): Promise<void> {
  const rows = await db.query(
    `UPDATE runs SET running_ms = running_ms + $2, running_since = NULL
     WHERE id = $1 RETURNING id`,
    [runId, Math.max(0, Math.round(ms))]
  )
  if (rows.length === 0) throw new RunNotFoundError(runId)
}

/**
 * Adds the time of a stream that a crash cut off: from its start to the
 * last event of the run, as the time of the crash is not known. A stream
 * that ended its own way has no start left, so a second call adds nothing.
 */
export async function addCutRunningMs(db: Db, runId: string): Promise<void> {
  await db.query(
    `UPDATE runs SET
       running_ms = running_ms + GREATEST(0, round(1000 * extract(epoch FROM
         COALESCE((SELECT max(created_at) FROM run_events
                   WHERE run_id = runs.id), running_since)
         - running_since)))::bigint,
       running_since = NULL
     WHERE id = $1 AND running_since IS NOT NULL`,
    [runId]
  )
}

/**
 * Writes a step, or updates it. A field that is not given keeps its value,
 * so the start of a step and its end can write one row in two calls.
 */
export async function upsertStep(
  db: Db,
  runId: string,
  step: StepWrite
): Promise<void> {
  await upsertStepWith(db.query, runId, step)
}

async function upsertStepWith(
  query: Query,
  runId: string,
  step: StepWrite
): Promise<void> {
  const tokens = step.tokens
  await query(
    `INSERT INTO run_steps
       (run_id, step, kind, status, tool_name, tool_use_id, duration_ms,
        input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens,
        thinking_tokens, cost_usd, parent_tool_use_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     ON CONFLICT (run_id, step) DO UPDATE SET
       kind = EXCLUDED.kind,
       status = EXCLUDED.status,
       tool_name = COALESCE(EXCLUDED.tool_name, run_steps.tool_name),
       tool_use_id = COALESCE(EXCLUDED.tool_use_id, run_steps.tool_use_id),
       duration_ms = COALESCE(EXCLUDED.duration_ms, run_steps.duration_ms),
       input_tokens = COALESCE(EXCLUDED.input_tokens, run_steps.input_tokens),
       output_tokens = COALESCE(EXCLUDED.output_tokens, run_steps.output_tokens),
       cache_read_tokens = COALESCE(EXCLUDED.cache_read_tokens, run_steps.cache_read_tokens),
       cache_creation_tokens = COALESCE(EXCLUDED.cache_creation_tokens, run_steps.cache_creation_tokens),
       thinking_tokens = COALESCE(EXCLUDED.thinking_tokens, run_steps.thinking_tokens),
       cost_usd = COALESCE(EXCLUDED.cost_usd, run_steps.cost_usd),
       parent_tool_use_id = COALESCE(EXCLUDED.parent_tool_use_id, run_steps.parent_tool_use_id)`,
    [
      runId,
      step.step,
      step.kind,
      step.status,
      step.toolName ?? null,
      step.toolUseId ?? null,
      step.durationMs ?? null,
      tokens?.inputTokens ?? null,
      tokens?.outputTokens ?? null,
      tokens?.cacheReadTokens ?? null,
      tokens?.cacheCreationTokens ?? null,
      tokens?.thinkingTokens ?? null,
      step.costUsd ?? null,
      step.parentToolUseId ?? null,
    ]
  )
}

/**
 * Writes a step end to the log and to its step row in one transaction, so a
 * crash cannot leave the end in the log and the row open: the next rebuild
 * of the log would not list that step again.
 */
export async function appendStepEnd(
  db: Db,
  runId: string,
  event: Extract<StoredEvent, { type: "step.end" }>
): Promise<void> {
  await inTransaction(db, async (client) => {
    const query = queryOf(client)
    await appendEventsWith(query, runId, [event])
    await upsertStepWith(query, runId, {
      step: event.step,
      kind: event.kind,
      status: event.status,
      durationMs: event.durationMs,
    })
  })
}

/**
 * Adds the tokens or the cost of a step to its row and changes nothing else.
 * The usage of a step can come after the end of the step, so this does not
 * need the kind or the status. Returns false when the step has no row.
 */
export async function addStepMetrics(
  db: Db,
  runId: string,
  step: number,
  metrics: { tokens?: TokenCounts; costUsd?: number }
): Promise<boolean> {
  const tokens = metrics.tokens
  const rows = await db.query(
    `UPDATE run_steps SET
       input_tokens = COALESCE($3, input_tokens),
       output_tokens = COALESCE($4, output_tokens),
       cache_read_tokens = COALESCE($5, cache_read_tokens),
       cache_creation_tokens = COALESCE($6, cache_creation_tokens),
       thinking_tokens = COALESCE($7, thinking_tokens),
       cost_usd = COALESCE($8, cost_usd)
     WHERE run_id = $1 AND step = $2
     RETURNING step`,
    [
      runId,
      step,
      tokens?.inputTokens ?? null,
      tokens?.outputTokens ?? null,
      tokens?.cacheReadTokens ?? null,
      tokens?.cacheCreationTokens ?? null,
      tokens?.thinkingTokens ?? null,
      metrics.costUsd ?? null,
    ]
  )
  return rows.length > 0
}

/**
 * The queued, running and waiting runs, oldest first. The predicate is the one
 * of `runs_live_idx`, so the index serves the query.
 */
export async function listLiveRuns(db: Db): Promise<RunRecord[]> {
  const rows = await db.query<RunRow>(
    `SELECT * FROM runs WHERE state IN ('queued', 'running', 'waiting')
     ORDER BY created_at, number, id`
  )
  return rows.map(toRun)
}

/** The runs in one state, oldest first: the order of a queue. */
export async function listRunsInState(
  db: Db,
  state: RunState
): Promise<RunRecord[]> {
  const rows = await db.query<RunRow>(
    "SELECT * FROM runs WHERE state = $1 ORDER BY created_at, number, id",
    [state]
  )
  return rows.map(toRun)
}

/**
 * Appends stored events in seq order. An event whose (run, seq) is in the log
 * is skipped, so a replay adds nothing. Returns the number of new rows.
 */
export async function appendEvents(
  db: Db,
  runId: string,
  events: readonly StoredEvent[]
): Promise<number> {
  return appendEventsWith(db.query, runId, events)
}

async function appendEventsWith(
  query: Query,
  runId: string,
  events: readonly StoredEvent[]
): Promise<number> {
  if (events.length === 0) return 0
  const sorted = [...events].sort((a, b) => a.seq - b.seq)
  for (const [index, event] of sorted.entries()) {
    if (!Number.isInteger(event.seq) || event.seq < 1) {
      throw new Error(`An event needs a seq of 1 or more. Got ${event.seq}.`)
    }
    if (index > 0 && sorted[index - 1]?.seq === event.seq) {
      throw new Error(`Two events in one batch have the seq ${event.seq}.`)
    }
  }
  // json keeps a NUL escape and a lone surrogate. JSON.stringify writes a
  // lone surrogate as an escape, so the text has no raw invalid character.
  const rows = await query<{ seq: number }>(
    `INSERT INTO run_events (run_id, seq, type, event)
     SELECT $1, t.seq, t.type, t.event::json
     FROM unnest($2::int[], $3::text[], $4::text[]) AS t(seq, type, event)
     ORDER BY t.seq
     ON CONFLICT (run_id, seq) DO NOTHING
     RETURNING seq`,
    [
      runId,
      sorted.map((event) => event.seq),
      sorted.map((event) => event.type),
      sorted.map((event) => JSON.stringify(event)),
    ]
  )
  return rows.length
}

/**
 * Appends the end marker of a cancelled run after its last event, with the
 * next seq and the last step of the run. The caller makes sure that no stream
 * of the run writes any more.
 */
export async function appendCancelMarker(
  db: Db,
  runId: string,
  from: RunCancelEvent["from"]
): Promise<StoredEvent> {
  return inTransaction(db, async (client) => {
    // The run row lock orders this write against any other writer of the run.
    const locked = await client.query(
      "SELECT 1 FROM runs WHERE id = $1 FOR UPDATE",
      [runId]
    )
    if (locked.rows.length === 0) throw new RunNotFoundError(runId)
    const last = await client.query<{ seq: number; step: number | null }>(
      `SELECT
         (SELECT COALESCE(MAX(seq), 0) FROM run_events WHERE run_id = $1) AS seq,
         (SELECT MAX(step) FROM run_steps WHERE run_id = $1) AS step`,
      [runId]
    )
    const seq = (last.rows[0]?.seq ?? 0) + 1
    const event: StoredEvent = {
      type: "run.cancel",
      from,
      step: last.rows[0]?.step ?? null,
      seq,
    }
    await client.query(
      "INSERT INTO run_events (run_id, seq, type, event) VALUES ($1, $2, $3, $4::json)",
      [runId, seq, event.type, JSON.stringify(event)]
    )
    return event
  })
}

/** An event that the service writes into the log of a run, not the runner. */
export type ServiceEventBody =
  | NoteEvent
  | SteerDropEvent
  | ApprovalEvent
  | ApprovalUpdateEvent
  | ModelSpendEvent

/**
 * Appends events of the service after the last event of the run. The seq
 * is also at or above the nextSeq of the saved mapper state, which then
 * moves past them, so a resumed stream does not reuse a seq: appendEvents
 * would skip that event. With `inState`, a run in another state gets
 * nothing and the call throws RunNotInStateError.
 */
export async function appendServiceEvents(
  db: Db,
  runId: string,
  bodies: readonly ServiceEventBody[],
  options: { inState?: RunState } = {}
): Promise<StoredEvent[]> {
  return inTransaction(db, (client) =>
    appendServiceEventsIn(client, runId, bodies, options)
  )
}

/** appendServiceEvents in the transaction of `client`. */
export async function appendServiceEventsIn(
  client: PoolClient,
  runId: string,
  bodies: readonly ServiceEventBody[],
  options: { inState?: RunState } = {}
): Promise<StoredEvent[]> {
  // The row lock orders this write against a move of the run and against
  // the other writers of the service.
  const locked = await client.query<{
    state: string
    mapper_state: Json | null
  }>("SELECT state, mapper_state FROM runs WHERE id = $1 FOR UPDATE", [runId])
  const row = locked.rows[0]
  if (row === undefined) throw new RunNotFoundError(runId)
  if (!isRunState(row.state)) {
    throw new Error(`The run ${runId} has an unknown state "${row.state}".`)
  }
  if (options.inState !== undefined && row.state !== options.inState) {
    throw new RunNotInStateError(runId, row.state, options.inState)
  }
  if (bodies.length === 0) return []
  const last = await client.query<{ seq: number }>(
    "SELECT COALESCE(MAX(seq), 0) AS seq FROM run_events WHERE run_id = $1",
    [runId]
  )
  const mapperState = row.mapper_state
  const savedNext =
    typeof mapperState === "object" &&
    mapperState !== null &&
    !Array.isArray(mapperState) &&
    typeof mapperState.nextSeq === "number"
      ? mapperState.nextSeq
      : 1
  const first = Math.max((last.rows[0]?.seq ?? 0) + 1, savedNext)
  const events: StoredEvent[] = bodies.map((body, index) => ({
    ...body,
    seq: first + index,
  }))
  for (const event of events) {
    await client.query(
      "INSERT INTO run_events (run_id, seq, type, event) VALUES ($1, $2, $3, $4::json)",
      [runId, event.seq, event.type, JSON.stringify(event)]
    )
  }
  if (
    typeof mapperState === "object" &&
    mapperState !== null &&
    !Array.isArray(mapperState)
  ) {
    await client.query(
      "UPDATE runs SET mapper_state = $2::json WHERE id = $1",
      [
        runId,
        JSON.stringify({ ...mapperState, nextSeq: first + events.length }),
      ]
    )
  }
  return events
}

/**
 * The notes after the last result or answer of the run, in order: what the
 * owner sent for the coming answer (spec 5.8). An answer takes them, and a
 * resume takes the notes that came after the last answer.
 */
export async function readPendingNotes(
  db: Db,
  runId: string
): Promise<(NoteEvent & { seq: number })[]> {
  const client = await db.pool.connect()
  try {
    return await readPendingNotesIn(client, runId)
  } finally {
    client.release()
  }
}

/** readPendingNotes in the transaction of `client`. */
export async function readPendingNotesIn(
  client: PoolClient,
  runId: string
): Promise<(NoteEvent & { seq: number })[]> {
  const { rows } = await client.query<{ event: NoteEvent & { seq: number } }>(
    `SELECT event FROM run_events
     WHERE run_id = $1 AND type = 'note'
       AND seq > (SELECT COALESCE(MAX(seq), 0) FROM run_events
                  WHERE run_id = $1 AND type IN ('result', 'approval.update'))
     ORDER BY seq`,
    [runId]
  )
  return rows.map((row) => row.event)
}

/** The events with a seq above `afterSeq`, in order. */
export async function readEventsAfter(
  db: Db,
  runId: string,
  afterSeq: number,
  options: { limit?: number } = {}
): Promise<StoredEvent[]> {
  const log = await readEventLog(db, runId, { ...options, afterSeq })
  return log.map((entry) => entry.event)
}

/** One event of the log with the time that the log took it. */
export type LoggedEvent = { event: StoredEvent; at: Date }

/**
 * The log of a run with the time of each event, in order: for recovery (T31)
 * and the replay of SSE (T15). With no options it is the whole log.
 */
export async function readEventLog(
  db: Db,
  runId: string,
  options: { afterSeq?: number; limit?: number } = {}
): Promise<LoggedEvent[]> {
  const rows = await db.query<{ event: StoredEvent; created_at: Date }>(
    `SELECT event, created_at FROM run_events
     WHERE run_id = $1 AND seq > $2
     ORDER BY seq
     LIMIT $3`,
    [runId, options.afterSeq ?? 0, options.limit ?? null]
  )
  return rows.map((row) => ({ event: row.event, at: row.created_at }))
}

const defaultPageSize = 50
const maxPageSize = 200

/**
 * The runs of one agent, newest first. `before` is the cursor: the number of
 * the last run of the page before. `nextCursor` is null on the last page.
 */
export async function listRuns(
  db: Db,
  agentId: string,
  options: { limit?: number; before?: number } = {}
): Promise<{ runs: RunRecord[]; nextCursor: number | null }> {
  const limit = options.limit ?? defaultPageSize
  if (!Number.isInteger(limit) || limit < 1 || limit > maxPageSize) {
    throw new Error(`The limit must be from 1 to ${maxPageSize}. Got ${limit}.`)
  }
  const rows = await db.query<RunRow>(
    `SELECT * FROM runs
     WHERE agent_id = $1 AND ($2::int IS NULL OR number < $2)
     ORDER BY number DESC
     LIMIT $3`,
    [agentId, options.before ?? null, limit + 1]
  )
  const page = rows.slice(0, limit).map(toRun)
  const last = page[page.length - 1]
  return {
    runs: page,
    nextCursor: rows.length > limit && last ? last.number : null,
  }
}

/** The number of runs of one agent in each state. A state with none is 0. */
export async function countRunsByState(
  db: Db,
  agentId: string
): Promise<Record<RunState, number>> {
  const rows = await db.query<{ state: string; count: string }>(
    "SELECT state, count(*) AS count FROM runs WHERE agent_id = $1 GROUP BY state",
    [agentId]
  )
  const counts: Record<RunState, number> = {
    queued: 0,
    running: 0,
    waiting: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
  }
  for (const row of rows) {
    if (isRunState(row.state)) counts[row.state] = Number(row.count)
  }
  return counts
}

export type AllRunsFilter = {
  /** Only the runs of this agent. */
  agentId?: string
  /** Only the runs with this trigger. */
  trigger?: TriggerKind
}

/** The cursor of the list of all runs: the time and the id of its last run. */
export type AllRunsCursor = { ms: number; id: string }

// Runs of one millisecond are told apart by id, so a page never cuts between
// two of them and loses one.
const stamp = "date_trunc('milliseconds', created_at)"

/**
 * The runs of all agents, newest first. `before` is the cursor of the last run
 * of the page before. `nextCursor` is null on the last page.
 */
export async function listAllRuns(
  db: Db,
  options: AllRunsFilter & { limit?: number; before?: AllRunsCursor } = {}
): Promise<{ runs: RunRecord[]; nextCursor: AllRunsCursor | null }> {
  const limit = options.limit ?? defaultPageSize
  if (!Number.isInteger(limit) || limit < 1 || limit > maxPageSize) {
    throw new Error(`The limit must be from 1 to ${maxPageSize}. Got ${limit}.`)
  }
  const rows = await db.query<RunRow>(
    `SELECT * FROM runs
     WHERE ($1::text IS NULL OR agent_id = $1)
       AND ($2::text IS NULL OR trigger_kind = $2)
       AND ($3::timestamptz IS NULL OR (${stamp}, id) < ($3::timestamptz, $4::uuid))
     ORDER BY ${stamp} DESC, id DESC
     LIMIT $5`,
    [
      options.agentId ?? null,
      options.trigger ?? null,
      options.before ? new Date(options.before.ms) : null,
      options.before?.id ?? null,
      limit + 1,
    ]
  )
  const page = rows.slice(0, limit).map(toRun)
  const last = page[page.length - 1]
  return {
    runs: page,
    nextCursor:
      rows.length > limit && last
        ? { ms: last.createdAt.getTime(), id: last.id }
        : null,
  }
}

/** The number of runs in each state over all agents, or the agent and trigger. */
export async function countAllRunsByState(
  db: Db,
  filter: AllRunsFilter = {}
): Promise<Record<RunState, number>> {
  const rows = await db.query<{ state: string; count: string }>(
    `SELECT state, count(*) AS count FROM runs
     WHERE ($1::text IS NULL OR agent_id = $1)
       AND ($2::text IS NULL OR trigger_kind = $2)
     GROUP BY state`,
    [filter.agentId ?? null, filter.trigger ?? null]
  )
  const counts: Record<RunState, number> = {
    queued: 0,
    running: 0,
    waiting: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
  }
  for (const row of rows) {
    if (isRunState(row.state)) counts[row.state] = Number(row.count)
  }
  return counts
}
