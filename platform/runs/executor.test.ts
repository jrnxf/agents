import { isStored, type PlatformEvent } from "@jrnxf/agents/chat/protocol"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { join } from "node:path"
import { z } from "zod"

import { githubAppVariables } from "../config"
import { reportFinding, updateFinding } from "../db/findings"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, getRun, getRunWithSteps, readEventsAfter } from "../db/runs"
import { checkFindingReport, checkFindingUpdate } from "../findings/check"
import { startNotifier } from "../notify/notifier"
import { loadRegistry, type Registry } from "../registry"
import { createFakeRunner } from "../runtime/fake-runner"
import {
  createExecutor,
  RunRejectedError,
  type Executor,
  type ExecutorNotice,
} from "./executor"
import {
  defineAgent,
  defineTool,
  definePlaceholder,
  manual,
  type Agent,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import echo from "@/tests/fixtures/agents/echo/agent"
import { hookedDb } from "@/tests/support/faulty-db"

import type { Notification } from "../notify/channel"
import type {
  ResumeRunInput,
  RunHandle,
  RunOutcome,
  Runner,
  StartRunInput,
} from "../runtime/runner"
import type { SkillLists } from "./skills"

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

// The four tools of the recordings that start with demo (scripts/record-sdk.ts).
const demoTool = (name: string, effect: "read" | "write") =>
  defineTool({
    name,
    description: `The ${name} tool.`,
    effect,
    input: z.object({ name: z.string() }),
    handler: async () => "done",
  })

const demoTools = [
  demoTool("demo.add_event", "write"),
  demoTool("demo.read_note", "read"),
  demoTool("demo.save_note", "write"),
  demoTool("demo.send_mail", "write"),
]

const base = {
  description: "An agent for the executor tests.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  limits: { maxTurns: 6 },
  title: () => "Demo run",
  prompt: () => "Do the work.",
} as const

// Plays error-max-turns and defer-allow.start: they need the four tools.
const demoAgent = defineAgent({ ...base, id: "demo", tools: demoTools })
const plainAgent = defineAgent({ ...base, id: "plain", tools: [] })
const structuredAgent = defineAgent({
  ...base,
  id: "structured",
  tools: [],
  result: z.object({
    sentence: z.string().min(1),
    label: z.string().optional(),
  }),
})
const notifyingAgent = defineAgent({
  ...base,
  id: "notifying",
  tools: [],
  result: z.object({
    sentence: z.string().min(1),
    notify: z.boolean().optional(),
  }),
})
// A chat: the first message is the input of the owner.
const chatAgent = defineAgent({
  ...base,
  id: "chat",
  tools: [],
  prompt: ({ input }) => String(input),
})
const placeholder = definePlaceholder({
  id: "later",
  description: "A placeholder.",
  order: 1,
})

const agents: Agent[] = [
  echo,
  demoAgent,
  plainAgent,
  structuredAgent,
  notifyingAgent,
  chatAgent,
]
const registry: Registry = {
  list: () => [...agents, placeholder],
  agents: () => agents,
  get: (id) => [...agents, placeholder].find((entry) => entry.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

// Each call of the clock moves 10 ms, so each step has a duration above 0.
function steppingClock(): () => number {
  let time = 1_000
  return () => (time += 10)
}

function recordingFor(agent: Agent) {
  switch (agent.id) {
    case "echo":
      return { start: "echo-read" }
    case "demo":
      return { start: "defer-allow.start" }
    case "structured":
      return { start: "structured-output" }
    default:
      return { start: "text" }
  }
}

type Spy = {
  runner: Runner
  starts: string[]
  handles: Map<string, RunHandle>
  concurrent: { now: number; max: number }
}

// Wraps a runner to see the order of the starts, the number of live runs,
// and to reach the handle of a run (for an interrupt).
function spy(inner: Runner): Spy {
  const starts: string[] = []
  const handles = new Map<string, RunHandle>()
  const concurrent = { now: 0, max: 0 }
  const track = (handle: RunHandle, runId: string): RunHandle => {
    handles.set(runId, handle)
    concurrent.now += 1
    concurrent.max = Math.max(concurrent.max, concurrent.now)
    const outcome = handle.outcome.then((value) => {
      concurrent.now -= 1
      return value
    })
    return { ...handle, outcome }
  }
  return {
    starts,
    handles,
    concurrent,
    runner: {
      start(input: StartRunInput) {
        starts.push(input.run.id)
        return track(inner.start(input), input.run.id)
      },
      resume(input: ResumeRunInput) {
        return track(inner.resume(input), input.run.id)
      },
    },
  }
}

function fakeRunner(delayMs = 0): Runner {
  return createFakeRunner({
    recordings: recordingFor,
    delayMs,
    now: steppingClock(),
  })
}

function makeExecutor(
  runner: Runner,
  options: {
    liveRunLimit?: number
    log?: (line: string) => void
    skills?: SkillLists
  } = {},
): Executor {
  return createExecutor({
    db,
    runner,
    registry,
    liveRunLimit: options.liveRunLimit ?? 4,
    log: options.log ?? (() => undefined),
    ...(options.skills === undefined ? {} : { skills: options.skills }),
  })
}

const manualTrigger = { kind: "manual" } as const

async function finished(executor: Executor, agentId: string, input?: string) {
  const run = await executor.submit({
    agentId,
    trigger: manualTrigger,
    input,
  })
  await executor.idle()
  const read = await getRunWithSteps(db, run.id)
  if (!read) throw new Error("The run is gone.")
  return read
}

// A runner with a script, for the failures that no recording shows.
function stubRunner(handle: () => RunHandle): Runner {
  return { start: handle, resume: handle }
}

function emptyOutcome(): RunOutcome {
  return {
    status: "interrupted",
    result: null,
    sessionId: null,
    mapperState: {
      nextSeq: 1,
      nextStep: 1,
      costBaselineUsd: 0,
      waitingTools: [],
    },
    undeliveredSteers: [],
  }
}

describe("a finished run", () => {
  test("stores the events, the steps, the totals and the result", async () => {
    const executor = makeExecutor(fakeRunner())
    const { run, steps } = await finished(executor, "echo", "groceries")

    expect(run.state).toBe("succeeded")
    expect(run.title).toBe("Echo groceries")
    expect(run.input).toBe("groceries")
    expect(run.startedAt).not.toBeNull()
    expect(run.endedAt).not.toBeNull()
    expect(run.resultSentence).toBeTruthy()
    expect(run.sessionId).toBeTruthy()
    expect(run.costUsd).toBeGreaterThan(0)
    expect(run.tokens.outputTokens).toBeGreaterThan(0)

    const events = await readEventsAfter(db, run.id, 0)
    expect(events.map((event) => event.seq)).toEqual(
      events.map((_, index) => index + 1),
    )
    expect(events[0]?.type).toBe("run.start")
    expect(events.at(-1)?.type).toBe("result")
    expect(
      events.some((event) => (event.type as string).endsWith("delta")),
    ).toBe(false)

    expect(steps.length).toBeGreaterThanOrEqual(2)
    const tool = steps.find((step) => step.kind === "tool")
    expect(tool).toMatchObject({
      toolName: "demo.read_note",
      status: "done",
    })
    for (const step of steps) {
      expect(step.status).toBe("done")
      expect(step.durationMs).toBeGreaterThan(0)
      expect(step.tokens).not.toBeNull()
      expect(step.costUsd).not.toBeNull()
    }
    const stepCost = steps.reduce((sum, step) => sum + (step.costUsd ?? 0), 0)
    expect(stepCost).toBeCloseTo(run.costUsd, 4)
  })

  test("takes the result sentence and label from structured output", async () => {
    const executor = makeExecutor(fakeRunner())
    const { run } = await finished(executor, "structured")
    expect(run.state).toBe("succeeded")
    expect(run.label).toBe("Sea weather")
    expect(run.resultSentence).toContain("sea weather")
  })

  // The bug: a run asks to tell the owner, the executor drops the request
  // between the result and the notifier, and no push reaches the phone.
  test("sends the notification that its result asks for", async () => {
    const runner = stubRunner(() => ({
      events: (async function* () {})(),
      outcome: Promise.resolve({
        ...emptyOutcome(),
        status: "finished",
        result: {
          type: "result",
          status: "success",
          subtype: "success",
          stopReason: "end_turn",
          terminalReason: null,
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
          structuredOutput: { sentence: "A check failed", notify: true },
          errors: [],
        },
      }),
      steer: () => ({ id: "s" }),
      removeSteer: async () => "not_found",
      interrupt: async () => undefined,
    }))
    const executor = makeExecutor(runner)
    const sent: Notification[] = []
    startNotifier({
      source: executor,
      channel: {
        name: "fake",
        send: async (notification) => {
          sent.push(notification)
        },
      },
    })
    const { run } = await finished(executor, "notifying")
    expect(sent).toEqual([
      {
        title: "Demo run",
        body: "A check failed",
        url: `/runs/${run.id}`,
        runId: run.id,
      },
    ])
  })

  // A runner whose run reports one flake, as findings.report does, and then
  // asks for a push.
  function flakeRunner(signature: string): Runner {
    const handle = (runId: string): RunHandle => ({
      events: (async function* () {})(),
      outcome: reportFinding(db, {
        runId,
        agentId: "notifying",
        report: checkFindingReport({
          kind: "flake",
          repository: "example/app",
          signature,
          title: "A flaky test",
        }),
      }).then(() => ({
        ...emptyOutcome(),
        status: "finished" as const,
        result: {
          type: "result" as const,
          status: "success" as const,
          subtype: "success" as const,
          stopReason: "end_turn",
          terminalReason: null,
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
          structuredOutput: { sentence: "Likely flake", notify: true },
          errors: [],
        },
      })),
      steer: () => ({ id: "s" }),
      removeSteer: async () => "not_found",
      interrupt: async () => undefined,
    })
    return {
      start: (input) => handle(input.run.id),
      resume: (input) => handle(input.run.id),
    }
  }

  function recordedPushes(executor: Executor): Notification[] {
    const sent: Notification[] = []
    startNotifier({
      source: executor,
      channel: {
        name: "fake",
        send: async (notification) => {
          sent.push(notification)
        },
      },
    })
    return sent
  }

  // Findings spec 2 and 5.5: two flaky tests sent 7 pushes, one for each
  // run that saw them again.
  test("a repeat of a flake sends a push each time", async () => {
    const executor = makeExecutor(flakeRunner("watch.test.ts > repeats"))
    const sent = recordedPushes(executor)
    const first = await finished(executor, "notifying")
    await finished(executor, "notifying")
    await finished(executor, "notifying")
    expect(sent.map((push) => push.runId)).toEqual([first.run.id])
  })

  // Findings spec 5.4 and 5.5: a fixed finding that fails again must reach
  // the owner, and say that it came back.
  test("a fixed failure that comes back sends no push", async () => {
    const executor = makeExecutor(flakeRunner("watch.test.ts > comes back"))
    const sent = recordedPushes(executor)
    const first = await finished(executor, "notifying")
    // A replay of the report of the first run finds the finding, and
    // changes nothing.
    const finding = await reportFinding(db, {
      runId: first.run.id,
      agentId: "notifying",
      report: checkFindingReport({
        kind: "flake",
        repository: "example/app",
        signature: "watch.test.ts > comes back",
        title: "A flaky test",
      }),
    })
    await updateFinding(
      db,
      finding.finding.id,
      checkFindingUpdate({ state: "fixed" }),
    )
    const back = await finished(executor, "notifying")
    expect(sent).toEqual([
      {
        title: "Demo run",
        body: "Likely flake",
        url: `/runs/${first.run.id}`,
        runId: first.run.id,
      },
      {
        title: "Demo run",
        body: "Back after a fix: Likely flake",
        url: `/runs/${back.run.id}`,
        runId: back.run.id,
      },
    ])
  })

  test("sends deltas to listeners and keeps them out of the log", async () => {
    const executor = makeExecutor(fakeRunner())
    const heard: PlatformEvent[] = []
    const all: ExecutorNotice[] = []
    const run = await executor.submit({
      agentId: "plain",
      trigger: manualTrigger,
    })
    const stop = executor.subscribe(run.id, (event) => heard.push(event))
    executor.subscribeAll((notice) => all.push(notice))
    await executor.idle()
    const ofFirstRun = heard.length

    const stored = await readEventsAfter(db, run.id, 0)
    expect(heard.filter(isStored).map((event) => event.seq)).toEqual(
      stored.map((event) => event.seq),
    )
    expect(heard.some((event) => event.type === "text.delta")).toBe(true)
    expect(
      stored.some((event) => event.type === ("text.delta" as string)),
    ).toBe(false)
    // The listener of one run hears no other run.
    const other = await executor.submit({
      agentId: "plain",
      trigger: manualTrigger,
    })
    await executor.idle()
    stop()
    expect(heard).toHaveLength(ofFirstRun)
    expect(all.some((n) => n.type === "event" && n.runId === other.id)).toBe(
      true,
    )
    expect(
      all
        .filter((n) => n.type === "state" && n.run.id === run.id)
        .map((n) => (n.type === "state" ? n.run.state : null)),
    ).toEqual(["running", "succeeded"])
  })

  test("a listener that throws does not break the run", async () => {
    const executor = makeExecutor(fakeRunner())
    const run = await executor.submit({
      agentId: "plain",
      trigger: manualTrigger,
    })
    executor.subscribe(run.id, () => {
      throw new Error("listener failed")
    })
    await executor.idle()
    expect((await getRun(db, run.id))?.state).toBe("succeeded")
  })
})

describe("a store failure", () => {
  test("sends no event that is not stored, and fails the run", async () => {
    // The third insert into the log fails, as when the database drops.
    let inserts = 0
    const flaky = hookedDb(db, (text) => {
      if (/insert into "run_events"/i.test(text) && (inserts += 1) === 3) {
        throw new Error("disk full")
      }
    })
    const executor = createExecutor({
      db: flaky,
      runner: fakeRunner(),
      registry,
      liveRunLimit: 4,
      log: () => undefined,
    })
    const heard: number[] = []
    const run = await executor.submit({
      agentId: "plain",
      trigger: manualTrigger,
    })
    executor.subscribe(run.id, (event) => {
      if (isStored(event)) heard.push(event.seq)
    })
    await executor.idle()

    const stored = (await readEventsAfter(db, run.id, 0)).map((e) => e.seq)
    expect(heard).toEqual(stored)
    const after = await getRun(db, run.id)
    expect(after?.state).toBe("failed")
    expect(after?.failureMessage).toContain("disk full")
  })
})

describe("a run that does not succeed", () => {
  test("fails with the failed step when the result is an error", async () => {
    const runner = createFakeRunner({
      recordings: "error-max-turns",
      now: steppingClock(),
    })
    const { run, steps } = await finished(makeExecutor(runner), "demo")
    expect(run.state).toBe("failed")
    expect(run.failureMessage).toContain("error_max_turns")
    expect(run.failedStep).toBe(steps.at(-1)?.step ?? null)
    expect(run.failedStep).not.toBeNull()
    expect(run.resultSentence).toBeTruthy()
    expect(run.endedAt).not.toBeNull()
    expect(run.failureKind).toBe("result")
    expect(run.failureDetail).toBeNull()
  })

  test("a run with no valid result shows the last text of the model, and keeps the SDK error as the detail", async () => {
    const said =
      "The feeds key is empty. Add feed URLs with `agents store set daily-digest feeds '[...]'`."
    const sdk =
      "The run ended with error_max_structured_output_retries: too many tries"
    const runner = stubRunner(() => ({
      events: (async function* () {
        yield { seq: 1, type: "step.start", step: 1, kind: "text" } as const
        yield {
          seq: 2,
          type: "step.end",
          step: 1,
          kind: "text",
          status: "done",
          durationMs: 5,
          text: `  ${said}  `,
        } as const
      })(),
      outcome: Promise.resolve({
        ...emptyOutcome(),
        status: "failed",
        failure: {
          kind: "result",
          message: sdk,
          subtype: "error_max_structured_output_retries",
        },
        result: null,
      }),
      steer: () => ({ id: "s" }),
      removeSteer: async () => "not_found",
      interrupt: async () => undefined,
    }))
    const { run } = await finished(makeExecutor(runner), "plain")
    expect(run.state).toBe("failed")
    expect(run.failureKind).toBe("result")
    expect(run.failureMessage).toBe(said)
    expect(run.failureDetail).toBe(sdk)
    // The list row shows the words of the model, not the SDK code.
    expect(run.resultSentence).toBe(said)
  })

  test("fails before the first step when the tools do not match", async () => {
    // The echo agent has one tool, and the recording reports four.
    const runner = createFakeRunner({ recordings: "error-max-turns" })
    const { run } = await finished(makeExecutor(runner), "echo", "x")
    expect(run.state).toBe("failed")
    expect(run.failedStep).toBeNull()
    expect(run.failureMessage).toContain("do not match")
  })

  test("turns a throw of the runner into a failed run", async () => {
    const runner = stubRunner(() => {
      throw new Error("no credential")
    })
    const { run } = await finished(makeExecutor(runner), "plain")
    expect(run.state).toBe("failed")
    expect(run.failedStep).toBeNull()
    expect(run.failureMessage).toContain("no credential")
    // Other failures keep their own kind and no detail.
    expect(run.failureKind).toBe("platform")
    expect(run.failureDetail).toBeNull()
  })

  // Bug: a run whose child died during a Bash call showed that call as
  // running, with a live time bar, after the run failed.
  test("stops the call that the death of the child cut off", async () => {
    const runner = stubRunner(() => ({
      events: (async function* () {
        yield {
          seq: 1,
          type: "step.start",
          step: 1,
          kind: "tool",
          toolName: "Bash",
          toolUseId: "toolu_cut",
        } as const
      })(),
      outcome: Promise.resolve({
        ...emptyOutcome(),
        status: "failed",
        failure: {
          kind: "process",
          message: "The child failed: Claude Code process exited with code 1",
          detail: null,
        },
        result: null,
      }),
      steer: () => ({ id: "s" }),
      removeSteer: async () => "not_found",
      interrupt: async () => undefined,
    }))
    const { run, steps } = await finished(makeExecutor(runner), "plain")
    expect(run.state).toBe("failed")
    expect(steps.map((s) => [s.step, s.status])).toEqual([[1, "stopped"]])
    const log = await readEventsAfter(db, run.id, 0)
    expect(
      log.filter((e) => e.type === "step.end").map((e) => [e.step, e.status]),
    ).toEqual([[1, "stopped"]])
  })

  test("turns a failing event stream into a failed run", async () => {
    const runner = stubRunner(() => ({
      events: (async function* () {
        yield* []
        throw new Error("stream broke")
      })(),
      outcome: Promise.resolve(emptyOutcome()),
      steer: () => ({ id: "s" }),
      removeSteer: async () => "not_found",
      interrupt: async () => undefined,
    }))
    const { run } = await finished(makeExecutor(runner), "plain")
    expect(run.state).toBe("failed")
    expect(run.failureMessage).toContain("stream broke")
  })

  test("fails a queued run whose agent is gone", async () => {
    const run = await createRun(db, {
      agentId: "removed-agent",
      trigger: manualTrigger,
      title: "Gone",
      pool: "api",
    })
    const executor = makeExecutor(fakeRunner())
    await executor.recover()
    await executor.idle()
    const read = await getRun(db, run.id)
    expect(read?.state).toBe("failed")
    expect(read?.failureMessage).toContain("removed-agent")
  })

  test("waits on a deferred call, saves the session and holds no slot", async () => {
    const watch = spy(fakeRunner(5))
    const executor = makeExecutor(watch.runner, { liveRunLimit: 1 })
    const asking = await executor.submit({
      agentId: "demo",
      trigger: manualTrigger,
    })
    const next = await executor.submit({
      agentId: "plain",
      trigger: manualTrigger,
    })
    await executor.idle()

    const waiting = await getRun(db, asking.id)
    expect(waiting?.state).toBe("waiting")
    expect(waiting?.sessionId).toBeTruthy()
    expect(waiting?.mapperState).toMatchObject({ nextSeq: expect.any(Number) })
    expect(waiting?.endedAt).toBeNull()
    // The second run ran to its end while the first one waited.
    expect((await getRun(db, next.id))?.state).toBe("succeeded")
    expect(watch.starts).toEqual([asking.id, next.id])
  })
})

describe("steers that the model never read", () => {
  test("a defer turns them into notes with their ids, for the answer", async () => {
    const executor = makeExecutor(fakeRunner(5))
    const seen: PlatformEvent[] = []
    let steered: ReturnType<Executor["steer"]> | null = null
    const run = await executor.submit({
      agentId: "demo",
      trigger: manualTrigger,
    })
    executor.subscribe(run.id, (event) => {
      seen.push(event)
      if (event.type === "tool.input" && steered === null) {
        steered = executor.steer(run.id, "Use the short form.")
      }
    })
    await executor.idle()
    const id = ((await steered) as { id: string } | null)?.id ?? ""
    expect(id).not.toBe("")
    expect((await getRun(db, run.id))?.state).toBe("waiting")
    const stored = await readEventsAfter(db, run.id, 0)
    const at = stored.findIndex((event) => event.type === "note")
    const note = stored[at]
    if (note === undefined) throw new Error("No note.")
    expect(note).toEqual({
      type: "note",
      id,
      text: "Use the short form.",
      seq: (stored[at - 1]?.seq ?? 0) + 1,
    })
    expect(stored[at - 1]?.type).toBe("result")
    // The approvals of the deferred calls come after the note.
    const after = stored.slice(at + 1)
    expect(after.length).toBeGreaterThan(0)
    expect(after.every((event) => event.type === "approval")).toBe(true)
    expect(seen.slice(-after.length - 1)).toEqual([note, ...after])
    // The resume starts after the last of them.
    expect((await getRun(db, run.id))?.mapperState).toMatchObject({
      nextSeq: (stored.at(-1)?.seq ?? 0) + 1,
    })
  })

  // Bug: a steer that Send now pushed again drops at the end of the run and
  // frees its upload, while the session holds its image.
  test("a steer that the model read before and Send now pushed again keeps its upload when it drops", async () => {
    const steerId = crypto.randomUUID()
    const ref = { id: "", name: "a.png", kind: "image" as const, bytes: 3 }
    const { promise: gate, resolve: open } = Promise.withResolvers<void>()
    const runner = stubRunner(() => ({
      events: (async function* () {
        yield { seq: 1, type: "steer", id: steerId, text: "Look." } as const
        yield { seq: 2, type: "steer.read", id: steerId } as const
      })(),
      outcome: gate.then(() => ({
        ...emptyOutcome(),
        undeliveredSteers: [{ id: steerId, text: "Look.", attachments: [ref] }],
      })),
      steer: () => ({ id: "s" }),
      removeSteer: async () => "not_found",
      interrupt: async () => undefined,
    }))
    const executor = makeExecutor(runner)
    const run = await executor.submit({
      agentId: "echo",
      trigger: manualTrigger,
    })
    const [row] = await db.query<{ id: string }>(
      `INSERT INTO attachments (run_id, steer_id, name, kind, media_type,
         width, height, bytes, sha256)
       VALUES ($1, $2, 'a.png', 'image', 'image/png', 1, 1, 3, 'x')
       RETURNING id`,
      [run.id, steerId],
    )
    open()
    await executor.idle()

    expect(
      await db.query("SELECT run_id FROM attachments WHERE id = $1", [row?.id]),
    ).toEqual([{ run_id: run.id }])
  })
})

describe("the live run limit", () => {
  test("keeps the runs above the limit queued and starts them in order", async () => {
    // No run can end before the gate opens, so the states hold still.
    let open = () => {}
    const gate = new Promise<void>((resolve) => (open = resolve))
    const inner = fakeRunner()
    const watch = spy({
      start(input) {
        const handle = inner.start(input)
        const events = (async function* () {
          await gate
          yield* handle.events
        })()
        return { ...handle, events }
      },
      resume: (input) => inner.resume(input),
    })
    const executor = makeExecutor(watch.runner, { liveRunLimit: 2 })
    const ids: string[] = []
    for (let index = 0; index < 5; index++) {
      const run = await executor.submit({
        agentId: "plain",
        trigger: manualTrigger,
      })
      ids.push(run.id)
    }

    try {
      // Right after the submits, 2 runs hold a slot and 3 wait. A run takes its
      // slot before its claim moves it, so the wait is for the second claim.
      while ((await getRun(db, ids[1] ?? ""))?.state !== "running") {
        await Bun.sleep(1)
      }
      const states = await Promise.all(ids.map((id) => getRun(db, id)))
      expect(states.map((run) => run?.state)).toEqual([
        "running",
        "running",
        "queued",
        "queued",
        "queued",
      ])
      expect(executor.slots()).toEqual({ live: 2, queued: 3 })
    } finally {
      // A closed gate would leave the runs live for the later tests.
      open()
    }
    await executor.idle()
    const done = await Promise.all(ids.map((id) => getRun(db, id)))
    expect(done.every((run) => run?.state === "succeeded")).toBe(true)
    expect(watch.starts).toEqual(ids)
    expect(watch.concurrent.max).toBe(2)
    expect(executor.slots()).toEqual({ live: 0, queued: 0 })
  })
})

describe("submit", () => {
  test("rejects an unknown agent and a placeholder", async () => {
    const executor = makeExecutor(fakeRunner())
    const unknown = executor.submit({ agentId: "nope", trigger: manualTrigger })
    await expect(unknown).rejects.toMatchObject({
      name: "RunRejectedError",
      reason: "unknown_agent",
    })
    const soon = executor.submit({ agentId: "later", trigger: manualTrigger })
    await expect(soon).rejects.toBeInstanceOf(RunRejectedError)
    await expect(soon).rejects.toMatchObject({ reason: "placeholder" })
  })

  test("rejects a run after close, and idle does not hang", async () => {
    const executor = makeExecutor(fakeRunner())
    await executor.close()
    await expect(
      executor.submit({ agentId: "plain", trigger: manualTrigger }),
    ).rejects.toMatchObject({ name: "RunRejectedError", reason: "closed" })
    await executor.idle()
  })

  // Bug: a GitHub 5xx, rate limit or timeout at the App installation lookup
  // throws a plain error, so the hook route answers 500 and the owner reads
  // nothing that says to try again.
  test("rejects as unavailable when the App lookup cannot decide, and stores no run", async () => {
    const coder = defineAgent({
      ...base,
      id: "coder",
      tools: [],
      workspace: { repository: "example/repo" },
    })
    const lookup = { fails: true }
    const executor = createExecutor({
      db,
      runner: fakeRunner(),
      registry: {
        ...registry,
        get: (id) => (id === coder.id ? coder : undefined),
      },
      liveRunLimit: 4,
      log: () => undefined,
      github: {
        installed: async () => {
          if (lookup.fails) throw new Error("GitHub answered 502.")
          return false
        },
        // No run starts, so no tool reaches GitHub.
        create: () => Promise.reject(new Error("Not used.")),
        moveBranch: () => Promise.reject(new Error("Not used.")),
        request: () => Promise.reject(new Error("Not used.")),
      },
    })
    const submit = () =>
      executor.submit({ agentId: coder.id, trigger: manualTrigger })

    await expect(submit()).rejects.toMatchObject({
      name: "RunRejectedError",
      reason: "unavailable",
    })
    lookup.fails = false
    await expect(submit()).rejects.toMatchObject({ reason: "not_installed" })
    expect(
      await db.query(
        "SELECT count(*)::int AS n FROM runs WHERE agent_id = $1",
        [coder.id],
      ),
    ).toEqual([{ n: 0 }])
  })

  test("returns the queued record with the number of the agent", async () => {
    const executor = makeExecutor(fakeRunner())
    const first = await executor.submit({
      agentId: "plain",
      trigger: manualTrigger,
    })
    const second = await executor.submit({
      agentId: "plain",
      trigger: manualTrigger,
    })
    await executor.idle()
    expect(first.state).toBe("queued")
    expect(second.number).toBe(first.number + 1)
  })
})

describe("recover", () => {
  test("recovers the running runs first, then starts the queued runs in creation order", async () => {
    const queued: string[] = []
    for (let index = 0; index < 3; index++) {
      const run = await createRun(db, {
        agentId: "plain",
        trigger: manualTrigger,
        title: `Queued ${index}`,
        pool: "plan",
      })
      queued.push(run.id)
    }
    // A run that a crash cut off before its first event.
    const crashed = await createRun(db, {
      agentId: "plain",
      trigger: manualTrigger,
      title: "Crashed",
      pool: "plan",
    })
    await db.query("UPDATE runs SET state = 'running' WHERE id = $1", [
      crashed.id,
    ])

    const watch = spy(fakeRunner(5))
    const executor = makeExecutor(watch.runner, { liveRunLimit: 1 })
    const report = await executor.recover()
    await executor.idle()

    expect(report.requeued).toEqual(queued)
    expect(report.recovered).toContain(crashed.id)
    const order = watch.starts.filter(
      (id) => id === crashed.id || queued.includes(id),
    )
    expect(order).toEqual([crashed.id, ...queued])
    for (const id of [crashed.id, ...queued])
      expect((await getRun(db, id))?.state).toBe("succeeded")
  })

  test("a second call does not start a run twice", async () => {
    const run = await createRun(db, {
      agentId: "plain",
      trigger: manualTrigger,
      title: "Once",
      pool: "plan",
    })
    const watch = spy(fakeRunner(10))
    const executor = makeExecutor(watch.runner)
    await executor.recover()
    await executor.recover()
    await executor.idle()
    expect(watch.starts.filter((id) => id === run.id)).toHaveLength(1)
  })
})

describe("an agent whose tool needs a credential that is not set", () => {
  test("is broken when the service loads it, and starts no run", async () => {
    // One variable is set. Each other variable of the two shipped tools is not.
    const loaded = await loadRegistry(
      join(import.meta.dir, "../../tests/fixtures/broken-agents"),
      { CLOUDFLARE_ACCOUNT_ID: "example" },
    )
    expect(loaded.missingEnv?.("ci-reader")).toEqual([
      ...githubAppVariables,
      "CLOUDFLARE_BUILDS_READ_TOKEN",
    ])

    const executor = createExecutor({
      db,
      runner: fakeRunner(),
      registry: loaded,
      liveRunLimit: 1,
      log: () => undefined,
    })
    await expect(
      executor.submit({ agentId: "ci-reader", trigger: manualTrigger }),
    ).rejects.toMatchObject({ reason: "missing_env" })
    const rows = await db.query(
      "SELECT id FROM runs WHERE agent_id = 'ci-reader'",
    )
    expect(rows).toEqual([])
  })

  test("fails a run left from an earlier start, with no model call", async () => {
    const run = await createRun(db, {
      agentId: "plain",
      trigger: manualTrigger,
      title: "Left over",
      pool: "plan",
    })
    const watch = spy(fakeRunner())
    const executor = createExecutor({
      db,
      runner: watch.runner,
      registry: {
        ...registry,
        missingEnv: (id) => (id === "plain" ? ["EXAMPLE_TOKEN"] : []),
      },
      liveRunLimit: 1,
      log: () => undefined,
    })
    await executor.recover()
    await executor.idle()

    const failed = await getRun(db, run.id)
    expect(failed?.state).toBe("failed")
    expect(failed?.failureKind).toBe("start")
    expect(failed?.failureMessage).toContain("EXAMPLE_TOKEN")
    expect(watch.starts).not.toContain(run.id)
  })
})

// Bug: "a message /clear wipes the session of the run" (interactive session
// spec 9). The first message and each steer go through the slash rule.
describe("the slash rule of a run", () => {
  // A runner that records the first message and each steer of one run.
  async function slashRun(
    open: ReadonlySet<string> | null,
    input: string,
    names: () => Promise<ReadonlySet<string>> = async () => open ?? new Set(),
  ) {
    const skills: SkillLists = {
      ofAgent: () => Promise.reject(new Error("Not in this test.")),
      ofRun: () => Promise.reject(new Error("Not in this test.")),
      open: async () => open,
      names,
      ofAgentOnly: () => new Set(),
      close: () => undefined,
    }
    const prompts: string[] = []
    const steers: string[] = []
    const end = Promise.withResolvers<RunOutcome>()
    const started = Promise.withResolvers<void>()
    const runner = stubRunner(() => {
      throw new Error("No resume in this test.")
    })
    runner.start = (start) => {
      prompts.push(start.agent.prompt(start.context))
      started.resolve()
      return {
        events: (async function* () {})(),
        outcome: end.promise,
        steer: (text) => {
          steers.push(text)
          return { id: `steer-${steers.length}` }
        },
        removeSteer: async () => "not_found",
        interrupt: async () => undefined,
      }
    }
    const executor = makeExecutor(runner, { skills })
    const run = await executor.submit({
      agentId: "chat",
      trigger: manualTrigger,
      input,
    })
    await started.promise
    return {
      prompts,
      steers,
      executor,
      async stored() {
        end.resolve(emptyOutcome())
        await executor.idle()
        return (await getRun(db, run.id))?.input
      },
      runId: run.id,
    }
  }

  test("sends a built-in command as text at the start and in a steer, and a skill of the repository as a call", async () => {
    const run = await slashRun(new Set(["marker"]), "/clear")
    await run.executor.steer(run.runId, "/compact")
    await run.executor.steer(run.runId, "/marker go")

    expect(await run.stored()).toBe(" /clear")
    expect(run.prompts).toEqual([" /clear"])
    expect(run.steers).toEqual([" /compact", "/marker go"])
  })

  test("keeps the order of the steers while a / steer reads the skill list again", async () => {
    // Bug: a plain steer reached the model before a /marker steer that waited
    // for a slow read of the skill list.
    const read = Promise.withResolvers<ReadonlySet<string>>()
    const run = await slashRun(null, "start", () => read.promise)
    const first = run.executor.steer(run.runId, "/marker go")
    const second = run.executor.steer(run.runId, "and check the tests")
    read.resolve(new Set(["marker"]))
    await Promise.all([first, second])
    await run.stored()

    expect(run.steers).toEqual(["/marker go", "and check the tests"])
  })

  test("keeps the input of the owner when the skill list cannot be read", async () => {
    // Bug: a short mirror failure at the start stores a skill call as text,
    // so a retry never runs the skill.
    const run = await slashRun(null, "/marker go")

    expect(await run.stored()).toBe("/marker go")
    expect(run.prompts).toEqual([" /marker go"])
  })
})
