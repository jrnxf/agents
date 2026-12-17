// A run whose `claude` runs in the container of its run (M4 6.3, 6.5,
// design B), on a real Postgres, the fake sandbox and a fake model proxy.
// The fake runner plays the defer-allow recordings, with the built-in tools
// of `claude` in their system:init line. A demo tool that asks the owner
// stands in for pr.open. No model runs.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { createApprovals } from "../controls/approvals"
import { createCanceller } from "../controls/cancel"
import { listApprovals } from "../db/approvals"
import { migrate } from "../db/migrate"
import { insertModelRequest } from "../db/model-requests"
import { createDb, type Db } from "../db/pool"
import {
  appendEvents,
  nextEventSeq,
  createRun,
  getRun,
  moveRun,
  readEventsAfter,
} from "../db/runs"
import { getWorkspace, setWorkspaceSession } from "../db/workspaces"
import { createRunExtras } from "../http/routes/run-extras"
import {
  createFakeModelProxy,
  type FakeModelProxy as ModelProxy,
} from "../model-proxy/fake"
import { defaultLimits } from "../profile/limits"
import { bundledCliVersion } from "../runtime/child-detail"
import { createFakeRunner } from "../runtime/fake-runner"
import {
  builtinInitNames,
  CLAUDE_HOME,
  CLAUDE_PATH,
  REPO_DIR,
  sandboxRecoveryPrompt,
} from "../runtime/sandboxed"
import {
  createFakeSandbox,
  type FakeSandbox,
  type AttachedProcess,
  type AttachOptions,
  type Sandbox,
  type SandboxMemory,
} from "../sandbox"
import { createExecutor } from "./executor"
import { createWorkspaces } from "./workspace"
import { defineAgent, defineTool, manual, type Agent } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fakeMirrors } from "@/tests/support/mirrors"

import type { Registry } from "../registry"
import type {
  ResumeRunInput,
  RunHandle,
  RunOutcome,
  Runner,
} from "../runtime/runner"

let postgres: TestPostgres
let db: Db
let fixtureDir: string

// The session of the recordings.
const sessionId = "00000000-0000-4000-8000-000000000001"

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  // The defer-allow recordings, with the built-in tools in system:init, as
  // `claude` in the container lists them.
  fixtureDir = await mkdtemp(join(tmpdir(), "sandboxed-fixtures-"))
  const source = join(import.meta.dir, "../../tests/fixtures/sdk")
  for (const name of await readdir(source)) {
    if (!name.startsWith("defer-allow.")) continue
    const lines = (await readFile(join(source, name), "utf8"))
      .split("\n")
      .map((line) => {
        if (!line.includes('"subtype":"init"')) return line
        const init = JSON.parse(line) as { tools: string[] }
        init.tools = [...init.tools, ...builtinInitNames("none")]
        return JSON.stringify(init)
      })
    await writeFile(join(fixtureDir, name), lines.join("\n"))
    if (name !== "defer-allow.resume.jsonl") continue
    // The resume of a run whose last request the model proxy refused:
    // `claude` ends with an error result (M4 3.1).
    const refused = lines.map((line) => {
      if (!line.includes('"stop_reason":"end_turn"')) return line
      const result = JSON.parse(line) as Record<string, unknown>
      if (result.type !== "result") return line
      return JSON.stringify({ ...result, is_error: true })
    })
    await writeFile(
      join(fixtureDir, "defer-allow.refused.jsonl"),
      refused.join("\n"),
    )
  }
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db.close()
  await postgres.stop()
  await rm(fixtureDir, { recursive: true, force: true })
})

const demoTool = (name: string, effect: "read" | "write") =>
  defineTool({
    name,
    description: `The ${name} tool.`,
    effect,
    input: z.object({ name: z.string() }),
    handler: async () => "done",
  })

// An agent with a workspace, so `claude` runs in the container.
const coderDefinition = {
  id: "sb-coder",
  description: "An agent for the sandbox tests.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  title: () => "Sandbox run",
  prompt: () => "Do the work.",
  workspace: {
    repository: "example/repo",
    // The test has no egress proxy.
    maxNetwork: "none",
  },
  tools: [
    demoTool("demo.add_event", "write"),
    demoTool("demo.read_note", "read"),
    demoTool("demo.save_note", "write"),
    demoTool("demo.send_mail", "write"),
  ],
  limits: { maxTurns: 6, maxMinutes: 1 },
} as const
const coder = defineAgent(coderDefinition)
// The same agent with its own weekly budget, for a test that needs the
// budget of the service and no spend of the other tests.
const budgetCoder = defineAgent({
  ...coderDefinition,
  id: "sb-budget-coder",
  tools: [...coder.tools],
})

const agents: Agent[] = [coder, budgetCoder]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

type Attach = {
  runId: string
  command: readonly string[]
  options: AttachOptions
  process: AttachedProcess
}

// The fake sandbox with the image of the pinned `claude`, and a log of each
// kill and attach, in order.
function spySandbox(version = bundledCliVersion()) {
  const fake = createFakeSandbox({ claudeVersion: version })
  const order: string[] = []
  const attached: Attach[] = []
  const sandbox: Sandbox = {
    ...fake,
    kill: async (runId) => {
      order.push("kill")
      await fake.kill(runId)
    },
    attach: (runId, command, options) => {
      order.push("attach")
      const process = fake.attach(runId, command, options)
      attached.push({ runId, command, options, process })
      return process
    },
  }
  // Each attach, also after the volume and its record went.
  const attaches = (runId: string) =>
    attached.filter((one) => one.runId === runId)
  return { fake, sandbox, order, attaches }
}

function setup(version?: string | null, resume = "defer-allow.resume") {
  const spy = spySandbox(version ?? undefined)
  if (version === null) spy.fake.setClaudeVersion(null)
  const proxy = createFakeModelProxy()
  const executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    sandbox: spy.sandbox,
    mirrors: fakeMirrors().mirrors,
    modelProxy: proxy,
    runner: createFakeRunner({
      recordings: () => ({
        start: "defer-allow.start",
        resumes: [resume],
      }),
      fixtureDir,
      delayMs: 0,
      runTools: true,
    }),
  })
  return { ...spy, proxy, executor }
}

const trigger = { kind: "manual" } as const

async function waitFor(check: () => Promise<boolean>, what: string) {
  const deadline = Date.now() + 10_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(10)
  }
}

const ended = (process: AttachedProcess | undefined) =>
  process !== undefined &&
  (process.exitCode !== null || process.signalCode !== null)

// The command after the `sh -c` that makes the home folders.
const claudeCommand = (all: Attach[], index: number) =>
  all[index]?.command.slice(3)

describe("a run whose claude runs in its sandbox", () => {
  // Bug: claude starts on the host, or in the container with the env of the
  // service, or the resume starts a new session beside an old claude.
  test("starts claude in its container, waits at a deferred call, and resumes the same session there", async () => {
    const { executor, fake, proxy, order, attaches } = setup()
    const submitted = await executor.submit({ agentId: coder.id, trigger })
    await executor.idle()
    const runId = submitted.id

    expect((await getRun(db, runId))?.state).toBe("waiting")
    const [first] = attaches(runId)
    expect(claudeCommand(attaches(runId), 0)).toEqual([CLAUDE_PATH])
    expect(first?.options.cwd).toBe(REPO_DIR)
    expect(first?.options.env).toMatchObject({
      HOME: CLAUDE_HOME,
      ANTHROPIC_BASE_URL: "http://127.0.0.1:3129",
      ANTHROPIC_API_KEY: "proxy-managed",
      ANTHROPIC_SMALL_FAST_MODEL: coder.model,
    })
    // The run waits with no live claude and no open proxy.
    expect(ended(first?.process)).toBe(true)
    expect(fake.state(runId)).toBe("stopped")
    expect(proxy.openRuns()).toEqual([])
    expect((await getWorkspace(db, runId))?.sessionId).toBe(sessionId)
    expect(proxy.runs.get(runId)).toEqual({
      agentId: coder.id,
      pool: "plan",
      models: [coder.model],
      maxUsd: 5,
      network: "none",
    })

    const [approval] = await listApprovals(db, runId)
    if (approval === undefined) throw new Error("The run has no approval.")
    await createApprovals({ db, executor }).answer(approval.id, {
      decision: "approve",
    })
    await waitFor(
      async () => (await getRun(db, runId))?.state === "succeeded",
      "the resumed run to succeed",
    )
    await executor.idle()

    expect(claudeCommand(attaches(runId), 1)).toEqual([
      CLAUDE_PATH,
      "--resume",
      sessionId,
    ])
    // A claude that outlived the stop dies before the new one starts.
    expect(order).toEqual(["attach", "kill", "attach"])
    // Bug: code in the sandbox forges a rate limit event, and its sample
    // steers the plan windows of every agent. Both recordings hold one.
    const events = await readEventsAfter(db, runId, 0)
    expect(events.some((e) => e.type === "rate_limit.sample")).toBe(false)
    expect(proxy.calls).toEqual([
      `open ${runId}`,
      `close ${runId}`,
      `close ${runId}`,
      `open ${runId}`,
      `close ${runId}`,
      `close ${runId}`,
    ])
  })

  // Bug: the chip says running while the container is stopped, or the
  // event of the sandbox takes the seq of a stream event, and the stream
  // event is lost.
  test("writes the state of the container at the open, the attach, a wait and the start after it", async () => {
    const { executor } = setup()
    const extras = createRunExtras({ registry, db })
    const submitted = await executor.submit({ agentId: coder.id, trigger })
    await executor.idle()
    const runId = submitted.id
    const container = async () => {
      const run = await getRun(db, runId)
      if (run === null) throw new Error("The run is gone.")
      const [api] = await extras([run])
      return api?.workspace?.container
    }

    expect(await container()).toBe("stopped")
    const [approval] = await listApprovals(db, runId)
    if (approval === undefined) throw new Error("The run has no approval.")
    await createApprovals({ db, executor }).answer(approval.id, {
      decision: "approve",
    })
    await waitFor(
      async () => (await getRun(db, runId))?.state === "succeeded",
      "the resumed run to succeed",
    )
    await executor.idle()

    const events = await readEventsAfter(db, runId, 0)
    expect(
      events.flatMap((event) =>
        event.type === "sandbox" ? [event.state] : [],
      ),
    ).toEqual(["starting", "running", "stopped", "starting", "running"])
    expect(events.filter((event) => event.type === "run.start")).toHaveLength(2)
    expect(events.map((event) => event.seq)).toEqual(
      events.map((_, index) => index + 1),
    )
    // The end removed the container.
    expect(await container()).toBeNull()
  })

  // Bug: at the end of a run, the sandbox chip says "Kept" with no
  // time until a reload. The end notice comes before the end keeps the row,
  // so the page needs a second notice to read the keep time.
  test("says when the end kept the workspace, after the end of the run", async () => {
    const { executor } = setup()
    const extras = createRunExtras({ registry, db })
    const seen: string[] = []
    let keptRead: Promise<string | null | undefined> | undefined
    const stop = executor.subscribeAll((notice) => {
      if (notice.type === "state") seen.push(`state ${notice.run.state}`)
      if (notice.type !== "workspace") return
      seen.push(`workspace ${notice.agentId}`)
      // What the page reads when the notice comes.
      keptRead = getRun(db, notice.runId).then(async (run) => {
        if (run === null) return undefined
        const [api] = await extras([run])
        return api?.workspace?.keepUntil
      })
    })
    try {
      const submitted = await executor.submit({ agentId: coder.id, trigger })
      await executor.idle()
      const [approval] = await listApprovals(db, submitted.id)
      if (approval === undefined) throw new Error("The run has no approval.")
      await createApprovals({ db, executor }).answer(approval.id, {
        decision: "approve",
      })
      await waitFor(
        async () => (await getRun(db, submitted.id))?.state === "succeeded",
        "the resumed run to succeed",
      )
      await executor.idle()
    } finally {
      stop()
    }
    expect(seen.slice(-2)).toEqual(["state succeeded", `workspace ${coder.id}`])
    expect(typeof (await keptRead)).toBe("string")
  })

  // A record of the model proxy, as the real proxy writes it.
  function proxyRecord(runId: string, costUsd: number) {
    return {
      requestId: crypto.randomUUID(),
      runId,
      path: "/v1/messages",
      model: coder.model,
      status: 200,
      refusal: null,
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd,
      durationMs: 1,
      error: null,
    }
  }

  // Bug: a run that the model proxy stops at its cap fails with the error
  // text of the refused request, and the owner does not learn why. And a
  // run that failed for another reason is told it hit its cap.
  for (const capRefused of [true, false]) {
    test(`a failed run ${capRefused ? "that the proxy stopped at its cap fails with the cap" : "with no cap refusal keeps its own reason"}`, async () => {
      const { executor, proxy } = setup(undefined, "defer-allow.refused")
      const submitted = await executor.submit({ agentId: coder.id, trigger })
      await executor.idle()
      // The resumed stream ends with a failed result.
      proxy.ends.set(submitted.id, { capRefused, spendUsd: null })
      await insertModelRequest(db, proxyRecord(submitted.id, 5))
      const [approval] = await listApprovals(db, submitted.id)
      if (approval === undefined) throw new Error("The run has no approval.")
      await createApprovals({ db, executor }).answer(approval.id, {
        decision: "approve",
      })
      await waitFor(
        async () => (await getRun(db, submitted.id))?.state === "failed",
        "the resumed run to fail",
      )
      await executor.idle()

      const run = await getRun(db, submitted.id)
      if (capRefused) {
        expect(run?.failureMessage).toBe(
          "The run reached its model spend limit of 5 USD.",
        )
      } else {
        expect(run?.failureMessage).not.toContain("spend limit")
      }
      expect(run?.costUsd).toBe(5)
      expect(proxy.openRuns()).toEqual([])
    })
  }

  // Bug: a run whose last request took it past its cap, and that then
  // ended with its result, fails, and the owner loses its pull request.
  test("a run that ended with its result past its spend cap succeeds, and counts the records of the proxy", async () => {
    const { executor, proxy } = setup()
    const submitted = await executor.submit({ agentId: coder.id, trigger })
    await executor.idle()
    // A side request after the result was refused at the cap.
    proxy.ends.set(submitted.id, { capRefused: true, spendUsd: null })
    await insertModelRequest(db, proxyRecord(submitted.id, 5.2))
    const [approval] = await listApprovals(db, submitted.id)
    if (approval === undefined) throw new Error("The run has no approval.")
    await createApprovals({ db, executor }).answer(approval.id, {
      decision: "approve",
    })
    await waitFor(
      async () => (await getRun(db, submitted.id))?.state === "succeeded",
      "the resumed run to succeed",
    )
    await executor.idle()

    // The cost comes from the records, not from the result of the sandbox.
    expect((await getRun(db, submitted.id))?.costUsd).toBe(5.2)
  })

  // Bug: the proxy refused a request at the spend cap, and the plan also
  // rejected a request of the run. The run pauses for the plan window and
  // resumes past its cap. The cap wins: the run fails.
  test("a run with both a cap refusal and a plan rejection fails at its cap", async () => {
    const { sandbox } = spySandbox()
    const fakeProxy = createFakeModelProxy()
    const inner = createFakeRunner({
      recordings: () => ({
        start: "defer-allow.start",
        resumes: ["defer-allow.refused"],
      }),
      fixtureDir,
      delayMs: 0,
      runTools: true,
    })
    // The proxy writes a rejected plan sample into the resumed stream.
    const rejected = {
      type: "rate_limit.sample" as const,
      window: "five_hour",
      utilization: 1,
      resetsAt: Math.floor(Date.now() / 1000) + 3600,
      status: "rejected",
    }
    const runner: Runner = {
      start: (input) => inner.start(input),
      resume(input) {
        const handle = inner.resume(input)
        handle.serviceLine?.(rejected)
        return handle
      },
    }
    const executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      sandbox,
      mirrors: fakeMirrors().mirrors,
      modelProxy: fakeProxy,
      budget: { planCeiling: 1, apiCreditMonthlyUsd: 100 },
      runner,
    })
    const submitted = await executor.submit({
      agentId: budgetCoder.id,
      trigger,
    })
    await executor.idle()
    fakeProxy.ends.set(submitted.id, { capRefused: true, spendUsd: null })
    const [approval] = await listApprovals(db, submitted.id)
    if (approval === undefined) throw new Error("The run has no approval.")
    await createApprovals({ db, executor }).answer(approval.id, {
      decision: "approve",
    })
    await waitFor(
      async () => (await getRun(db, submitted.id))?.state === "failed",
      "the resumed run to fail",
    )
    await executor.idle()

    const run = await getRun(db, submitted.id)
    expect(run?.failureMessage).toBe(
      "The run reached its model spend limit of 5 USD.",
    )
    const approvals = await listApprovals(db, submitted.id)
    expect(approvals.some((one) => one.toolUseId === "budget:rejected")).toBe(
      false,
    )
    const events = await readEventsAfter(db, submitted.id, 0)
    expect(events.some((e) => e.type === "rate_limit.sample")).toBe(true)
    await executor.close()
  })

  // Bug: the SDK and a claude of another version speak another protocol.
  test("fails at the start when the image holds another claude", async () => {
    const { executor, proxy, attaches } = setup("0.0.1")
    const submitted = await executor.submit({ agentId: coder.id, trigger })
    await executor.idle()

    const run = await getRun(db, submitted.id)
    expect(run?.state).toBe("failed")
    expect(run?.failureMessage).toContain("agents sandbox ensure")
    expect(attaches(submitted.id)).toEqual([])
    expect(proxy.openRuns()).toEqual([])
  })

  // Bug: a cancel leaves claude and its commands alive in the container.
  test("a cancel kills claude in the container", async () => {
    const { fake, sandbox, order, attaches } = spySandbox()
    const proxy = createFakeModelProxy()
    const executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      sandbox,
      mirrors: fakeMirrors().mirrors,
      modelProxy: proxy,
      // A stream that never ends, so the run is live at the cancel.
      runner: createFakeRunner({
        recordings: () => ({ start: "defer-allow.start" }),
        fixtureDir,
        delayMs: 60_000,
        runTools: true,
      }),
    })
    const submitted = await executor.submit({ agentId: coder.id, trigger })
    await waitFor(
      async () => attaches(submitted.id).length === 1,
      "claude to start",
    )
    await waitFor(
      async () => (await readEventsAfter(db, submitted.id, 0)).length > 0,
      "the stream to start",
    )
    // Bug: a refused request leaves no trace in the transcript, or its line
    // takes the seq of a stream event, and the stream event is lost.
    executor.serviceLine(submitted.id, {
      type: "model.refusal",
      reason: "busy",
      status: 429,
      message: "Too many model requests at once.",
    })
    await waitFor(
      async () =>
        (await readEventsAfter(db, submitted.id, 0)).some(
          (event) => event.type === "model.refusal",
        ),
      "the refusal line",
    )
    // Bug: a run with no result shows the cost that the sandbox gave.
    await insertModelRequest(db, proxyRecord(submitted.id, 0.7))

    const cancelled = await createCanceller({ db, executor }).cancel(
      submitted.id,
    )

    expect(cancelled.state).toBe("cancelled")
    expect((await getRun(db, submitted.id))?.costUsd).toBe(0.7)
    const seqs = (await readEventsAfter(db, submitted.id, 0)).map((e) => e.seq)
    expect(new Set(seqs).size).toBe(seqs.length)
    expect(order).toEqual(["attach", "kill"])
    expect(ended(attaches(submitted.id)[0]?.process)).toBe(true)
    expect(fake.state(submitted.id)).toBe("removed")
    await executor.close()
  })

  // A run whose claude exits with 137 while the control group of its
  // sandbox reads `start` at the start of the stream and `end` after.
  function memoryKills() {
    const spy = spySandbox()
    let start: SandboxMemory | undefined
    const sandbox: Sandbox = {
      ...spy.sandbox,
      memory: async (runId) =>
        start !== undefined && spy.attaches(runId).length === 0
          ? start
          : spy.fake.memory(runId),
    }
    const executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      sandbox,
      mirrors: fakeMirrors().mirrors,
      modelProxy: createFakeModelProxy(),
      // A stream that never ends, so claude is live at its kill.
      runner: createFakeRunner({
        recordings: () => ({ start: "defer-allow.start" }),
        fixtureDir,
        delayMs: 60_000,
        runTools: true,
      }),
    })
    const killed = async (end: SandboxMemory, before?: SandboxMemory) => {
      start = before
      const { id } = await executor.submit({ agentId: coder.id, trigger })
      await waitFor(
        async () => spy.attaches(id).length === 1,
        "claude to start",
      )
      spy.fake.setMemory(id, end)
      spy.fake.attaches(id)[0]?.process.exit(137)
      await executor.idle()
      return getRun(db, id)
    }
    return { executor, killed }
  }
  const memory = (
    oomKills: number,
    ooms: number,
    pool: SandboxMemory["pool"] = null,
  ): SandboxMemory => ({
    oomKills,
    ooms,
    pool,
    peakBytes: 900 * 1024 * 1024,
    limitBytes: 1024 * 1024 * 1024,
  })
  // example/repo has no run profile, so the sandbox has the default memory.
  const memoryMb = defaultLimits.memoryMb

  // Bug: a run whose claude the kernel kills at the memory limit says only
  // "exited with code 137", so the owner cannot tell that memory is the fix.
  test("a run whose claude the kernel kills at the memory limit fails on that limit", async () => {
    const { executor, killed } = memoryKills()

    const atLimit = await killed(memory(1, 1))
    expect(atLimit?.failureMessage).toContain(`memory limit of ${memoryMb} MB`)
    // The record of the run keeps the number for the next size.
    expect((await getWorkspace(db, atLimit?.id ?? ""))?.memory).toEqual({
      peakBytes: 900 * 1024 * 1024,
      limitBytes: 1024 * 1024 * 1024,
      kills: 1,
    })
    expect(atLimit?.failureCause).toMatchObject({
      layer: "sandbox",
      limits: [{ limit: "run_memory", held: true, used: 900, max: memoryMb }],
    })
    // A kill of claude with no kill by the kernel is not the limit.
    const other = await killed(memory(0, 0))
    expect(other?.state).toBe("failed")
    expect(other?.failureCause?.limits).toEqual([])
    await executor.close()
  })

  // Bug: the kill count covers the whole life of the container, so after a
  // command kill at the limit (which the run lives through), any later
  // 137 of claude is called a kill at the memory limit.
  test("a claude kill after a command kill is not called a memory limit kill", async () => {
    const { executor, killed } = memoryKills()

    const run = await killed(memory(1, 1), memory(1, 1))
    expect(run?.state).toBe("failed")
    expect(run?.failureMessage).not.toContain("memory")
    expect(run?.failureCause?.limits).toEqual([])
    await executor.close()
  })

  // Bug: a kill for want of memory of the host, with the sandbox under its
  // own limit, tells the owner to raise limits.memoryMb in the profile. That
  // takes more of the host and fails the same way.
  test("a host memory kill tells the owner to lower the sandbox total", async () => {
    const { executor, killed } = memoryKills()

    const run = await killed(memory(1, 0))
    expect(run?.failureMessage).toContain("host ran out of memory")
    expect(run?.failureCause).toMatchObject({
      layer: "sandbox",
      limits: [
        {
          limit: "host_memory",
          held: true,
          settings: [
            { key: "SANDBOX_MEMORY_TOTAL_MB", where: "host", change: "lower" },
          ],
        },
        { limit: "run_memory", held: false, used: 900, max: memoryMb },
      ],
    })
    await executor.close()
  })

  // Bug: a kill at the memory pool of all sandboxes, with the sandbox under
  // its own limit, says that the host ran out of memory, so the owner looks
  // for a host problem that is not there.
  test("a pool memory kill names the pool, not the host", async () => {
    const { executor, killed } = memoryKills()

    // The pool reached its limit once, and that one time killed claude.
    const run = await killed(
      memory(1, 0, { ooms: 3, treeOoms: 5, treeKills: 5 }),
      memory(0, 0, { ooms: 2, treeOoms: 4, treeKills: 4 }),
    )
    expect(run?.failureMessage).toContain("memory pool of 8192 MB")
    expect(run?.failureCause).toMatchObject({
      layer: "sandbox",
      limits: [
        { limit: "pool_memory", held: true, max: 8192 },
        { limit: "run_memory", held: false, used: 900, max: memoryMb },
      ],
    })
    // The pool killed a command of another run, and then the host killed
    // claude: one kill more than the limits explain.
    const host = await killed(
      memory(1, 0, { ooms: 3, treeOoms: 5, treeKills: 6 }),
      memory(0, 0, { ooms: 2, treeOoms: 4, treeKills: 4 }),
    )
    expect(host?.failureMessage).toContain("host ran out of memory")
    await executor.close()
  })

  // Bug: after a crash of the service, the old claude goes on beside the
  // new one, or the model does not learn that a command may have stopped.
  test("a recovery kills the old claude, then resumes its session with the sandbox prompt", async () => {
    const { sandbox, order } = spySandbox()
    const proxy = createFakeModelProxy()
    const { run, old } = await crashedRun(sandbox, proxy)

    const resumes: ResumeRunInput[] = []
    const executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      sandbox,
      mirrors: fakeMirrors().mirrors,
      modelProxy: proxy,
      runner: resumeOnly(resumes),
    })
    await executor.recover()
    await executor.idle()
    await executor.close()

    expect(ended(old)).toBe(true)
    expect(order).toEqual(["attach", "kill"])
    expect(resumes).toHaveLength(1)
    expect(resumes[0]?.sessionId).toBe(sessionId)
    expect(resumes[0]?.container).toBeDefined()
    expect(resumes[0]?.prompt).toContain(sandboxRecoveryPrompt)
    expect((await getRun(db, run.id))?.state).toBe("succeeded")
  })

  // Bug: a deploy moves the SDK and not the image, so the recovery fails at
  // the version check, and the old claude goes on with the proxy that the
  // recovery opened again.
  test("a recovery that fails at the version check still kills the old claude", async () => {
    // The container and the image hold the claude of the SDK before the
    // deploy.
    const { sandbox, order } = spySandbox("0.0.1")
    const proxy = createFakeModelProxy()
    const { run, old } = await crashedRun(sandbox, proxy, {
      claudeVersion: "0.0.1",
    })

    const executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      sandbox,
      mirrors: fakeMirrors().mirrors,
      modelProxy: proxy,
      runner: resumeOnly([]),
    })
    await executor.recover()
    await executor.idle()
    await executor.close()

    // The remove of the container that does not fit killed it.
    expect(ended(old)).toBe(true)
    expect(order).toEqual(["attach"])
    const failed = await getRun(db, run.id)
    expect(failed?.state).toBe("failed")
    expect(failed?.failureMessage).toContain("agents sandbox ensure")
  })

  // Bug: a run whose container was made before the model proxy, or from an
  // image of an older SDK, failed with "Build it with: agents sandbox build"
  // (now "agents sandbox ensure") at each resume, and a build cannot fix it.
  test.each([
    ["was made with no model mount", "host"],
    ["holds the claude of an older SDK", "older"],
  ] as const)(
    "a recovery whose container %s resumes on a new container on the same volume",
    async (_, old) => {
      const { fake, sandbox } = spySandbox()
      const proxy = createFakeModelProxy()
      if (old === "older") fake.setClaudeVersion("0.0.1")
      // With no proxy, the open makes the container of the host path.
      const { run, old: oldClaude } = await crashedRun(
        sandbox,
        proxy,
        old === "host" ? { modelProxy: false } : { claudeVersion: "0.0.1" },
      )
      // The build of the image for the SDK of the service.
      fake.setClaudeVersion(bundledCliVersion())
      const sessionFile = `${CLAUDE_HOME}/session.jsonl`
      await fake.writeFile(run.id, sessionFile, new TextEncoder().encode("s"))

      const { executor, resumes, seen } = recoverer(
        fake,
        sandbox,
        proxy,
        run.id,
      )
      await executor.recover()
      await executor.idle()
      await executor.close()

      expect((await getRun(db, run.id))?.state).toBe("succeeded")
      expect(ended(oldClaude)).toBe(true)
      expect(resumes[0]?.sessionId).toBe(sessionId)
      expect(await seen()).toEqual({
        file: new TextEncoder().encode("s"),
        model: true,
        claude: bundledCliVersion(),
      })
    },
  )

  // Bug: the image is built for the next SDK before its deploy, as
  // docs/release.md says, and the old service then fails each run that
  // resumes, on a new container whose claude it cannot speak to.
  test("a recovery before the deploy of a new SDK keeps the container of its claude", async () => {
    const { fake, sandbox, order } = spySandbox()
    const proxy = createFakeModelProxy()
    const { run, old } = await crashedRun(sandbox, proxy)
    fake.setClaudeVersion("99.0.0")

    const { executor, resumes, seen } = recoverer(fake, sandbox, proxy, run.id)
    await executor.recover()
    await executor.idle()
    await executor.close()

    expect((await getRun(db, run.id))?.state).toBe("succeeded")
    expect(ended(old)).toBe(true)
    expect(order).toEqual(["attach", "kill"])
    expect(resumes[0]?.sessionId).toBe(sessionId)
    expect((await seen())?.claude).toBe(bundledCliVersion())
  })
})

// Bug: a deploy replaced the SDK in place, ensure built the image for its
// claude, and the old service, not yet restarted, told each run to run
// `agents sandbox ensure`, which reports that the image is up to date.
test("a service started with an older SDK than the image says to restart", async () => {
  const { sandbox } = spySandbox()
  const run = await createRun(db, {
    agentId: coder.id,
    trigger,
    title: "Sandbox run",
    pool: "plan",
  })
  await moveRun(db, run.id, "running")
  const workspaces = createWorkspaces({
    db,
    sandbox,
    mirrors: fakeMirrors().mirrors,
    modelProxy: createFakeModelProxy(),
    claudeVersion: "0.0.1",
    now: () => new Date(),
    log: () => undefined,
    keepDays: 7,
  })
  try {
    await expect(workspaces.open(run, coder)).rejects.toThrow(
      "Restart the service",
    )
  } finally {
    // A later recovery in this file must not pick up this run, even when
    // the check above fails.
    await moveRun(db, run.id, "failed", {
      failure: { step: null, message: "The image did not fit.", kind: "start" },
    })
  }
})

// An executor that recovers a crashed run, and what its resume sees in the
// sandbox, before the end of the run removes the volume.
function recoverer(
  fake: FakeSandbox,
  sandbox: Sandbox,
  proxy: ModelProxy,
  runId: string,
) {
  const resumes: ResumeRunInput[] = []
  const runner = resumeOnly(resumes)
  let seen:
    | Promise<{ file?: Uint8Array; model: boolean; claude: string | null }>
    | undefined
  const executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    sandbox,
    mirrors: fakeMirrors().mirrors,
    modelProxy: proxy,
    runner: {
      ...runner,
      resume(input) {
        seen = (async () => ({
          file: await fake.readFile(runId, `${CLAUDE_HOME}/session.jsonl`),
          model: await fake.fits(runId, {
            image: coder.workspace?.image ?? "",
            limits: { memoryMb: 1, cpus: 1, pids: 1, diskMb: 1 },
            model: { socketDir: `/fake/model/${runId}` },
          }),
          claude: (await fake.imageLabels(runId)).claude,
        }))()
        return runner.resume(input)
      },
    },
  })
  return { executor, resumes, seen: async () => seen }
}

// A run whose stream a crash of the service cut off: its workspace, its
// claude, which still runs, and its session. With `modelProxy: false`, the
// workspace opens as before the model proxy, and the old claude is a process
// in that container.
async function crashedRun(
  sandbox: Sandbox,
  proxy: ModelProxy,
  options: { modelProxy?: boolean; claudeVersion?: string } = {},
) {
  const run = await createRun(db, {
    agentId: coder.id,
    trigger,
    title: "Sandbox run",
    pool: "plan",
  })
  await moveRun(db, run.id, "running")
  const opened = await createWorkspaces({
    db,
    sandbox,
    mirrors: fakeMirrors().mirrors,
    ...(options.modelProxy === false ? {} : { modelProxy: proxy }),
    ...(options.claudeVersion === undefined
      ? {}
      : { claudeVersion: options.claudeVersion }),
    now: () => new Date(),
    log: () => undefined,
    keepDays: 7,
  }).open(run, coder)
  const container = opened?.container
  const old =
    container === undefined
      ? sandbox.attach(run.id, [CLAUDE_PATH], { env: {}, cwd: REPO_DIR })
      : container.attach([CLAUDE_PATH], {
          env: container.proxyEnv,
          cwd: REPO_DIR,
        })
  await setWorkspaceSession(db, run.id, sessionId)
  await appendEvents(db, run.id, [
    {
      type: "run.start",
      model: coder.model,
      tools: [],
      sessionId,
      resumed: false,
      // After the sandbox event of the open.
      seq: await nextEventSeq(db, run.id),
    },
  ])
  return { run, old }
}

// A runner whose resumed stream ends at once with a success. It keeps the
// input of each resume.
function resumeOnly(resumes: ResumeRunInput[]): Runner {
  return {
    start() {
      throw new Error("A recovered run must resume, not start.")
    },
    resume(input) {
      resumes.push(input)
      const state = input.mapperState
      let seq = state.nextSeq
      const start = {
        type: "run.start" as const,
        model: coder.model,
        tools: [],
        sessionId: input.sessionId,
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
        sessionId: input.sessionId,
        mapperState: { ...state, nextSeq: seq, waitingTools: [] },
        undeliveredSteers: [],
      }
      const handle: RunHandle = {
        events: (async function* () {
          yield start
          yield end
        })(),
        outcome: Promise.resolve(outcome),
        steer: () => ({ id: "steer" }),
        removeSteer: async () => "not_found",
        interrupt: async () => undefined,
      }
      return handle
    },
  }
}
