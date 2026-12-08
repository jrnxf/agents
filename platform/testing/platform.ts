// Runs agents as the service runs them, with a script in place of the model.
// A schedule slot or a start by hand goes through the real trigger code, the
// executor, the ledger and the store in Postgres. Only the model is fake: the
// script calls the tools of the agent and gives the final answer.

import { Ajv, type ValidateFunction } from "ajv"
import { AsyncLocalStorage } from "node:async_hooks"

import { migrate } from "../db/migrate"
import { createDb } from "../db/pool"
import { getRun, type RunRecord } from "../db/runs"
import { createAgentStore, listStore } from "../db/store"
import {
  resultJsonSchema,
  type Agent,
  type StoreEntry,
  type ToolStore,
} from "../define"
import { createExecutor } from "../runs/executor"
import { createToolCaller, memoryLedger, prepareCall } from "../runtime/ledger"
import { initialMapperState } from "../runtime/map-events"
import {
  createEventChannel,
  streamOutcome,
  type RunFailure,
  type RunHandle,
  type Runner,
  type StartRunInput,
  type StreamEnd,
} from "../runtime/runner"
import { manualInput } from "../triggers/manual"
import { handleSlot, type SlotOutcome } from "../triggers/schedule"

import type { Json, ResultEvent } from "@jrnxf/agents/chat/protocol"

import type { Registry } from "../registry"
import type { TestPostgres } from "./postgres"

// The runs that a test platform runs at once.
const liveRunLimit = 4

export type ScriptTurn = {
  agent: Agent
  run: { id: string; number?: number }
  /** The first message that the model would get. */
  prompt: string
  /**
   * Calls one tool of the agent through the ledger, as the model does. It
   * gives the result parsed as JSON, or its text. It throws on a failure,
   * and for a tool that asks for approval, as a script cannot give one. A
   * failure of a tool that returns no errors also fails the run, as in
   * production, even when the script catches the throw.
   */
  call: (tool: string, input: Record<string, unknown>) => Promise<unknown>
  /**
   * Sets the text that the model writes beside a structured answer. The CLI
   * gives this text with the answer, or the answer as JSON text when the
   * model wrote none. Production shows its first line when zod rejects the
   * answer.
   */
  say: (text: string) => void
}

/**
 * The model of a test. It gives the final answer: an object for an agent with
 * a `result`, or a text. A throw fails the run with its message. An object
 * that the JSON Schema of `result` rejects fails the run as a real model does
 * that cannot give a valid result. The run gets the text of `say` beside the
 * object, or the object as JSON text when the script said nothing, as the CLI
 * gives. So an object that only a zod refine rejects ends the run as in
 * production: it succeeds, and its result sentence is the first line of that
 * text.
 */
export type ModelScript = (turn: ScriptTurn) => Promise<Json> | Json

/** The run as the console sees it: its state, its result and its failure. */
export type TestRun = RunRecord

export type TestPlatform = {
  /**
   * Fires slot `at` of schedule `index` (default 0) and waits for the run. It
   * throws when `close` comes before the end of the run, and at once when a
   * script calls it and no run slot is free, or when `at` is not a valid date.
   */
  runSlot(
    agentId: string,
    at: Date | string,
    index?: number,
  ): Promise<{ outcome: SlotOutcome; run: TestRun | null }>
  /**
   * Starts a run by hand and waits for its end. It throws, as the console
   * does, when the agent has no manual trigger or the input does not fit it.
   * It throws too when `close` comes before the end of the run, and at once
   * when a script calls it and no run slot is free.
   */
  start(agentId: string, input?: string): Promise<TestRun>
  /** The store of an agent, in Postgres. */
  store(agentId: string): ToolStore & { list(): Promise<StoreEntry[]> }
  /**
   * Stops the runs that are still live, settles each `start` and `runSlot`
   * that still waits, then drops the database.
   */
  close(): Promise<void>
}

type StreamPart = Pick<
  StreamEnd,
  "sessionId" | "deferred" | "interrupted" | "lastResult"
> & { thrown?: string; failure?: RunFailure }

function scriptedRunner(
  script: ModelScript,
  timeOf: (runId: string) => Promise<Date>,
  isClosed: () => boolean,
): Runner {
  // A tool handler that is still going at close must not reach the store or
  // the ledger after it: their pool is gone.
  const open = async <T>(work: () => Promise<T>): Promise<T> => {
    if (isClosed()) throw new Error("The test platform is closed.")
    return work()
  }
  const start = (input: StartRunInput): RunHandle => {
    const channel = createEventChannel<never>()
    const ledger = input.ledger ?? memoryLedger()
    const { store } = input
    const callTool = createToolCaller({
      ledger: {
        begin: (call) => open(() => ledger.begin(call)),
        restartRead: (runId, toolUseId, attempt) =>
          open(() => ledger.restartRead(runId, toolUseId, attempt)),
        finish: (runId, toolUseId, attempt, end) =>
          open(() => ledger.finish(runId, toolUseId, attempt, end)),
      },
      run: input.run,
      agent: { id: input.agent.id },
      store: store && {
        get: (key) => open(() => store.get(key)),
        set: (key, value) => open(() => store.set(key, value)),
      },
    })
    // An interrupt (the time limit of the agent, or close) ends the stream at
    // once, as the real runner does. A script that has not started does not
    // start. One that has may go on, but each later call of a tool throws and
    // its answer is dropped.
    let interrupted = false
    // The first call of a tool that fails the run, as the real runner keeps.
    let failure: RunFailure | null = null
    const stopped = "The run was interrupted."
    let count = 0
    const call: ScriptTurn["call"] = async (name, args) => {
      if (interrupted) throw new Error(stopped)
      const tool = input.agent.tools.find((each) => each.name === name)
      if (tool === undefined) throw new Error(`The agent has no tool ${name}.`)
      if (input.agent.policy[tool.name] !== "auto") {
        throw new Error(`The tool ${name} asks for approval.`)
      }
      count += 1
      const prepared = prepareCall(input.agent, tool, `toolu_${count}`, args)
      if ("error" in prepared) throw new Error(prepared.error)
      // The ledger write comes first, so the check of a stop must come right
      // before the handler, not before the call.
      const handler = tool.handler as (...args: unknown[]) => unknown
      const guarded = {
        ...tool,
        handler: (...args: unknown[]) => {
          if (interrupted || isClosed()) throw new Error(stopped)
          return handler(...args)
        },
      }
      const result = await callTool({ ...prepared.call, tool: guarded })
      if (interrupted) throw new Error(stopped)
      if (result.failure !== null) {
        // A tool that returns no errors fails the run at this call, as in
        // production, also when the script catches the throw. The stream
        // ends at once, and each later call throws.
        failure ??= {
          kind: "tool",
          toolName: tool.name,
          toolUseId: prepared.call.toolUseId,
          message: result.failure,
        }
        interrupted = true
        stop?.()
        throw new Error(result.failure)
      }
      try {
        return JSON.parse(result.text) as unknown
      } catch {
        return result.text
      }
    }
    let said = ""
    const say: ScriptTurn["say"] = (text) => {
      said = text
    }
    const end = { sessionId: "scripted", deferred: [], interrupted: false }
    let stop: (() => void) | undefined
    const cut = new Promise<StreamPart>((resolve) => {
      // No interrupted mark with a failure: the failure stays the reason.
      stop = () =>
        resolve(
          failure === null
            ? { ...end, interrupted: true, lastResult: null }
            : { ...end, lastResult: null, failure },
        )
    })
    const answered: Promise<StreamPart> = timeOf(input.run.id)
      .then((now) => {
        if (interrupted) throw new Error(stopped)
        return script({
          agent: input.agent,
          run: input.run,
          prompt: input.agent.prompt({ ...input.context, now }),
          call,
          say,
        })
      })
      .then(
        (answer) => ({
          ...end,
          lastResult: result(input.agent, answer, said),
        }),
        (error: unknown) => ({
          ...end,
          lastResult: null,
          thrown: String(error),
        }),
      )
    const outcome = Promise.race([answered, cut])
      .then((stream) =>
        streamOutcome({
          thrown: null,
          failure: null,
          ...stream,
          mapperState: initialMapperState,
          undeliveredSteers: [],
        }),
      )
      .finally(() => channel.close())
    return {
      events: channel.iterable,
      outcome,
      steer: () => {
        throw new Error("A scripted model takes no steer.")
      },
      removeSteer: async () => "not_found",
      interrupt: async () => {
        interrupted = true
        stop?.()
      },
    }
  }
  return { start, resume: start }
}

// The CLI checks a structured answer against the schema of the agent. A
// model that cannot give a valid one ends with this error.
const invalidResult = "error_max_structured_output_retries"

// The CLI gets the JSON Schema of the result, not the zod schema. Zod drops a
// field that a plain z.object does not name, but that schema has
// additionalProperties false, so the CLI rejects the field. The check copies
// the one of the pinned CLI: its Ajv options, and no $async schema. Each
// schema gets its own Ajv, as two agents may share a $id, and the cache frees
// it with its agent. A zod refine or format is not in the JSON Schema, so the
// CLI takes an answer that only zod rejects. The run then ends as it does in
// production: the executor stores the result through zod, and an answer that
// zod rejects gets the fallback sentence.
const jsonChecks = new WeakMap<Agent, ValidateFunction | string>()

function compileResult(
  schema: Record<string, unknown>,
): ValidateFunction | string {
  if (schema.$async) return "$async schemas are not supported"
  const ajv = new Ajv({
    strict: false,
    allErrors: true,
    validateFormats: false,
    multipleOfPrecision: 6,
  })
  try {
    return ajv.compile(schema)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

function jsonSchemaError(agent: Agent, answer: Json): string | null {
  if (agent.result === undefined) return null
  let check = jsonChecks.get(agent)
  if (check === undefined) {
    check = compileResult(resultJsonSchema(agent.result))
    jsonChecks.set(agent, check)
  }
  if (typeof check === "string") return check
  if (check(answer)) return null
  const issue = check.errors?.[0]
  if (issue === undefined) return "The result is not valid."
  const where = issue.instancePath.slice(1).replaceAll("/", ".")
  return `${where === "" ? "" : `${where}: `}${issue.message ?? "is not valid"}`
}

// The answer as the CLI reports it. An agent with a `result` must give an
// object that its schema takes. An agent without one answers with a text.
// The CLI gives a structured answer with the text that the model wrote, or
// as JSON text when the model wrote none. So the executor has a fallback
// sentence when zod rejects the answer.
function result(agent: Agent, answer: Json, said: string): ResultEvent {
  const text = typeof answer === "string"
  let error: string | null = null
  if (agent.result !== undefined) {
    if (text) error = "The answer is a text, not a result object."
    else error = jsonSchemaError(agent, answer)
  } else if (!text) {
    error = "The agent has no result schema, so the answer must be a text."
  }
  return {
    type: "result",
    status: error === null ? "success" : "error",
    subtype: error === null ? "success" : invalidResult,
    stopReason: "end_turn",
    terminalReason: "completed",
    totalCostUsd: 0,
    costIsEstimate: true,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    text:
      error !== null
        ? null
        : text
          ? answer
          : said.trim() === ""
            ? JSON.stringify(answer)
            : said,
    structuredOutput: error === null && !text ? answer : null,
    errors: error === null ? [] : [error],
  }
}

/**
 * Starts the platform with `agents` and a scripted model, on a new empty
 * database of a cluster from `startPostgres`. So each platform starts with no
 * runs and empty stores. Call `close` at the end of the test: it drops the
 * database.
 */
export async function startTestPlatform(options: {
  postgres: TestPostgres
  agents: readonly Agent[]
  model: ModelScript
}): Promise<TestPlatform> {
  const { postgres } = options
  const url = await postgres.createDatabase()
  try {
    await migrate(url)
  } catch (error) {
    // A drop that fails too must not hide the cause, nor its own failure.
    try {
      await postgres.dropDatabase(url)
    } catch (dropError) {
      throw new AggregateError(
        [error, dropError],
        "The migration of the test database failed, and its drop failed too.",
        { cause: dropError },
      )
    }
    throw error
  }
  const db = createDb(url)
  const agents = [...options.agents]
  const find = (id: string) => agents.find((agent) => agent.id === id)
  const registry: Registry = {
    list: () => agents,
    agents: () => agents,
    get: find,
    getAgent: find,
    source: () => undefined,
  }
  // A run of a slot sees the time of its slot, as a run on time does. Each
  // submission binds its own time, so runs in parallel do not share one. The
  // executor makes the title in the call of submit, so the title sees the
  // time of that call. The prompt reads the time from the trigger of its own
  // run, as the executor can start a queued run from the work of another.
  const slotClock = new AsyncLocalStorage<Date>()
  // Set inside a script, so a start from a script can see that its run holds
  // a slot while it waits.
  const inScript = new AsyncLocalStorage<true>()
  const model: ModelScript = (turn) =>
    inScript.run(true, () => options.model(turn))
  let closing = false
  const timeOf = async (runId: string) => {
    const run = await getRun(db, runId)
    const detail = run?.trigger.detail
    const slotAt =
      run?.trigger.kind === "schedule" &&
      typeof detail === "object" &&
      detail !== null &&
      !Array.isArray(detail)
        ? detail.slotAt
        : undefined
    return typeof slotAt === "string" ? new Date(slotAt) : new Date()
  }
  const executor = createExecutor({
    db,
    runner: scriptedRunner(model, timeOf, () => closing),
    registry,
    liveRunLimit,
    log: () => undefined,
    now: () => slotClock.getStore() ?? new Date(),
  })
  // A start waits for its own run only: a wait for every run would wait for
  // the script that called it. After close a queued run never starts, so
  // close also ends the wait. Close waits for each pending call, so the last
  // read of a run is done before the pool ends.
  type RunEnd = { promise: Promise<void>; done: boolean; resolve(): void }
  const ends = new Map<string, RunEnd>()
  // The runs of this platform that have not ended. See the queue below.
  const unended = new Set<string>()
  const endOf = (id: string) => {
    let end = ends.get(id)
    if (end === undefined) {
      let resolve: (() => void) | undefined
      const promise = new Promise<void>((done) => (resolve = done))
      end = { promise, resolve: () => resolve?.(), done: false }
      ends.set(id, end)
    }
    return end
  }
  executor.subscribeAll((notice) => {
    if (notice.type !== "state") return
    const { id, state } = notice.run
    if (state === "queued" || state === "running") return
    unended.delete(id)
    const end = endOf(id)
    if (end.done) return
    end.done = true
    end.resolve()
  })
  let signalClose: (() => void) | undefined
  const closed = new Promise<void>((resolve) => (signalClose = resolve))
  const pending = new Set<Promise<unknown>>()
  let closeDone: Promise<void> | undefined
  const track = <T>(work: () => Promise<T>): Promise<T> => {
    if (closing) {
      return Promise.reject(new Error("The test platform is closed."))
    }
    const call = work()
    const forget = () => pending.delete(call)
    pending.add(call)
    call.then(forget, forget)
    return call
  }
  const ended = async (id: string): Promise<TestRun> => {
    await Promise.race([endOf(id).promise, closed])
    if (closing) {
      throw new Error(`The test platform closed before run ${id} ended.`)
    }
    const run = await getRun(db, id)
    if (run === null) throw new Error(`Run ${id} is gone.`)
    return run
  }
  // Each submit of the platform waits for its turn in one queue: a start by
  // the test, a start from a script, and a slot with its claim in the
  // database. The executor starts runs in the order of their submit, so a
  // start cannot take the slot of a run that an earlier call submits.
  //
  // A script that waits for a run of its own holds its slot. With no slot
  // free, the run could wait for ever, so the start fails at once. The check
  // counts the runs of this platform that have not ended. The check and the
  // submit are one turn of the queue, so two scripts cannot both take the
  // last slot. A run counts until its end notice: its slot then frees with
  // no script to wait for, so the next start of a script finds it free.
  let queueTail: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(submit: () => Promise<T>): Promise<T> => {
    const fromScript = inScript.getStore() !== undefined
    const turn = queueTail.then(() => {
      if (fromScript && unended.size >= liveRunLimit) {
        throw new Error(
          `No run slot is free for a run that a script starts: the test platform runs ${liveRunLimit} at once.`,
        )
      }
      return submit()
    })
    queueTail = turn.catch(() => undefined)
    return turn
  }
  const counted = (run: RunRecord) => {
    if (!endOf(run.id).done) unended.add(run.id)
    return run
  }
  return {
    runSlot: (agentId, at, index = 0) =>
      track(async () => {
        const time = new Date(at)
        if (Number.isNaN(time.getTime())) {
          throw new Error(`The slot time "${String(at)}" is not a valid date.`)
        }
        const ts = time.toISOString()
        let id: string | undefined
        const outcome = await inTurn(() =>
          handleSlot(
            {
              db,
              registry,
              submit: async (input) => {
                const run = await slotClock.run(new Date(ts), () =>
                  executor.submit(input),
                )
                id = counted(run).id
                return run
              },
              now: () => new Date(ts),
            },
            { agentId, index, _cron: { ts, backfilled: false } },
          ),
        )
        return { outcome, run: id === undefined ? null : await ended(id) }
      }),
    start: (agentId, input) =>
      track(async () => {
        const agent = find(agentId)
        if (agent === undefined) {
          throw new Error(`No agent with id "${agentId}".`)
        }
        // The same check as a start in the console: a manual trigger, and an
        // input that fits it.
        const text = manualInput(agent, input)
        // A start from inside the script of a slot run must not take the
        // time of that slot for its title.
        const run = await inTurn(async () =>
          counted(
            await slotClock.exit(() =>
              executor.submit({
                agentId,
                trigger: { kind: "manual" },
                ...(text === undefined ? {} : { input: text }),
              }),
            ),
          ),
        )
        return ended(run.id)
      }),
    store(agentId) {
      const store = createAgentStore(db, agentId)
      return { ...store, list: () => listStore(db, agentId) }
    },
    // A run that is still live stops as at a deploy, so a script that never
    // ends cannot hold the close.
    close() {
      closeDone ??= (async () => {
        closing = true
        signalClose?.()
        await executor.suspend()
        await Promise.allSettled(pending)
        // A run that close stopped or left in the queue may get no end notice.
        unended.clear()
        await db.close()
        await postgres.dropDatabase(url)
      })()
      return closeDone
    },
  }
}
