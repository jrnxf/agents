// Recovery at start and the stop for a deploy (spec 5.5, T31) on a real
// Postgres. A run that a crash left in `running` has a prefix of its event
// log, the session in the store, and the ledger. Recovery rebuilds the
// stream state from the log, settles the interrupted calls, and resumes the
// run with no user action. The races run on deferred promises, never on
// sleeps.

import { toSdkName } from "@jrnxf/agents/chat/protocol"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test"

import {
  answerApproval,
  claimResume,
  listApprovals,
  openApprovals,
} from "../db/approvals"
import { getToolCall } from "../db/ledger"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  appendEvents,
  createRun,
  getRun,
  getRunWithSteps,
  moveRun,
  readEventsAfter,
  setRunSession,
  upsertStep,
} from "../db/runs"
import {
  createLedger,
  createToolCaller,
  forgetRunningCalls,
} from "../runtime/ledger"
import { createEventMapper, type MapperState } from "../runtime/map-events"
import { approvalDecider, matchKey } from "./approvals"
import { createExecutor, type Executor, type ExecutorNotice } from "./executor"
import { rebuildStream, recoveryPrompt } from "./recovery"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { resetDb } from "@/platform/testing/reset-db"
import askAgent from "@/tests/fixtures/agents/ask-agent/agent"
import writeAgent, {
  hooks,
  resetWriteTool,
  savedNotes,
  toolRuns,
} from "@/tests/fixtures/agents/write-tool/agent"
import { hookedDb } from "@/tests/support/faulty-db"

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import type {
  AttachmentRef,
  JsonObject,
  ResultEvent,
  RunStartEvent,
  StoredEvent,
  StoredEventBody,
} from "@jrnxf/agents/chat/protocol"

import type { Registry } from "../registry"
import type {
  ResumeRunInput,
  RunHandle,
  RunOutcome,
  Runner,
  StartRunInput,
} from "../runtime/runner"

let postgres: TestPostgres
// Each test of the executor starts with empty tables, so recover() finds only
// the runs of that test.
let db: Db
const opened: Db[] = []

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  for (const one of opened.splice(0)) await one.close()
  await postgres?.stop()
})

afterEach(() => {
  resetWriteTool()
})

async function freshDb(): Promise<Db> {
  db = createDb(postgres.url)
  opened.push(db)
  await resetDb(db)
  return db
}

// The database of the executor with a fault: a statement that matches
// `fails` throws while `fails` returns true. The test of a crash or a
// transient error uses it, and a fresh executor on the plain db stands for
// the next start.
function faulty(base: Db, fails: (text: string) => boolean): Db {
  return hookedDb(base, (text) => {
    if (fails(text)) throw new Error("connection reset")
  })
}

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }

function deferred<T = void>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

// A handler that never ends stands for the process that died in the call.
const never = new Promise<void>(() => undefined)

const registry: Registry = {
  list: () => [writeAgent, askAgent],
  agents: () => [writeAgent, askAgent],
  get: (id) => [writeAgent, askAgent].find((agent) => agent.id === id),
  getAgent: (id) => [writeAgent, askAgent].find((agent) => agent.id === id),
  source: () => undefined,
}

const sessionId = "00000000-0000-4000-8000-000000000031"

async function runningRun(agentId = writeAgent.id): Promise<string> {
  const run = await createRun(db, {
    agentId,
    trigger: { kind: "manual" },
    title: "Write tool",
    pool: "plan",
  })
  await moveRun(db, run.id, "running")
  return run.id
}

// Writes events as the executor records them: the log first, then the rows
// of the steps. The seqs go on from the last event of the run.
async function logged(
  runId: string,
  bodies: StoredEventBody[],
): Promise<StoredEvent[]> {
  const last = (await readEventsAfter(db, runId, 0)).at(-1)?.seq ?? 0
  const events = bodies.map(
    (body, index) => ({ ...body, seq: last + 1 + index }) as StoredEvent,
  )
  for (const event of events) {
    await appendEvents(db, runId, [event])
    if (event.type === "step.start") {
      await upsertStep(db, runId, {
        step: event.step,
        kind: event.kind,
        status: "running",
        toolName: event.toolName && event.toolName.replace(/^mcp__/, ""),
        toolUseId: event.toolUseId,
      })
    }
    if (event.type === "step.end") {
      await upsertStep(db, runId, {
        step: event.step,
        kind: event.kind,
        status: event.status,
        durationMs: event.durationMs,
      })
    }
  }
  return events
}

function runStart(id = sessionId): StoredEventBody {
  return {
    type: "run.start",
    model: "claude-haiku-5-5",
    tools: [],
    sessionId: id,
    resumed: false,
  }
}

function toolStart(
  step: number,
  name: string,
  toolUseId: string,
): StoredEventBody {
  return {
    type: "step.start",
    step,
    kind: "tool",
    toolName: toSdkName(name),
    toolUseId,
  }
}

// One call of a tool through the ledger, as the wrapper of a stream makes it.
function callTool(
  runId: string,
  name: string,
  input: JsonObject,
  toolUseId: string,
  agent = writeAgent,
) {
  const tool = agent.tools.find((one) => one.name === name)
  if (tool === undefined) throw new Error(`No tool ${name}.`)
  const caller = createToolCaller({
    ledger: createLedger(db),
    run: { id: runId },
    agent: { id: agent.id },
  })
  return caller({ tool, toolUseId, input, parsed: tool.input.parse(input) })
}

// Starts a call whose process then dies: the handler enters, maybe takes
// effect, and never ends. Resolves when the handler is in.
async function killedCall(
  runId: string,
  name: string,
  input: JsonObject,
  toolUseId: string,
  takeEffect: () => void = () => undefined,
): Promise<void> {
  const entered = deferred()
  hooks.enter = async () => {
    takeEffect()
    entered.resolve()
    await never
  }
  void callTool(runId, name, input, toolUseId)
  await entered.promise
  hooks.enter = null
  // The process died: no stream of this process runs that call any more.
  forgetRunningCalls()
}

function result(totalCostUsd: number): ResultEvent {
  return {
    type: "result",
    status: "success",
    subtype: "success",
    stopReason: "end_turn",
    terminalReason: null,
    totalCostUsd,
    costIsEstimate: true,
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    text: "Done.",
    structuredOutput: null,
    errors: [],
  }
}

type Script = {
  starts: StartRunInput[]
  resumes: ResumeRunInput[]
  /** The options of each interrupt, in order. */
  interrupts: ({ now?: boolean } | undefined)[]
  runner: Runner
}

// A runner that keeps the input of each stream. A stream ends at once with
// a result, or with `hang` it waits for its interrupt.
function scriptedRunner(
  options: {
    hang?: boolean
    /** The steers that the hanging stream never delivered. */
    undelivered?: { id: string; text: string }[]
  } = {},
): Script {
  const starts: StartRunInput[] = []
  const resumes: ResumeRunInput[] = []
  const interrupts: ({ now?: boolean } | undefined)[] = []
  const handle = (
    session: string,
    state: MapperState,
    resumed: boolean,
  ): RunHandle => {
    const stopped = deferred()
    let seq = state.nextSeq
    const runStartEvent = { ...runStart(session), resumed, seq: seq++ }
    const end = { ...result(0.01), seq: seq++ }
    const mapperState = { ...state, nextSeq: seq, waitingTools: [] }
    const outcome: Promise<RunOutcome> = options.hang
      ? stopped.promise.then(() => ({
          status: "interrupted",
          result: null,
          sessionId: session,
          mapperState: { ...state, nextSeq: state.nextSeq + 1 },
          undeliveredSteers: options.undelivered ?? [],
        }))
      : Promise.resolve({
          status: "finished",
          result: end,
          sessionId: session,
          mapperState,
          undeliveredSteers: [],
        })
    return {
      events: (async function* () {
        yield runStartEvent
        if (options.hang) {
          await stopped.promise
          return
        }
        yield end
      })(),
      outcome,
      steer: () => ({ id: "steer" }),
      removeSteer: async () => "not_found",
      interrupt: async (interruptOptions) => {
        interrupts.push(interruptOptions)
        stopped.resolve()
      },
    }
  }
  return {
    starts,
    resumes,
    interrupts,
    runner: {
      start(input) {
        starts.push(input)
        return handle(
          "00000000-0000-4000-8000-0000000000f1",
          {
            nextSeq: input.firstSeq ?? 1,
            nextStep: 1,
            costBaselineUsd: 0,
            waitingTools: [],
          },
          false,
        )
      },
      resume(input) {
        resumes.push(input)
        return handle(input.sessionId, input.mapperState, true)
      },
    },
  }
}

function executorWith(runner: Runner): Executor {
  return createExecutor({
    db,
    runner,
    registry,
    liveRunLimit: 2,
    log: () => undefined,
  })
}

async function recovered(runner: Runner) {
  const executor = executorWith(runner)
  const notices: ExecutorNotice[] = []
  executor.subscribeAll((notice) => notices.push(notice))
  const report = await executor.recover()
  await executor.idle()
  await executor.close()
  return { report, notices }
}

const at = (ms: number) => new Date(Date.UTC(2026, 10, 28, 12, 0, 0, ms))
const map: AttachmentRef = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "map.png",
  kind: "image",
  bytes: 2048,
}

describe("the rebuild of a stream from its log", () => {
  test("gives the session, the next seq and step, the cost, and the open tool steps", () => {
    const events: StoredEvent[] = [
      { ...runStart(), seq: 1 },
      { type: "step.start", step: 1, kind: "text", seq: 2 },
      {
        type: "step.end",
        step: 1,
        kind: "text",
        status: "done",
        durationMs: 5,
        seq: 3,
      },
      { ...toolStart(2, "notes.read", "toolu_read"), seq: 4 },
      {
        type: "tool.result",
        step: 2,
        toolUseId: "toolu_read",
        isError: false,
        output: "The note trip.",
        seq: 5,
      },
      {
        type: "step.end",
        step: 2,
        kind: "tool",
        status: "done",
        durationMs: 9,
        seq: 6,
      },
      {
        type: "cost",
        queryCostUsd: 0.02,
        totalCostUsd: 0.02,
        steps: [],
        estimate: true,
        seq: 7,
      },
      { ...toolStart(3, "notes.save", "toolu_save"), seq: 8 },
      { ...toolStart(4, "mail.send", "toolu_mail"), seq: 9 },
      {
        type: "tool.result",
        step: 4,
        toolUseId: "toolu_mail",
        isError: true,
        output: "No.",
        seq: 10,
      },
      { type: "step.start", step: 5, kind: "thinking", seq: 11 },
      {
        type: "steer",
        id: "steer-a",
        text: "Also read the map.",
        attachments: [map],
        seq: 12,
      },
      { type: "steer", id: "steer-b", text: "Hurry.", seq: 13 },
      { type: "steer.read", id: "steer-b", seq: 14 },
    ]
    const log = events.map((event) => ({ event, at: at(event.seq * 100) }))

    const rebuilt = rebuildStream(log, null)

    expect(rebuilt.sessionId).toBe(sessionId)
    expect(rebuilt.mapperState).toEqual({
      nextSeq: 15,
      nextStep: 6,
      costBaselineUsd: 0.02,
      waitingTools: [
        { step: 3, toolName: toSdkName("notes.save"), toolUseId: "toolu_save" },
      ],
    })
    // The steps end at the last event that the log has.
    expect(rebuilt.stepEnds).toEqual([
      { step: 4, kind: "tool", status: "error", durationMs: 100 },
      { step: 5, kind: "thinking", status: "stopped", durationMs: 300 },
    ])
    // Bug: a message of the owner lost its image at a deploy. The open steer
    // keeps it, so its note gives it to the resume.
    expect(rebuilt.openSteers).toEqual([
      { id: "steer-a", text: "Also read the map.", attachments: [map] },
    ])
  })

  // Bug: a restart after a Send now ran a cut tool turn two times, or lost a
  // message that the runner had pushed again (interactive session spec 5.3).
  test("after a Send now, a steer pushed again is open until its next read, and a held steer stays read", () => {
    const events: StoredEvent[] = [
      { ...runStart(), seq: 1 } as StoredEvent,
      { type: "steer", id: "steer-a", text: "Read the map.", seq: 2 },
      { type: "steer.read", id: "steer-a", seq: 3 },
      { type: "steer", id: "steer-b", text: "Hurry.", seq: 4 },
      { type: "steer.read", id: "steer-b", seq: 5 },
      { type: "steer", id: "steer-c", text: "Go on.", seq: 6 },
      {
        type: "steer.now",
        id: "steer-c",
        cut: "steer",
        resent: ["steer-a"],
        held: [],
        seq: 7,
      },
      {
        type: "steer.now",
        id: "steer-c",
        cut: "steer",
        resent: ["steer-b"],
        held: [],
        seq: 8,
      },
      { type: "steer.read", id: "steer-b", seq: 9 },
      { type: "steer", id: "steer-d", text: "Stop.", seq: 10 },
      { type: "steer.read", id: "steer-d", seq: 11 },
      {
        type: "steer.now",
        id: "steer-c",
        cut: "steer",
        resent: [],
        held: ["steer-d"],
        seq: 12,
      },
    ]
    const log = events.map((event) => ({ event, at: at(event.seq * 100) }))

    const rebuilt = rebuildStream(log, null)

    expect(rebuilt.openSteers).toEqual([
      { id: "steer-a", text: "Read the map." },
      { id: "steer-c", text: "Go on." },
    ])
  })

  // Bug: a restart after a Send now gave the model the image of a steer that
  // its session already held.
  test("a steer that Send now pushed again stays open without its attachments", () => {
    const events: StoredEvent[] = [
      { ...runStart(), seq: 1 } as StoredEvent,
      {
        type: "steer",
        id: "steer-a",
        text: "Read the map.",
        attachments: [map],
        seq: 2,
      },
      { type: "steer.read", id: "steer-a", seq: 3 },
      { type: "steer", id: "steer-b", text: "Go on.", seq: 4 },
      {
        type: "steer.now",
        id: "steer-b",
        cut: "steer",
        resent: ["steer-a"],
        held: [],
        seq: 5,
      },
    ]
    const log = events.map((event) => ({ event, at: at(event.seq * 100) }))

    const rebuilt = rebuildStream(log, null)

    expect(rebuilt.openSteers).toEqual([
      { id: "steer-a", text: "Read the map." },
      { id: "steer-b", text: "Go on." },
    ])
  })

  test("carries a note since the last run.start, and no steer or note twice", () => {
    const events: StoredEvent[] = [
      { ...runStart(), seq: 1 } as StoredEvent,
      { type: "steer", id: "steer-a", text: "Read the map.", seq: 2 },
      { type: "note", id: "steer-a", text: "Read the map.", seq: 3 },
      { type: "steer", id: "steer-b", text: "Hurry.", seq: 4 },
      { type: "note", id: "steer-b", text: "Hurry.", seq: 5 },
      { ...runStart(), resumed: true, seq: 6 } as StoredEvent,
      { type: "steer", id: "steer-c", text: "Go on.", seq: 7 },
      { type: "note", id: "steer-c", text: "Go on.", seq: 8 },
    ]
    const log = events.map((event) => ({ event, at: at(event.seq * 100) }))

    const rebuilt = rebuildStream(log, null)

    // The notes before the second run.start are in its transcript.
    expect(rebuilt.carriedNotes).toEqual(["Go on."])
    expect(rebuilt.openSteers).toEqual([])
  })

  // Bug: after a restart, the resumed `claude` went on with a background
  // subagent, and none of its calls showed on the run page.
  test("keeps a background Agent call as a parent for the frames of the next stream", () => {
    const events: StoredEvent[] = [
      { ...runStart(), seq: 1 },
      {
        type: "step.start",
        step: 1,
        kind: "tool",
        toolName: "Agent",
        toolUseId: "toolu_agent",
        turn: 1,
        seq: 2,
      },
      {
        type: "tool.input",
        step: 1,
        toolName: "Agent",
        toolUseId: "toolu_agent",
        input: { prompt: "go", run_in_background: true },
        seq: 3,
      },
      {
        type: "tool.result",
        step: 1,
        toolUseId: "toolu_agent",
        isError: false,
        output: "Async agent launched successfully.",
        seq: 4,
      },
      {
        type: "step.end",
        step: 1,
        kind: "tool",
        status: "done",
        durationMs: 600,
        seq: 5,
      },
    ]
    const log = events.map((event) => ({ event, at: at(event.seq * 100) }))
    const { mapperState } = rebuildStream(log, null)
    const mapper = createEventMapper({
      now: () => 0,
      state: mapperState,
      trusted: false,
    })

    const mapped = mapper.map({
      type: "assistant",
      message: {
        id: "msg_sub",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5-5",
        content: [
          {
            type: "tool_use",
            id: "toolu_sub_bash",
            name: "Bash",
            input: { command: "ls" },
          },
        ],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      parent_tool_use_id: "toolu_agent",
      uuid: "00000000-0000-4000-8000-0000000000b1",
      session_id: sessionId,
    } as unknown as SDKMessage)

    expect(mapped.filter((event) => event.type === "step.start")).toEqual([
      expect.objectContaining({
        toolUseId: "toolu_sub_bash",
        parentToolUseId: "toolu_agent",
      }),
    ])

    // A saved state after the call knows that its subagent ended, so the
    // log does not bring the call back.
    const ended = rebuildStream(log, {
      nextSeq: 6,
      nextStep: 2,
      costBaselineUsd: 0,
      waitingTools: [],
    })
    expect(ended.mapperState.backgroundAgents).toBeUndefined()
  })

  // Bug: the log gave a background Agent call of a subagent to the
  // recovery, which named it to the main model as its own call.
  test("names no background Agent call of a subagent", () => {
    const events: StoredEvent[] = [
      { ...runStart(), seq: 1 },
      {
        type: "step.start",
        step: 1,
        kind: "tool",
        toolName: "Agent",
        toolUseId: "toolu_sub_agent",
        parentToolUseId: "toolu_agent",
        seq: 2,
      },
      {
        type: "tool.input",
        step: 1,
        toolName: "Agent",
        toolUseId: "toolu_sub_agent",
        input: { prompt: "go", run_in_background: true },
        seq: 3,
      },
    ]
    const log = events.map((event) => ({ event, at: at(event.seq * 100) }))

    expect(
      rebuildStream(log, null).mapperState.backgroundAgents,
    ).toBeUndefined()
  })

  // Bug: the saved row keeps the list after a resume names it. A crash in
  // the resumed stream named the same subagent a second time, and the model
  // ran its work again.
  test("names a saved background subagent at one stream start only", () => {
    const events: StoredEvent[] = [
      { ...runStart(), seq: 1 },
      { ...result(0.01), status: "deferred", seq: 2 },
      // The resumed stream, which named toolu_agent in its first message.
      { ...(runStart() as RunStartEvent), resumed: true, seq: 3 },
      {
        type: "tool.input",
        step: 1,
        toolName: "Agent",
        toolUseId: "toolu_again",
        input: { prompt: "go", run_in_background: true },
        seq: 4,
      },
    ]
    const log = events.map((event) => ({ event, at: at(event.seq * 100) }))
    const saved: MapperState = {
      nextSeq: 3,
      nextStep: 1,
      costBaselineUsd: 0,
      waitingTools: [],
      backgroundAgents: ["toolu_agent"],
    }

    expect(rebuildStream(log, saved).mapperState.backgroundAgents).toEqual([
      "toolu_again",
    ])
    // Before the resumed stream began, the model has not seen the name.
    expect(
      rebuildStream(log.slice(0, 2), saved).mapperState.backgroundAgents,
    ).toEqual(["toolu_agent"])
  })

  test("takes the cost baseline of the log only from a cost that the saved state does not count, and has no session with no run.start", () => {
    const saved: MapperState = {
      nextSeq: 3,
      nextStep: 2,
      costBaselineUsd: 0.4,
      waitingTools: [],
    }
    const costLog = (totalCostUsd: number, seq: number) => {
      const event: StoredEvent = {
        type: "cost",
        queryCostUsd: 0.02,
        totalCostUsd,
        steps: [],
        estimate: true,
        seq,
      }
      return [{ event, at: at(seq) }]
    }

    // The saved state counts each event below its next seq.
    const counted = rebuildStream(costLog(0.3, 2), saved)
    expect(counted.sessionId).toBeNull()
    expect(counted.mapperState).toEqual(saved)
    expect(rebuildStream(costLog(0.7, 3), saved).mapperState).toEqual({
      ...saved,
      nextSeq: 4,
      costBaselineUsd: 0.7,
    })
  })
})

describe("recovery at start", () => {
  test("resumes a running run from the store with no user action, and no finished step runs again", async () => {
    await freshDb()
    const runId = await runningRun()
    // The killed stream: a read that ended, then a write that took effect
    // and died before its result.
    await logged(runId, [runStart(), toolStart(1, "notes.read", "toolu_read")])
    await callTool(runId, "notes.read", { title: "trip" }, "toolu_read")
    await logged(runId, [
      {
        type: "tool.result",
        step: 1,
        toolUseId: "toolu_read",
        isError: false,
        output: "The note trip.",
      },
      {
        type: "step.end",
        step: 1,
        kind: "tool",
        status: "done",
        durationMs: 4,
      },
      toolStart(2, "notes.save", "toolu_save"),
    ])
    await killedCall(runId, "notes.save", { title: "trip" }, "toolu_save", () =>
      savedNotes.set("toolu_save", "trip"),
    )
    const ranBefore = toolRuns.length
    const script = scriptedRunner()

    const { report } = await recovered(script.runner)

    expect(report.recovered).toEqual([runId])
    expect(script.starts).toHaveLength(0)
    expect(script.resumes).toHaveLength(1)
    const resume = script.resumes[0]
    expect(resume?.sessionId).toBe(sessionId)
    expect(resume?.forkSession).toBeUndefined()
    expect(resume?.mapperState).toMatchObject({
      nextStep: 3,
      waitingTools: [
        { step: 2, toolName: toSdkName("notes.save"), toolUseId: "toolu_save" },
      ],
    })
    // The model gets the result that the reconcile found, and a line that
    // says the service started again.
    expect(resume?.prompt).toContain("Saved the note trip.")
    expect(resume?.prompt).toContain(recoveryPrompt)
    expect(toolRuns).toHaveLength(ranBefore)
    expect(await getToolCall(db, runId, "toolu_save")).toMatchObject({
      state: "done",
      source: "reconcile",
    })
    expect((await getRun(db, runId))?.state).toBe("succeeded")
    // The resumed stream goes on after the log, with no seq taken twice.
    const events = await readEventsAfter(db, runId, 0)
    expect(events.map((event) => event.seq)).toEqual(
      events.map((_, index) => index + 1),
    )
  })

  // Bug: a restart fails a run that never started its stream, because the
  // open of its sandbox wrote an event, or the new stream takes the seq of
  // that event and its own events are lost.
  test("a run whose only events are sandbox events starts again after them", async () => {
    await freshDb()
    const runId = await runningRun()
    await logged(runId, [
      { type: "sandbox", state: "starting" },
      { type: "sandbox", state: "running" },
    ])
    const script = scriptedRunner()

    const { report } = await recovered(script.runner)

    expect(report.recovered).toEqual([runId])
    expect(script.starts).toHaveLength(1)
    expect((await getRun(db, runId))?.state).toBe("succeeded")
    const events = await readEventsAfter(db, runId, 0)
    expect(events.map((event) => event.type)).toEqual([
      "sandbox",
      "sandbox",
      "run.start",
      "result",
    ])
  })

  test("a recorded failure of a tool that returns no errors fails the recovered run", async () => {
    await freshDb()
    const runId = await runningRun()
    await logged(runId, [runStart(), toolStart(1, "mail.send", "toolu_mail")])
    // The handler threw and the ledger recorded it. The process died before
    // the runner reported the failure.
    hooks.enter = async () => {
      throw new Error("SMTP refused the mail")
    }
    await callTool(
      runId,
      "mail.send",
      { to: "crew@example.com", subject: "trip" },
      "toolu_mail",
    )
    hooks.enter = null
    const script = scriptedRunner()

    await recovered(script.runner)

    expect(script.resumes).toHaveLength(0)
    const run = await getRun(db, runId)
    expect(run?.state).toBe("failed")
    expect(run?.failureMessage).toContain("SMTP refused the mail")
  })

  test("a call that the log never showed as a step still gets a note for the model", async () => {
    await freshDb()
    const runId = await runningRun()
    // The service died after the ledger wrote the start and the write took
    // effect, and before the step.start event was stored.
    await logged(runId, [runStart()])
    await killedCall(runId, "notes.save", { title: "trip" }, "toolu_save", () =>
      savedNotes.set("toolu_save", "trip"),
    )
    const script = scriptedRunner()

    await recovered(script.runner)

    expect(script.resumes).toHaveLength(1)
    expect(script.resumes[0]?.prompt).toContain("notes.save")
    expect(script.resumes[0]?.prompt).toContain("Saved the note trip.")
    expect(toolRuns).toHaveLength(1)
  })

  test("a transient database error during the recovery does not lose the run", async () => {
    await freshDb()
    const runId = await runningRun()
    await logged(runId, [runStart(), toolStart(1, "notes.read", "toolu_read")])
    await callTool(runId, "notes.read", { title: "trip" }, "toolu_read")
    let faults = 1
    const flaky = faulty(db, (text) => {
      const fails = faults > 0 && /from "run_events"/i.test(text)
      if (fails) faults--
      return fails
    })
    const script = scriptedRunner()
    const executor = createExecutor({
      db: flaky,
      runner: script.runner,
      registry,
      liveRunLimit: 2,
      log: () => undefined,
    })

    await executor.recover()
    await executor.idle()
    await executor.close()

    expect(script.resumes).toHaveLength(1)
    expect((await getRun(db, runId))?.state).toBe("succeeded")
  })

  test("a run whose recovery always throws stays running for the next start", async () => {
    await freshDb()
    const runId = await runningRun()
    await logged(runId, [runStart(), toolStart(1, "notes.read", "toolu_read")])
    const broken = faulty(db, (text) => /from "run_events"/i.test(text))
    const lost = scriptedRunner()
    const executor = createExecutor({
      db: broken,
      runner: lost.runner,
      registry,
      liveRunLimit: 2,
      log: () => undefined,
    })

    await executor.recover()
    await executor.idle()
    await executor.close()

    expect(lost.resumes).toHaveLength(0)
    expect((await getRun(db, runId))?.state).toBe("running")

    const next = scriptedRunner()
    const { report } = await recovered(next.runner)

    expect(report.recovered).toEqual([runId])
    expect(next.resumes).toHaveLength(1)
    expect((await getRun(db, runId))?.state).toBe("succeeded")
  })

  test("a crash while the steps end leaves no step open for good", async () => {
    await freshDb()
    const runId = await runningRun()
    await logged(runId, [
      runStart(),
      { type: "step.start", step: 1, kind: "text" },
    ])
    // The first start dies at the write of the step row.
    const dying = faulty(db, (text) => /insert into "run_steps"/i.test(text))
    const first = createExecutor({
      db: dying,
      runner: scriptedRunner().runner,
      registry,
      liveRunLimit: 2,
      log: () => undefined,
    })
    await first.recover()
    await first.idle()
    await first.close()

    await recovered(scriptedRunner().runner)

    const found = await getRunWithSteps(db, runId)
    expect(found?.steps.map((step) => [step.step, step.status])).toEqual([
      [1, "stopped"],
    ])
  })

  test("a killed write with no reconcile asks the owner, and the approval runs it one time", async () => {
    await freshDb()
    const runId = await runningRun()
    const mail = { to: "crew@example.com", subject: "trip" }
    await logged(runId, [runStart(), toolStart(1, "mail.send", "toolu_mail")])
    await killedCall(runId, "mail.send", mail, "toolu_mail")
    const script = scriptedRunner()

    const { report, notices } = await recovered(script.runner)

    expect(report.recovered).toEqual([runId])
    expect(script.resumes).toHaveLength(0)
    expect((await getRun(db, runId))?.state).toBe("waiting")
    const [approval] = await listApprovals(db, runId)
    expect(approval).toMatchObject({ kind: "rerun", state: "pending" })
    // The live views hear the approval and the wait.
    expect(notices).toContainEqual(
      expect.objectContaining({
        type: "state",
        run: expect.objectContaining({ id: runId, state: "waiting" }),
      }),
    )
    expect(
      notices.some(
        (notice) =>
          notice.type === "event" &&
          notice.runId === runId &&
          notice.event.type === "approval",
      ),
    ).toBe(true)

    if (approval === undefined) throw new Error("No rerun approval.")
    await answerApproval(db, approval.id, { state: "approved", note: null })
    const executor = executorWith(script.runner)
    executor.resume(runId)
    await executor.idle()
    await executor.close()

    expect(toolRuns.map((run) => run.tool)).toEqual(["mail.send", "mail.send"])
    expect(script.resumes).toHaveLength(1)
    expect(script.resumes[0]?.prompt).toContain("approved one more run")
    expect((await getRun(db, runId))?.state).toBe("succeeded")
  })

  test("ends the steps that the kill cut off, and carries the steers that the model never read", async () => {
    await freshDb()
    const runId = await runningRun()
    await logged(runId, [
      runStart(),
      toolStart(1, "notes.read", "toolu_read"),
      {
        type: "tool.result",
        step: 1,
        toolUseId: "toolu_read",
        isError: false,
        output: "The note trip.",
      },
      { type: "step.start", step: 2, kind: "text" },
      { type: "steer", id: "steer-a", text: "Also read the map." },
    ])
    await callTool(runId, "notes.read", { title: "trip" }, "toolu_read")
    const script = scriptedRunner()

    const { notices } = await recovered(script.runner)

    const found = await getRunWithSteps(db, runId)
    expect(found?.steps.map((step) => [step.step, step.status])).toEqual([
      [1, "done"],
      [2, "stopped"],
    ])
    const events = await readEventsAfter(db, runId, 5)
    expect(events.slice(0, 3)).toMatchObject([
      { type: "step.end", step: 1, kind: "tool", status: "done", seq: 6 },
      { type: "step.end", step: 2, kind: "text", status: "stopped", seq: 7 },
      {
        type: "note",
        id: "steer-a",
        text: "Also read the map.",
        seq: 8,
      },
    ])
    // The steer is not lost: the first message of the resume carries it.
    expect(script.resumes[0]?.prompt).toContain(
      "Note from the owner: Also read the map.",
    )
    expect(script.resumes[0]?.mapperState).toMatchObject({
      nextSeq: 9,
      nextStep: 3,
      waitingTools: [],
    })
    const heard = notices
      .filter((notice) => notice.type === "event" && notice.runId === runId)
      .map((notice) => (notice.type === "event" ? notice.event.type : ""))
    expect(heard.slice(0, 3)).toEqual(["step.end", "step.end", "note"])
  })

  test("fails a run whose tools ran before it stored its session, and runs no tool", async () => {
    await freshDb()
    const runId = await runningRun()
    await killedCall(runId, "notes.save", { title: "trip" }, "toolu_save")
    const script = scriptedRunner()

    const { report } = await recovered(script.runner)

    expect(report.recovered).toEqual([runId])
    expect(script.starts).toHaveLength(0)
    expect(script.resumes).toHaveLength(0)
    const run = await getRun(db, runId)
    expect(run?.state).toBe("failed")
    expect(run?.failureMessage).toContain("before the run stored its session")
    expect(toolRuns).toHaveLength(1)
  })

  test("a resume that the kill cut off before its stream began keeps the notes of the owner", async () => {
    await freshDb()
    const runId = await answeredRun({}, "Keep it short.")
    // The claim of the resume moved the run to running, and the service
    // died before the stream began.
    expect(await claimResume(db, runId)).not.toBeNull()
    const script = scriptedRunner()

    await recovered(script.runner)

    expect(script.resumes).toHaveLength(1)
    expect(script.resumes[0]?.prompt).toContain("Keep it short.")
    expect(script.resumes[0]?.mapperState.waitingTools).toHaveLength(1)
  })

  // Bug: a defer stops `claude` with its background subagent, and the
  // session still shows the Agent call with no report. At the resume, the
  // model waited for a report that never came.
  test.each(["the answer", "a recovery"])(
    "a resume after %s names the background subagent that the stop ended",
    async (path) => {
      await freshDb()
      const runId = await answeredRun({ backgroundAgents: ["toolu_agent"] })
      const script = scriptedRunner()

      if (path === "the answer") {
        const executor = executorWith(script.runner)
        executor.resume(runId)
        await executor.idle()
        await executor.close()
      } else {
        expect(await claimResume(db, runId)).not.toBeNull()
        await recovered(script.runner)
      }

      expect(script.resumes).toHaveLength(1)
      const resume = script.resumes[0]
      expect(resume?.prompt).toContain(
        "The run stopped the background subagent of your Agent call toolu_agent. It sent no report, and it will send none.",
      )
      expect(resume?.prompt).toContain("start it again")
      // The new stream starts with no live subagent, so the end of its
      // main turn ends the run.
      expect(resume?.mapperState.backgroundAgents).toBeUndefined()
      expect((await getRun(db, runId))?.state).toBe("succeeded")
    },
  )
})

// Bug: a recovery stored the list that it rebuilt from the log, which can
// hold a subagent whose report came. A later resume read it as sure and told
// the model that no report came, so the model did the work again.
test("a resume of a list that a recovery rebuilt says only that a report that did not come will not come", async () => {
  await freshDb()
  const log = [
    { ...runStart(), seq: 1 },
    {
      type: "tool.input",
      step: 1,
      toolName: "Agent",
      toolUseId: "toolu_agent",
      input: { prompt: "go", run_in_background: true },
      seq: 2,
    },
  ].map((event) => ({ event: event as StoredEvent, at: at(event.seq * 100) }))
  const rebuilt = rebuildStream(log, null).mapperState
  const runId = await answeredRun({
    backgroundAgents: rebuilt.backgroundAgents,
    backgroundAgentsUnsure: rebuilt.backgroundAgentsUnsure,
  })
  const script = scriptedRunner()
  const executor = executorWith(script.runner)
  executor.resume(runId)
  await executor.idle()
  await executor.close()

  expect(script.resumes[0]?.prompt).toContain(
    "The run stopped the background subagent of your Agent call toolu_agent if it still ran. If you got no report from it, none will come.",
  )
  expect(script.resumes[0]?.mapperState.backgroundAgentsUnsure).toBeUndefined()
})

// Bug: a retry from the failed step forked the session with the Agent call
// of a background subagent that the failure stopped. The model waited for a
// report that never came, and the mapper kept the call live.
test("a retry from the failed step names the background subagent that the failure ended", async () => {
  await freshDb()
  const script = scriptedRunner()
  const executor = executorWith(script.runner)
  const run = await executor.submit({
    agentId: askAgent.id,
    trigger: { kind: "retry", detail: { from: "step" } },
    fork: {
      sessionId,
      mapperState: {
        nextSeq: 1,
        nextStep: 1,
        costBaselineUsd: 0,
        waitingTools: [],
        backgroundAgents: ["toolu_agent"],
      },
      events: [],
      steps: [],
    },
  })
  await executor.idle()
  await executor.close()

  expect(script.resumes).toHaveLength(1)
  const resume = script.resumes[0]
  expect(resume?.forkSession).toBe(true)
  expect(resume?.prompt).toContain("This is a retry")
  expect(resume?.prompt).toContain(
    "The run stopped the background subagent of your Agent call toolu_agent. It sent no report, and it will send none.",
  )
  expect(resume?.mapperState.backgroundAgents).toBeUndefined()
  expect((await getRun(db, run.id))?.state).toBe("succeeded")
})

// A run that deferred a mail call, with the answer of the owner. The run
// waits for its resume. `saved` adds to the mapper state that it saved.
async function answeredRun(
  saved: Partial<MapperState>,
  note: string | null = null,
): Promise<string> {
  const runId = await runningRun(askAgent.id)
  const call = {
    toolName: "demo.send_mail",
    toolUseId: "toolu_mail",
    input: { to: "crew@example.com", subject: "trip" },
  }
  await logged(runId, [
    runStart(),
    toolStart(1, call.toolName, call.toolUseId),
    {
      type: "approval.request",
      step: 1,
      ...call,
      toolName: toSdkName(call.toolName),
    },
    { ...result(0.01), status: "deferred" },
  ])
  await setRunSession(db, runId, {
    sessionId,
    mapperState: {
      nextSeq: 5,
      nextStep: 2,
      costBaselineUsd: 0.01,
      waitingTools: [
        {
          step: 1,
          toolName: toSdkName(call.toolName),
          toolUseId: call.toolUseId,
        },
      ],
      ...saved,
    },
  })
  await openApprovals(db, runId, [
    {
      kind: "call",
      ...call,
      matchKey: matchKey(call.input),
      reason: null,
      question: "Send a mail?",
      effect: "Sends a mail.",
      fields: [],
      body: null,
      calls: 1,
    },
  ])
  const [approval] = await listApprovals(db, runId)
  if (approval === undefined) throw new Error("No approval.")
  await answerApproval(db, approval.id, { state: "approved", note })
  return runId
}

describe("the stop for a deploy", () => {
  test("interrupts a live run at once, keeps it running, and the next start resumes it", async () => {
    await freshDb()
    const hang = scriptedRunner({ hang: true })
    const first = executorWith(hang.runner)
    const live = deferred()
    first.subscribeAll((notice) => {
      if (notice.type === "event" && notice.event.type === "run.start") {
        live.resolve()
      }
    })
    const run = await first.submit({
      agentId: writeAgent.id,
      trigger: { kind: "manual" },
    })
    await live.promise

    const suspended = await first.suspend()

    expect(suspended).toEqual([run.id])
    expect(hang.interrupts).toEqual([{ now: true }])
    expect((await getRun(db, run.id))?.state).toBe("running")

    const next = scriptedRunner()
    const { report } = await recovered(next.runner)

    expect(report.recovered).toEqual([run.id])
    expect(next.resumes).toHaveLength(1)
    expect(next.resumes[0]?.sessionId).toBe(
      "00000000-0000-4000-8000-0000000000f1",
    )
    expect((await getRun(db, run.id))?.state).toBe("succeeded")
  })

  test("a run that the stop catches before its stream starts stays running for the next start", async () => {
    await freshDb()
    const script = scriptedRunner()
    const executor = executorWith(script.runner)
    // The submit queues the run, and the stop comes before the claim ends.
    const submitted = executor.submit({
      agentId: writeAgent.id,
      trigger: { kind: "manual" },
    })
    const suspending = submitted.then(() => executor.suspend())
    const run = await submitted
    await suspending

    expect(script.starts).toHaveLength(0)
    // The claim had sent its move before the stop, so the run is running,
    // and the next start finds it.
    expect((await getRun(db, run.id))?.state).toBe("running")
  })

  test("a stop that comes before the rerun of an approved write starts runs no handler", async () => {
    await freshDb()
    const runId = await runningRun()
    const mail = { to: "crew@example.com", subject: "trip" }
    await logged(runId, [runStart(), toolStart(1, "mail.send", "toolu_mail")])
    await killedCall(runId, "mail.send", mail, "toolu_mail")
    await recovered(scriptedRunner().runner)
    const [approval] = await listApprovals(db, runId)
    if (approval === undefined) throw new Error("No rerun approval.")
    await answerApproval(db, approval.id, { state: "approved", note: null })
    const script = scriptedRunner()
    const executor = executorWith(script.runner)

    // The resume is queued, and the stop comes before its claim ends.
    executor.resume(runId)
    await executor.suspend()

    // Only the killed attempt ran. The call stays asked, so the next start
    // runs the approved rerun.
    expect(toolRuns.map((run) => run.tool)).toEqual(["mail.send"])
    expect(script.resumes).toHaveLength(0)
    expect((await getToolCall(db, runId, "toolu_mail"))?.state).toBe("asked")
    expect((await getRun(db, runId))?.state).toBe("running")

    const next = scriptedRunner()
    await recovered(next.runner)

    expect(toolRuns.map((run) => run.tool)).toEqual(["mail.send", "mail.send"])
    expect(next.resumes).toHaveLength(1)
    expect((await getRun(db, runId))?.state).toBe("succeeded")
  })

  test("a steer that the model never read survives the stop and reaches the next stream one time", async () => {
    await freshDb()
    const hang = scriptedRunner({
      hang: true,
      undelivered: [{ id: "steer-a", text: "Also read the map." }],
    })
    const first = executorWith(hang.runner)
    const live = deferred()
    first.subscribeAll((notice) => {
      if (notice.type === "event" && notice.event.type === "run.start") {
        live.resolve()
      }
    })
    const run = await first.submit({
      agentId: writeAgent.id,
      trigger: { kind: "manual" },
    })
    await live.promise
    await first.suspend()

    const stored = await readEventsAfter(db, run.id, 0)
    expect(stored.map((event) => event.type)).toContain("note")
    expect(stored.map((event) => event.type)).not.toContain("steer.drop")

    const next = scriptedRunner()
    await recovered(next.runner)

    expect(next.resumes).toHaveLength(1)
    expect(next.resumes[0]?.prompt).toContain(
      "Note from the owner: Also read the map.",
    )
    expect((await getRun(db, run.id))?.state).toBe("succeeded")
  })

  test("a cancel during the stop still ends the run as cancelled", async () => {
    await freshDb()
    const hang = scriptedRunner({ hang: true })
    const executor = executorWith(hang.runner)
    const live = deferred()
    executor.subscribeAll((notice) => {
      if (notice.type === "event" && notice.event.type === "run.start") {
        live.resolve()
      }
    })
    const run = await executor.submit({
      agentId: writeAgent.id,
      trigger: { kind: "manual" },
    })
    await live.promise

    const cancelled = executor.interrupt(run.id)
    await executor.suspend()
    await cancelled

    expect((await getRun(db, run.id))?.state).toBe("cancelled")
  })
})

describe("the decider after a crash", () => {
  test("allows a replay of a call that the ledger has, and opens no new approval", async () => {
    await freshDb()
    const runId = await runningRun(askAgent.id)
    const decide = approvalDecider(db, askAgent, runId)
    const call = {
      toolName: "demo.send_mail" as const,
      toolUseId: "toolu_mail",
      input: { to: "crew@example.com", subject: "trip" },
    }
    // The first stream: the owner had approved the call, and it began.
    await callTool(runId, call.toolName, call.input, call.toolUseId, askAgent)

    expect(await decide(call)).toEqual({ decision: "allow" })
    expect(await decide({ ...call, toolUseId: "toolu_other" })).toEqual({
      decision: "defer",
    })
    expect(await listApprovals(db, runId)).toEqual([])
  })
})
