// Recovery of a run with a workspace (M4 6.5, criteria 37, 38, 39) on a real
// Postgres and the fake sandbox. A crash, a reboot or a stop for a deploy
// cuts a stream off during a call of a tool that works in the sandbox. The
// next start checks the record of the call in the sandbox and resumes the run
// with no user action: no command runs two times, and no command makes the run
// wait for the owner. The races run on deferred promises, never on sleeps.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { z } from "zod"

import { listApprovals } from "../db/approvals"
import { getToolCall } from "../db/ledger"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  appendEvents,
  nextEventSeq,
  createRun,
  getRun,
  getRunningMs,
  moveRun,
  upsertStep,
} from "../db/runs"
import {
  createLedger,
  createToolCaller,
  forgetRunningCalls,
} from "../runtime/ledger"
import {
  createFakeSandbox,
  type FakeCommandResult,
  type Sandbox,
} from "../sandbox"
import { follow, sandboxOf, type Ended } from "../tools/sandbox"
import { createExecutor, timeLimitMessage, type Executor } from "./executor"
import { recoveryPrompt, workspaceLine } from "./recovery"
import { createWorkspaces } from "./workspace"
import {
  defineAgent,
  defineTool,
  manual,
  ReconcileError,
  toSdkName,
  type ToolSandbox,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { resetDb } from "@/platform/testing/reset-db"
import { fakeMirrors, untilStopped } from "@/tests/support/mirrors"

import type { JsonObject, StoredEvent } from "@jrnxf/agents/chat/protocol"

import type { Registry } from "../registry"
import type { Mirrors } from "../repo/mirror"
import type { MapperState } from "../runtime/map-events"
import type {
  ResumeRunInput,
  RunHandle,
  RunOutcome,
  Runner,
} from "../runtime/runner"

let postgres: TestPostgres
// Each test starts with empty tables, so recover() finds only its run.
let db: Db
const opened: Db[] = []

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  for (const one of opened.splice(0)) await one.close()
  await postgres.stop()
})

async function freshDb(): Promise<void> {
  db = createDb(postgres.url)
  opened.push(db)
  await resetDb(db)
}

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }

function deferred<T = void>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

// A promise that never ends stands for the process that died in the call.
const never = new Promise<never>(() => undefined)

const limitSec = 90

function answer(status: Ended): string {
  const end = status.state === "lost" ? "lost" : `exit ${status.exitCode}`
  return `${end}\n${status.output}`
}

// Runs one command in the sandbox of the run, and checks its record after a
// crash. No tool of the platform runs a command of the model, so the test has
// its own.
const command = defineTool({
  name: "box.run",
  description: "Runs one command in the sandbox of the run.",
  effect: "write",
  needsSandbox: true,
  input: z.object({ command: z.string() }),
  reconcile: async (context) => {
    const sandbox = sandboxOf("box.run", context)
    const callId = context.toolCall.id
    try {
      if ((await sandbox.status(callId)).state === "none") return null
      return answer(
        await follow(sandbox, callId, limitSec, { signal: context.signal }),
      )
    } catch (error) {
      // A stop for a deploy leaves the call open for the next start.
      if (context.signal?.aborted) throw error
      throw new ReconcileError(
        error instanceof Error ? error.message : String(error),
      )
    }
  },
  handler: async (input, context) => {
    const sandbox = sandboxOf("box.run", context)
    const callId = context.toolCall.id
    await sandbox.exec(callId, input.command, { timeoutSeconds: limitSec })
    return answer(await follow(sandbox, callId, limitSec))
  },
})

const coder = defineAgent({
  id: "ws-coder",
  description: "An agent for the recovery tests.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  title: () => "Coding run",
  prompt: () => "Do the work.",
  workspace: {
    repository: "example/repo",
    // The test has no egress proxy.
    maxNetwork: "none",
  },
  tools: [command],
  limits: { maxTurns: 4 },
})

const registry: Registry = {
  list: () => [coder],
  agents: () => [coder],
  get: (id) => (id === coder.id ? coder : undefined),
  getAgent: (id) => (id === coder.id ? coder : undefined),
  source: () => undefined,
}

const sessionId = "00000000-0000-4000-8000-0000000000a1"

// A run that a crash left in `running`, with the workspace that its first
// stream made, and a log up to the start of the tool step of `toolUseId`.
async function crashedRun(
  sandbox: Sandbox,
  toolName: string,
  toolUseId: string,
): Promise<{ runId: string; bound: ToolSandbox }> {
  const run = await createRun(db, {
    agentId: coder.id,
    trigger: { kind: "manual" },
    title: "Coding run",
    pool: "plan",
  })
  await moveRun(db, run.id, "running")
  const workspaces = createWorkspaces({
    db,
    sandbox,
    mirrors: fakeMirrors().mirrors,
    now: () => new Date(),
    log: () => undefined,
    keepDays: 7,
  })
  const opened = await workspaces.open(run, coder)
  if (opened === undefined) throw new Error("The agent has no workspace.")
  const bound = opened.sandbox
  // After the sandbox event of the open.
  const first = await nextEventSeq(db, run.id)
  const events: StoredEvent[] = [
    {
      type: "run.start",
      model: "claude-haiku-5-5",
      tools: [],
      sessionId,
      resumed: false,
      seq: first,
    },
    {
      type: "step.start",
      step: 1,
      kind: "tool",
      toolName: toSdkName(toolName),
      toolUseId,
      seq: first + 1,
    },
  ]
  for (const event of events) {
    await appendEvents(db, run.id, [event])
    if (event.type === "step.start") {
      await upsertStep(db, run.id, {
        step: event.step,
        kind: event.kind,
        status: "running",
        toolName,
        toolUseId: event.toolUseId,
      })
    }
  }
  return { runId: run.id, bound }
}

// One call of a tool through the ledger, as the stream makes it. Its
// process dies at `dieAt`: before the exec, so the command never starts, or
// after it, so the command goes on with no one to follow it. The promise
// resolves when the process is dead.
async function killedCall(
  runId: string,
  bound: ToolSandbox,
  toolName: string,
  input: JsonObject,
  toolUseId: string,
  dieAt: "exec" | "status",
): Promise<void> {
  const tool = coder.tools.find((one) => one.name === toolName)
  if (tool === undefined) throw new Error(`No tool ${toolName}.`)
  const dead = deferred()
  const dying: ToolSandbox = {
    ...bound,
    exec: async (...args) => {
      if (dieAt === "exec") {
        dead.resolve()
        return never
      }
      await bound.exec(...args)
    },
    status: async (callId) => {
      if (dieAt === "status") {
        dead.resolve()
        return never
      }
      return bound.status(callId)
    },
  }
  const caller = createToolCaller({
    ledger: createLedger(db),
    run: { id: runId },
    agent: { id: coder.id },
    sandbox: dying,
  })
  void caller({ tool, toolUseId, input, parsed: tool.input.parse(input) })
  await dead.promise
  forgetRunningCalls()
}

// A runner whose resumed stream ends at once. It keeps the input of each
// resume, so a test reads the first message that the model got.
function scriptedRunner(): { resumes: ResumeRunInput[]; runner: Runner } {
  const resumes: ResumeRunInput[] = []
  const handle = (session: string, state: MapperState): RunHandle => {
    let seq = state.nextSeq
    const start = {
      type: "run.start" as const,
      model: "claude-haiku-5-5",
      tools: [],
      sessionId: session,
      resumed: true,
      seq: seq++,
    }
    const end = {
      type: "result" as const,
      status: "success" as const,
      subtype: "success",
      stopReason: "end_turn",
      terminalReason: null,
      totalCostUsd: 0.01,
      costIsEstimate: true as const,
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
      seq: seq++,
    }
    const outcome: RunOutcome = {
      status: "finished",
      result: end,
      sessionId: session,
      mapperState: { ...state, nextSeq: seq, waitingTools: [] },
      undeliveredSteers: [],
    }
    return {
      events: (async function* () {
        yield start
        yield end
      })(),
      outcome: Promise.resolve(outcome),
      steer: () => ({ id: "steer" }),
      removeSteer: async () => "not_found",
      interrupt: async () => undefined,
    }
  }
  return {
    resumes,
    runner: {
      start() {
        throw new Error("A recovered run must resume, not start.")
      },
      resume(input) {
        resumes.push(input)
        return handle(input.sessionId, input.mapperState)
      },
    },
  }
}

// The fake sandbox, with each command that it started. A run that succeeds
// removes its volume, and the record of its commands with it.
function fakeSandbox(result: FakeCommandResult = { exitCode: 0 }) {
  const ran: string[] = []
  const sandbox = createFakeSandbox({
    script: ({ command }) => {
      ran.push(command)
      return result
    },
  })
  return { sandbox, ran }
}

function executorWith(
  runner: Runner,
  sandbox: Sandbox,
  mirrors: Mirrors = fakeMirrors().mirrors,
): Executor {
  return createExecutor({
    db,
    runner,
    registry,
    liveRunLimit: 2,
    sandbox,
    mirrors,
    log: () => undefined,
  })
}

// The next start of the service: it recovers the run and runs it to its end.
async function nextStart(sandbox: Sandbox) {
  const script = scriptedRunner()
  const executor = executorWith(script.runner, sandbox)
  await executor.recover()
  await executor.idle()
  await executor.close()
  return script
}

// What every row of the table shares: the run went on with no user action,
// no approval, and the first message has the workspace line.
async function expectResumedAlone(runId: string, prompt: string | undefined) {
  expect(await listApprovals(db, runId)).toEqual([])
  expect((await getRun(db, runId))?.state).toBe("succeeded")
  expect(prompt).toContain(workspaceLine)
  expect(prompt).toContain(recoveryPrompt)
}

describe("recovery of a command in the sandbox (M4 6.5)", () => {
  test("a command that ended during the crash gives the model its real result, and does not run again (37)", async () => {
    await freshDb()
    const { sandbox, ran } = fakeSandbox({
      state: "running",
      output: "ok 12 tests\n",
    })
    const { runId, bound } = await crashedRun(sandbox, "box.run", "toolu_test")
    await killedCall(
      runId,
      bound,
      "box.run",
      { command: "bun test" },
      "toolu_test",
      "status",
    )
    // The command ends while the service is down.
    sandbox.finish(runId, "toolu_test", 0, "pass\n")

    const script = await nextStart(sandbox)

    const prompt = script.resumes[0]?.prompt
    await expectResumedAlone(runId, prompt)
    expect(prompt).toContain(
      "The tool checked. Its result: exit 0\nok 12 tests\npass",
    )
    expect(ran).toHaveLength(1)
    expect(await getToolCall(db, runId, "toolu_test")).toMatchObject({
      state: "done",
      source: "reconcile",
    })
  })

  test("a command that still runs: the recovery waits for its end, and the model gets it", async () => {
    await freshDb()
    const { sandbox, ran } = fakeSandbox({
      state: "running",
      output: "building\n",
    })
    const { runId, bound } = await crashedRun(sandbox, "box.run", "toolu_build")
    await killedCall(
      runId,
      bound,
      "box.run",
      { command: "bun run build" },
      "toolu_build",
      "status",
    )
    // The recovery looks at the record while the command runs, and the
    // command ends after that.
    const looked = deferred()
    const watched: Sandbox = {
      ...sandbox,
      status: async (id, callId) => {
        const status = await sandbox.status(id, callId)
        if (status.state === "running") looked.resolve()
        return status
      },
    }
    void looked.promise.then(() =>
      sandbox.finish(runId, "toolu_build", 2, "error: no main\n"),
    )

    const script = await nextStart(watched)

    const prompt = script.resumes[0]?.prompt
    await expectResumedAlone(runId, prompt)
    expect(prompt).toContain(
      "The tool checked. Its result: exit 2\nbuilding\nerror: no main",
    )
    expect(ran).toHaveLength(1)
  })

  test("a reboot during a command: the model learns that it was killed, and its files are in the workspace (38)", async () => {
    await freshDb()
    const { sandbox, ran } = fakeSandbox({
      state: "running",
      output: "step 1\n",
    })
    const { runId, bound } = await crashedRun(sandbox, "box.run", "toolu_gen")
    await killedCall(
      runId,
      bound,
      "box.run",
      { command: "./gen.sh" },
      "toolu_gen",
      "status",
    )
    await bound.writeFile("/work/repo/out.txt", new TextEncoder().encode("1"))
    // The host stops: the container stops with every process in it.
    await sandbox.stop(runId)

    // The end of the run removes the container, so the test reads the file
    // just before that.
    let kept: Uint8Array | undefined
    const reading: Sandbox = {
      ...sandbox,
      removeContainer: async (id) => {
        kept = await sandbox.readFile(id, "/work/repo/out.txt")
        await sandbox.removeContainer(id)
      },
    }

    const script = await nextStart(reading)

    const prompt = script.resumes[0]?.prompt
    await expectResumedAlone(runId, prompt)
    expect(prompt).toContain("The tool checked. Its result: lost")
    expect(prompt).toContain("step 1")
    expect(ran).toHaveLength(1)
    expect(new TextDecoder().decode(kept)).toBe("1")
    expect(await getToolCall(db, runId, "toolu_gen")).toMatchObject({
      state: "done",
      source: "reconcile",
    })
  })

  test("a command that never started: the model may call it again, and nothing ran", async () => {
    await freshDb()
    const { sandbox, ran } = fakeSandbox()
    const { runId, bound } = await crashedRun(sandbox, "box.run", "toolu_lint")
    await killedCall(
      runId,
      bound,
      "box.run",
      { command: "bun run lint" },
      "toolu_lint",
      "exec",
    )

    const script = await nextStart(sandbox)

    const prompt = script.resumes[0]?.prompt
    await expectResumedAlone(runId, prompt)
    expect(prompt).toContain("It did not take effect.")
    expect(ran).toEqual([])
    expect((await getToolCall(db, runId, "toolu_lint"))?.state).toBe(
      "not_applied",
    )
  })

  test("a sandbox that fails during the check fails the call and the run, and asks no owner", async () => {
    await freshDb()
    const { sandbox, ran } = fakeSandbox({ state: "running" })
    const { runId, bound } = await crashedRun(sandbox, "box.run", "toolu_down")
    await killedCall(
      runId,
      bound,
      "box.run",
      { command: "make" },
      "toolu_down",
      "status",
    )
    const broken: Sandbox = {
      ...sandbox,
      status: async () => {
        throw new Error("the status of the sandbox failed (125): no such pid")
      },
    }

    const script = await nextStart(broken)

    expect(script.resumes).toEqual([])
    expect(ran).toHaveLength(1)
    expect(await listApprovals(db, runId)).toEqual([])
    expect(await getRun(db, runId)).toMatchObject({
      state: "failed",
      resultSentence: expect.stringContaining("no such pid"),
    })
    expect(await getToolCall(db, runId, "toolu_down")).toMatchObject({
      state: "failed",
      source: "reconcile",
    })
  })

  test("a stop for a deploy during the recovery wait leaves the command running, and the next start gets its end", async () => {
    await freshDb()
    const { sandbox, ran } = fakeSandbox({ state: "running", output: "slow\n" })
    const { runId, bound } = await crashedRun(sandbox, "box.run", "toolu_slow")
    await killedCall(
      runId,
      bound,
      "box.run",
      { command: "sleep 100" },
      "toolu_slow",
      "status",
    )
    const looked = deferred()
    const watched: Sandbox = {
      ...sandbox,
      status: async (id, callId) => {
        looked.resolve()
        return sandbox.status(id, callId)
      },
    }
    const first = executorWith(scriptedRunner().runner, watched)
    await first.recover()
    await looked.promise

    await first.suspend()

    expect((await getRun(db, runId))?.state).toBe("running")
    expect(sandbox.state(runId)).toBe("running")
    expect((await sandbox.status(runId, "toolu_slow")).state).toBe("running")
    expect((await getToolCall(db, runId, "toolu_slow"))?.state).toBe("started")

    sandbox.finish(runId, "toolu_slow", 0, "done\n")
    const script = await nextStart(sandbox)

    const prompt = script.resumes[0]?.prompt
    await expectResumedAlone(runId, prompt)
    expect(prompt).toContain("The tool checked. Its result: exit 0")
    expect(ran).toHaveLength(1)
  })
})

describe("the workspace at a recovery", () => {
  test("the running time of a stream that a crash cut off counts toward the time limit", async () => {
    await freshDb()
    const { sandbox } = fakeSandbox()
    const { runId } = await crashedRun(sandbox, "box.run", "toolu_none")
    // The cut-off stream began ten minutes before its last event. Count from
    // that event, not from now(): the event was written before this update.
    await db.query(
      `UPDATE runs SET running_since = (SELECT max(created_at) FROM run_events
         WHERE run_id = $1) - interval '10 minutes' WHERE id = $1`,
      [runId],
    )

    await nextStart(sandbox)

    expect(await getRunningMs(db, runId)).toBeGreaterThanOrEqual(600_000)
  })

  test("the time limit stops a recovery that waits for a command, and the run fails with the limit", async () => {
    await freshDb()
    const { sandbox } = fakeSandbox({ state: "running", output: "slow\n" })
    const { runId, bound } = await crashedRun(sandbox, "box.run", "toolu_long")
    await killedCall(
      runId,
      bound,
      "box.run",
      { command: "sleep 600" },
      "toolu_long",
      "status",
    )
    // The run has 200 ms of running time left, and its command never ends.
    await db.query("UPDATE runs SET running_ms = $2 WHERE id = $1", [
      runId,
      60 * 60_000 - 200,
    ])
    const script = scriptedRunner()
    const executor = executorWith(script.runner, sandbox)
    try {
      await executor.recover()
      const ended = await Promise.race([
        executor.idle().then(() => true),
        new Promise<false>((done) => setTimeout(() => done(false), 3000)),
      ])

      expect(ended).toBe(true)
      expect(await getRun(db, runId)).toMatchObject({
        state: "failed",
        failureMessage: timeLimitMessage(60),
      })
      expect(script.resumes).toEqual([])
    } finally {
      await executor.suspend()
    }
  })

  test("a resume whose volume is gone tells the model that the workspace is new", async () => {
    await freshDb()
    const { sandbox } = fakeSandbox()
    const { runId, bound } = await crashedRun(sandbox, "box.run", "toolu_lost")
    await killedCall(
      runId,
      bound,
      "box.run",
      { command: "true" },
      "toolu_lost",
      "exec",
    )
    await sandbox.remove(runId)

    const script = await nextStart(sandbox)

    const prompt = script.resumes[0]?.prompt
    expect(prompt).toContain("The workspace of this run was lost")
    expect(prompt).not.toContain(workspaceLine)
    expect((await getRun(db, runId))?.state).toBe("succeeded")
  })

  // Bug: a stop for a deploy cuts off the clone into a new volume, and the
  // model then goes on as if its files were there.
  test("a stop during the clone of a new volume: the model still learns that the workspace is new", async () => {
    await freshDb()
    const { sandbox } = fakeSandbox()
    const { runId, bound } = await crashedRun(sandbox, "box.run", "toolu_again")
    await killedCall(
      runId,
      bound,
      "box.run",
      { command: "true" },
      "toolu_again",
      "exec",
    )
    await sandbox.remove(runId)
    const cloning = deferred()
    const slow = fakeMirrors({
      cloning: (signal) => {
        cloning.resolve()
        return untilStopped(signal)
      },
    })
    const first = executorWith(scriptedRunner().runner, sandbox, slow.mirrors)
    await first.recover()
    await cloning.promise
    await first.suspend()

    const script = await nextStart(sandbox)

    const prompt = script.resumes[0]?.prompt
    expect(prompt).toContain("The workspace of this run was lost")
    expect(prompt).not.toContain(workspaceLine)
  }, 10_000)
})
