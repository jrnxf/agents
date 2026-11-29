// The tool call ledger (spec 5.6, check T4) on a real Postgres: the wrapper
// over the real MCP server of the SDK, the settle of an interrupted call,
// and the resume of the executor after the answer of the owner.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"

import writeAgent, {
  hooks,
  resetWriteTool,
  savedNotes,
  toolRuns,
  type ToolRun,
} from "@/tests/fixtures/agents/write-tool"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/tests/support/postgres"

import { answerApproval, listApprovals } from "../db/approvals"
import {
  getToolCall,
  listOpenToolCalls,
  type ToolCallRecord,
} from "../db/ledger"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, getRun, moveRun, setRunSession } from "../db/runs"
import type { Registry } from "../registry"
import { createExecutor } from "../runs/executor"
import {
  interruptedCallNotes,
  runReruns,
  settleInterruptedCalls,
} from "../runs/interrupted"
import {
  createLedger,
  createToolCaller,
  failedText,
  forgetRunningCalls,
  type ToolLedger,
} from "./ledger"
import type { MapperState } from "./map-events"
import type { ResumeRunInput, RunHandle, RunOutcome, Runner } from "./runner"
import { toolUseIdMetaKey, wrapTools, type ToolFailure } from "./wrap-tools"

let postgres: TestPostgres
let db: Db
let ledger: ToolLedger

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  ledger = createLedger(db)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db.close()
  await postgres.stop()
})

const clients: Client[] = []

afterEach(async () => {
  resetWriteTool()
  for (const client of clients.splice(0)) await client.close()
})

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

async function runningRun(): Promise<string> {
  const run = await createRun(db, {
    agentId: writeAgent.id,
    trigger: { kind: "manual" },
    title: "Write tool",
    pool: "plan",
  })
  await moveRun(db, run.id, "running")
  return run.id
}

// The state that the stream saved when it died in the call: the call is a
// tool step that started and did not end.
function stateWithOpenCall(toolName: string, toolUseId: string): MapperState {
  return {
    nextSeq: 4,
    nextStep: 2,
    costBaselineUsd: 0,
    waitingTools: [{ step: 1, toolName, toolUseId }],
  }
}

// One stream: the wrapped tools of the agent on the in-process MCP server,
// called as the CLI calls them, with the tool_use_id in _meta (U1).
function stream(runId: string) {
  const failures: ToolFailure[] = []
  const servers = wrapTools({
    agent: writeAgent,
    run: { id: runId },
    ledger,
    onToolFailure: (failure) => failures.push(failure),
  })
  const connected = new Map<string, Promise<Client>>()
  function connect(server: string): Promise<Client> {
    const known = connected.get(server)
    if (known !== undefined) return known
    const client = (async () => {
      const config = servers[server]
      if (!config) throw new Error(`no server ${server}`)
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
      await config.instance.connect(serverSide)
      const client = new Client({ name: "test", version: "1.0.0" })
      await client.connect(clientSide)
      clients.push(client)
      return client
    })()
    connected.set(server, client)
    return client
  }
  async function call(
    name: string,
    args: Record<string, unknown>,
    toolUseId: string
  ) {
    const [server, tool] = name.split(".") as [string, string]
    const client = await connect(server)
    const result = await client.callTool({
      name: tool,
      arguments: args,
      _meta: { [toolUseIdMetaKey]: toolUseId },
    })
    const content = result.content as { type: string; text: string }[]
    return {
      isError: result.isError === true,
      text: content.map((part) => part.text).join(""),
    }
  }
  return { call, failures }
}

async function recorded(
  runId: string,
  toolUseId: string
): Promise<ToolCallRecord> {
  const call = await getToolCall(db, runId, toolUseId)
  if (call === null) throw new Error(`The ledger has no call ${toolUseId}.`)
  return call
}

function runsOf(tool: string): ToolRun[] {
  return toolRuns.filter((run) => run.tool === tool)
}

// Starts a call in a stream whose process then dies: the handler enters and
// never ends. Resolves when the handler is in.
async function interruptedCall(
  runId: string,
  name: string,
  args: Record<string, unknown>,
  toolUseId: string,
  inHandler: (run: ToolRun) => void = () => undefined
): Promise<void> {
  const entered = deferred()
  hooks.enter = async (run) => {
    inHandler(run)
    entered.resolve()
    await never
  }
  // The close of the client after the test ends this call with an error,
  // as the death of the process does.
  stream(runId)
    .call(name, args, toolUseId)
    .catch(() => undefined)
  await entered.promise
  hooks.enter = null
  // The process died: no stream of this process runs that call any more.
  forgetRunningCalls()
}

const mailInput = { to: "crew@example.com", subject: "trip" }

describe("the wrapper", () => {
  test("records the start before the handler runs, and the result after it", async () => {
    const runId = await runningRun()
    let inHandler: ToolCallRecord | null = null
    hooks.enter = async (run) => {
      inHandler = await getToolCall(db, runId, run.toolUseId)
    }

    const result = await stream(runId).call(
      "notes.save",
      { title: "trip" },
      "toolu_01"
    )

    expect(result).toEqual({ isError: false, text: "Saved the note trip." })
    expect(inHandler).toMatchObject({
      toolName: "notes.save",
      effect: "write",
      input: { title: "trip" },
      attempt: 1,
      state: "started",
      output: null,
      endedAt: null,
    })
    expect(await recorded(runId, "toolu_01")).toMatchObject({
      state: "done",
      source: "handler",
      output: "Saved the note trip.",
      isError: false,
    })
  })

  test("gives a call id that it has the recorded result, and does not run the handler again", async () => {
    const runId = await runningRun()
    const first = stream(runId)
    const before = await first.call("mail.send", mailInput, "toolu_01")
    // The same stream, and a resume that replays the call (T6).
    const again = await first.call("mail.send", mailInput, "toolu_01")
    const resumed = await stream(runId).call("mail.send", mailInput, "toolu_01")

    expect(before.text).toBe("Sent the mail to crew@example.com.")
    expect(again).toEqual(before)
    expect(resumed).toEqual(before)
    expect(runsOf("mail.send")).toHaveLength(1)
  })

  test("runs two equal write calls of one turn one time each", async () => {
    const runId = await runningRun()
    const release = deferred()
    const entered = [deferred(), deferred()]
    hooks.enter = async () => {
      entered[toolRuns.length - 1]?.resolve()
      await release.promise
    }
    const turn = stream(runId)

    const calls = Promise.all([
      turn.call("mail.send", mailInput, "toolu_a"),
      turn.call("mail.send", mailInput, "toolu_b"),
    ])
    await Promise.all(entered.map((one) => one.promise))
    // Both are open in the ledger while the handlers run.
    expect(
      (await listOpenToolCalls(db, runId)).map((c) => c.toolUseId)
    ).toEqual(expect.arrayContaining(["toolu_a", "toolu_b"]))
    release.resolve()
    const results = await calls
    // The CLI sends both again on a resume. Neither runs again.
    const replays = await Promise.all([
      stream(runId).call("mail.send", mailInput, "toolu_a"),
      stream(runId).call("mail.send", mailInput, "toolu_b"),
    ])

    expect(results.map((result) => result.text)).toEqual([
      "Sent the mail to crew@example.com.",
      "Sent the mail to crew@example.com.",
    ])
    expect(replays).toEqual(results)
    expect(
      runsOf("mail.send")
        .map((run) => run.toolUseId)
        .sort()
    ).toEqual(["toolu_a", "toolu_b"])
  })

  test("runs a call one time when its id comes again while it runs", async () => {
    const runId = await runningRun()
    const release = deferred()
    const entered = deferred()
    hooks.enter = async () => {
      entered.resolve()
      await release.promise
    }
    const tool = writeAgent.tools.find((one) => one.name === "mail.send")
    if (tool === undefined) throw new Error("no mail.send")
    // The caller of one stream, without the MCP transport in between. The
    // count shows that the second call joins the first and does not reach
    // the ledger, where it would find a start with no result.
    let begins = 0
    const callTool = createToolCaller({
      ledger: {
        ...ledger,
        begin: (call) => {
          begins += 1
          return ledger.begin(call)
        },
      },
      run: { id: runId },
      agent: { id: writeAgent.id },
    })
    const call = {
      tool,
      toolUseId: "toolu_01",
      input: mailInput,
      parsed: mailInput,
    }

    const first = callTool(call)
    await entered.promise
    const second = callTool(call)
    release.resolve()

    expect(await first).toEqual({
      text: "Sent the mail to crew@example.com.",
      isError: false,
      failure: null,
    })
    expect(await second).toEqual(await first)
    expect(begins).toBe(1)
    expect(runsOf("mail.send")).toHaveLength(1)
  })

  test("a replay in a later stream joins a call that an earlier stream still runs", async () => {
    const runId = await runningRun()
    const release = deferred()
    const entered = deferred()
    hooks.enter = async () => {
      entered.resolve()
      await release.promise
    }
    const tool = writeAgent.tools.find((one) => one.name === "mail.send")
    if (tool === undefined) throw new Error("no mail.send")
    const call = {
      tool,
      toolUseId: "toolu_01",
      input: mailInput,
      parsed: mailInput,
    }
    const caller = () =>
      createToolCaller({
        ledger,
        run: { id: runId },
        agent: { id: writeAgent.id },
      })

    // The stream ended in a defer while the write still runs. The resumed
    // stream has a new caller and replays the call id.
    const first = caller()(call)
    await entered.promise
    const replay = caller()(call)
    release.resolve()

    const expected = {
      text: "Sent the mail to crew@example.com.",
      isError: false,
      failure: null,
    }
    expect(await first).toEqual(expected)
    expect(await replay).toEqual(expected)
    expect(runsOf("mail.send")).toHaveLength(1)
  })

  test("records a handler that throws, fails the run, and does not run it again", async () => {
    const runId = await runningRun()
    hooks.enter = async () => {
      throw new Error("SMTP refused the mail\n    at send (mail.ts:1:1)")
    }
    const first = stream(runId)
    const result = await first.call("mail.send", mailInput, "toolu_01")
    hooks.enter = null
    const resumed = stream(runId)
    const again = await resumed.call("mail.send", mailInput, "toolu_01")

    expect(result).toEqual({ isError: true, text: failedText })
    expect(first.failures).toEqual([
      {
        toolName: "mail.send",
        toolUseId: "toolu_01",
        message: "SMTP refused the mail",
      },
    ])
    expect(await recorded(runId, "toolu_01")).toMatchObject({
      state: "failed",
      error: "SMTP refused the mail",
      isError: true,
    })
    expect(again).toEqual(result)
    expect(runsOf("mail.send")).toHaveLength(1)
  })

  test("a replay of a failed call of a tool that returns no errors fails the run again", async () => {
    const runId = await runningRun()
    hooks.enter = async () => {
      throw new Error("SMTP refused the mail")
    }
    await stream(runId).call("mail.send", mailInput, "toolu_01")
    hooks.enter = null
    // The process died before the runner reported the failure. The next
    // stream gets the same call id.
    const resumed = stream(runId)
    const again = await resumed.call("mail.send", mailInput, "toolu_01")

    expect(again).toEqual({ isError: true, text: failedText })
    expect(resumed.failures).toEqual([
      {
        toolName: "mail.send",
        toolUseId: "toolu_01",
        message: "SMTP refused the mail",
      },
    ])
    expect(runsOf("mail.send")).toHaveLength(1)
  })

  test("runs no handler when the ledger cannot write the start", async () => {
    const runId = await runningRun()
    const failures: ToolFailure[] = []
    const broken: ToolLedger = {
      ...ledger,
      begin: async () => {
        throw new Error("connection refused")
      },
    }
    const servers = wrapTools({
      agent: writeAgent,
      run: { id: runId },
      ledger: broken,
      onToolFailure: (failure) => failures.push(failure),
    })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await servers.mail?.instance.connect(serverSide)
    const client = new Client({ name: "test", version: "1.0.0" })
    await client.connect(clientSide)
    clients.push(client)

    const result = await client.callTool({
      name: "send",
      arguments: mailInput,
      _meta: { [toolUseIdMetaKey]: "toolu_01" },
    })

    expect(result.isError).toBe(true)
    expect(failures[0]?.message).toContain("connection refused")
    expect(toolRuns).toEqual([])
  })

  test("does not run a write again that has a start and no result", async () => {
    const runId = await runningRun()
    await interruptedCall(runId, "mail.send", mailInput, "toolu_01")

    const resumed = stream(runId)
    const result = await resumed.call("mail.send", mailInput, "toolu_01")

    expect(result.isError).toBe(true)
    expect(resumed.failures[0]?.message).toContain("no result")
    expect(runsOf("mail.send")).toHaveLength(1)
    expect((await recorded(runId, "toolu_01")).state).toBe("started")
  })

  test("runs a read again that has a start and no result", async () => {
    const runId = await runningRun()
    await interruptedCall(runId, "notes.read", { title: "trip" }, "toolu_01")

    const result = await stream(runId).call(
      "notes.read",
      { title: "trip" },
      "toolu_01"
    )

    expect(result).toEqual({ isError: false, text: "The note trip." })
    expect(runsOf("notes.read")).toHaveLength(2)
    expect(await recorded(runId, "toolu_01")).toMatchObject({
      attempt: 2,
      state: "done",
    })
  })
})

describe("an interrupted call", () => {
  test("lists the calls of a run with a start and no result", async () => {
    const runId = await runningRun()
    await stream(runId).call("notes.read", { title: "a" }, "toolu_done")
    await interruptedCall(runId, "mail.send", mailInput, "toolu_open")

    const open = await listOpenToolCalls(db, runId)

    expect(open.map((call) => call.toolUseId)).toEqual(["toolu_open"])
  })

  test("a write whose reconcile finds the earlier attempt gets its result", async () => {
    const runId = await runningRun()
    // The note was saved, and the process died before the result.
    await interruptedCall(
      runId,
      "notes.save",
      { title: "trip" },
      "toolu_01",
      (run) => savedNotes.set(run.toolUseId, "trip")
    )

    const settled = await settleInterruptedCalls(db, writeAgent, runId)
    const { text: notes } = await interruptedCallNotes(db, writeAgent, runId, [
      "toolu_01",
    ])
    const replay = await stream(runId).call(
      "notes.save",
      { title: "trip" },
      "toolu_01"
    )

    expect(settled).toEqual({ next: "resume" })
    expect(await recorded(runId, "toolu_01")).toMatchObject({
      state: "done",
      source: "reconcile",
      output: "Saved the note trip.",
    })
    expect(notes).toContain("notes.save")
    expect(notes).toContain("Saved the note trip.")
    expect(replay).toEqual({ isError: false, text: "Saved the note trip." })
    expect(runsOf("notes.save")).toHaveLength(1)
    expect((await getRun(db, runId))?.state).toBe("running")
  })

  test("a write whose reconcile finds nothing did not take effect, and does not run again", async () => {
    const runId = await runningRun()
    await interruptedCall(runId, "notes.save", { title: "trip" }, "toolu_01")

    const settled = await settleInterruptedCalls(db, writeAgent, runId)
    const { text: notes } = await interruptedCallNotes(db, writeAgent, runId, [
      "toolu_01",
    ])
    const replay = await stream(runId).call(
      "notes.save",
      { title: "trip" },
      "toolu_01"
    )

    expect(settled).toEqual({ next: "resume" })
    expect((await recorded(runId, "toolu_01")).state).toBe("not_applied")
    expect(notes).toContain("did not take effect")
    expect(replay.isError).toBe(true)
    expect(replay.text).toContain("did not take effect")
    expect(runsOf("notes.save")).toHaveLength(1)
  })

  test("a read is interrupted, and the model can call it again", async () => {
    const runId = await runningRun()
    await interruptedCall(runId, "notes.read", { title: "trip" }, "toolu_01")

    const settled = await settleInterruptedCalls(db, writeAgent, runId)
    const { text: notes } = await interruptedCallNotes(db, writeAgent, runId, [
      "toolu_01",
    ])

    expect(settled).toEqual({ next: "resume" })
    expect((await recorded(runId, "toolu_01")).state).toBe("interrupted")
    expect(notes).toContain("call it again")
    expect(await listApprovals(db, runId)).toEqual([])
  })

  test("the notes of a recorded failure of a tool that returns no errors give the failure", async () => {
    const runId = await runningRun()
    hooks.enter = async () => {
      throw new Error("SMTP refused the mail")
    }
    await stream(runId).call("mail.send", mailInput, "toolu_01")
    hooks.enter = null

    const notes = await interruptedCallNotes(db, writeAgent, runId, [
      "toolu_01",
    ])

    expect(notes.failure).toBe("SMTP refused the mail")
    expect(notes.text).toContain("SMTP refused the mail")
  })

  test("a write with no reconcile sets the run to waiting and asks the owner", async () => {
    const runId = await runningRun()
    await interruptedCall(runId, "mail.send", mailInput, "toolu_01")

    const settled = await settleInterruptedCalls(db, writeAgent, runId)
    const approvals = await listApprovals(db, runId)

    expect(settled).toEqual({ next: "waiting" })
    expect((await getRun(db, runId))?.state).toBe("waiting")
    expect((await recorded(runId, "toolu_01")).state).toBe("asked")
    expect(approvals).toHaveLength(1)
    expect(approvals[0]).toMatchObject({
      kind: "rerun",
      state: "pending",
      toolName: "mail.send",
      toolUseId: "toolu_01",
      input: mailInput,
      reason: null,
      question: "Run mail.send again? Send a mail to crew@example.com?",
      fields: [
        { label: "To", value: "crew@example.com" },
        { label: "Subject", value: "trip" },
      ],
    })
    expect(approvals[0]?.effect).toContain("not known")
    expect(runsOf("mail.send")).toHaveLength(1)
  })
})

describe("the resume after the owner answers a rerun", () => {
  const registry: Registry = {
    list: () => [writeAgent],
    agents: () => [writeAgent],
    get: (id) => (id === writeAgent.id ? writeAgent : undefined),
    getAgent: (id) => (id === writeAgent.id ? writeAgent : undefined),
    source: () => undefined,
  }

  // A runner that keeps the input of each resume and ends at once.
  function capturingRunner(): { runner: Runner; resumes: ResumeRunInput[] } {
    const resumes: ResumeRunInput[] = []
    const handle = (mapperState: MapperState): RunHandle => {
      const outcome: RunOutcome = {
        status: "interrupted",
        result: null,
        sessionId: null,
        mapperState,
        undeliveredSteers: [],
      }
      return {
        events: (async function* () {})(),
        outcome: Promise.resolve(outcome),
        steer: () => ({ id: "s" }),
        removeSteer: async () => "not_found",
        interrupt: async () => undefined,
      }
    }
    return {
      resumes,
      runner: {
        start: () => {
          throw new Error("No run starts in these tests.")
        },
        resume: (input) => {
          resumes.push(input)
          return handle(input.mapperState)
        },
      },
    }
  }

  async function askedRun(): Promise<{ runId: string; approvalId: string }> {
    const runId = await runningRun()
    await setRunSession(db, runId, {
      sessionId: "00000000-0000-4000-8000-000000000030",
      mapperState: stateWithOpenCall("mail.send", "toolu_01"),
    })
    await interruptedCall(runId, "mail.send", mailInput, "toolu_01")
    await settleInterruptedCalls(db, writeAgent, runId)
    const [approval] = await listApprovals(db, runId)
    if (approval === undefined) throw new Error("No rerun approval opened.")
    return { runId, approvalId: approval.id }
  }

  async function resumed(runId: string) {
    const { runner, resumes } = capturingRunner()
    const executor = createExecutor({
      db,
      runner,
      registry,
      liveRunLimit: 2,
      log: () => undefined,
    })
    executor.resume(runId)
    await executor.idle()
    await executor.close()
    return resumes
  }

  test("an approval runs the call one more time, and the model gets its result", async () => {
    const { runId, approvalId } = await askedRun()
    await answerApproval(db, approvalId, { state: "approved", note: null })

    const resumes = await resumed(runId)
    // The CLI replays the call on the resume. It gets the new result.
    const replay = await stream(runId).call("mail.send", mailInput, "toolu_01")

    expect(runsOf("mail.send").map((run) => run.toolUseId)).toEqual([
      "toolu_01",
      "toolu_01",
    ])
    expect(await recorded(runId, "toolu_01")).toMatchObject({
      attempt: 2,
      state: "done",
      output: "Sent the mail to crew@example.com.",
    })
    expect(resumes).toHaveLength(1)
    expect(resumes[0]?.prompt).toContain("mail.send")
    expect(resumes[0]?.prompt).toContain("Sent the mail to crew@example.com.")
    expect(resumes[0]?.ledger).toBeDefined()
    expect(replay).toEqual({
      isError: false,
      text: "Sent the mail to crew@example.com.",
    })
    expect(runsOf("mail.send")).toHaveLength(2)
    expect((await listApprovals(db, runId))[0]).toMatchObject({
      state: "approved",
      uses: 1,
    })
  })

  test("a denial does not run the call, and the model gets the note of the owner", async () => {
    const { runId, approvalId } = await askedRun()
    await answerApproval(db, approvalId, {
      state: "denied",
      note: "I sent it myself.",
    })

    const resumes = await resumed(runId)
    const replay = await stream(runId).call("mail.send", mailInput, "toolu_01")

    expect(runsOf("mail.send")).toHaveLength(1)
    expect((await recorded(runId, "toolu_01")).state).toBe("abandoned")
    expect(resumes[0]?.prompt).toContain("chose not to run it again")
    expect(resumes[0]?.prompt).toContain("I sent it myself.")
    expect(replay.isError).toBe(true)
    expect(replay.text).toContain("I sent it myself.")
    expect(runsOf("mail.send")).toHaveLength(1)
  })

  test("one approval runs the call one time, also when the reruns run again", async () => {
    const { runId, approvalId } = await askedRun()
    await answerApproval(db, approvalId, { state: "approved", note: null })
    await resumed(runId)

    const again = await runReruns(db, writeAgent, { id: runId })

    expect(again).toEqual({ failure: null })
    expect(runsOf("mail.send")).toHaveLength(2)
  })
})
