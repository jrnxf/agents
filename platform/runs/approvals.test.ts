// The approval view of a tool (M4 6.4): it may be async, it reads the
// sandbox of the run, and a view that throws fails its call.
//
// The runs play recordings on the fake runner, and the sandbox is the fake.
// The tests assert the approval rows, the run rows, the ledger rows and the
// answer that the model gets.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { z } from "zod"

import { createApprovals } from "../controls/approvals"
import {
  answerApproval,
  listApprovals,
  openApprovals,
  releaseCutAnswers,
  takeAnswer,
} from "../db/approvals"
import { beginToolCall, getToolCall } from "../db/ledger"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, getRun, moveRun } from "../db/runs"
import { createFakeRunner } from "../runtime/fake-runner"
import { unapprovedText } from "../runtime/ledger"
import { createFakeSandbox, type Egress } from "../sandbox"
import { createPrOpenTool } from "../tools/pr"
import {
  approvalDecider,
  callApprovals,
  callContext,
  matchKey,
} from "./approvals"
import { createExecutor } from "./executor"
import { runReruns, settleInterruptedCalls } from "./interrupted"
import {
  defineAgent,
  defineTool,
  manual,
  tickets,
  ToolError,
  type Agent,
  type ApprovedCall,
  type Received,
  type ToolContext,
  type ToolSandbox,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fakeMirrors } from "@/tests/support/mirrors"

import type { Registry } from "../registry"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db.close()
  await postgres.stop()
})

const base = {
  description: "An agent for the approval view tests.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  title: () => "Approval view run",
  prompt: () => "Do the work.",
  workspace: { repository: "example/repo" },
  limits: { maxTurns: 6 },
} as const

const demoTool = (name: string) =>
  defineTool({
    name,
    description: `The ${name} tool.`,
    effect: "write",
    input: z.object({ name: z.string() }),
    handler: async () => "done",
  })

/** The call ids that the view of `demo.save_note` ran for. */
const viewed: string[] = []

// The view lists the changed files that a command in the sandbox prints, not
// the words of the model.
const saveNote = defineTool({
  name: "demo.save_note",
  description: "Saves a note.",
  effect: "write",
  input: z.object({ title: z.string(), body: z.string() }),
  approval: async (input, context: ToolContext) => {
    viewed.push(context.toolCall.id)
    const sandbox = context.sandbox
    if (sandbox === undefined) throw new Error("The view has no sandbox.")
    const callId = `${context.toolCall.id}-view`
    await sandbox.exec(callId, "git diff --name-only", {
      timeoutSeconds: sandbox.commandSec,
    })
    const status = await sandbox.status(callId)
    return {
      question: `Save "${input.title}" in run ${context.run.number}?`,
      effect: "Writes a note.",
      fields: [
        {
          label: "Files changed",
          value: status.state === "ended" ? status.output : status.state,
        },
      ],
    }
  },
  handler: async () => "done",
})

// defer-allow calls save_note and lists these four tools.
const card = defineAgent({
  ...base,
  id: "view-card",
  tools: [
    demoTool("demo.add_event"),
    demoTool("demo.read_note"),
    saveNote,
    demoTool("demo.send_mail"),
  ],
})

/** The handler calls of the tool whose view throws. */
const handled: string[] = []

const noCommit = "The branch has no new commit."

// echo-read calls this tool one time.
const broken = defineAgent({
  ...base,
  id: "view-broken",
  tools: [
    defineTool({
      name: "demo.read_note",
      description: "Reads a note.",
      effect: "write",
      input: z.object({ name: z.string() }),
      approval: async () => {
        throw new Error(noCommit)
      },
      handler: async (_input, context) => {
        handled.push(context.toolCall.id)
        return "done"
      },
    }),
  ],
})

/** Resolves when the view of the stop agent waits. */
let viewWaits = Promise.withResolvers<void>()

// defer-allow calls save_note. The view waits until a stop cuts it off.
const stopped = defineAgent({
  ...base,
  id: "view-stop",
  tools: [
    demoTool("demo.add_event"),
    demoTool("demo.read_note"),
    defineTool({
      name: "demo.save_note",
      description: "Saves a note.",
      effect: "write",
      input: z.object({ title: z.string(), body: z.string() }),
      approval: async (_input, context) => {
        viewWaits.resolve()
        const signal = context.signal
        if (signal === undefined) throw new Error("The view has no signal.")
        if (!signal.aborted) {
          await new Promise((done) => {
            signal.addEventListener("abort", done)
          })
        }
        throw new Error("The view command was stopped.")
      },
      handler: async () => "done",
    }),
    demoTool("demo.send_mail"),
  ],
})

const agents: Agent[] = [card, broken, stopped]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

const egress: Egress = {
  start: async () => undefined,
  stop: async () => undefined,
  remove: async () => undefined,
  log: async () => [],
  list: async () => [],
}

function setup() {
  return createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    egress,
    mirrors: fakeMirrors().mirrors,
    sandbox: createFakeSandbox({
      script: ({ command }) => ({
        exitCode: 0,
        output: command === "git diff --name-only" ? "notes.txt\n" : "",
      }),
    }),
    runner: createFakeRunner({
      recordings: (agent) =>
        agent.id !== broken.id
          ? { start: "defer-allow.start", resumes: ["defer-allow.resume"] }
          : { start: "echo-read" },
      runTools: true,
    }),
  })
}

const trigger = { kind: "manual" } as const

describe("an approval view", () => {
  // Bug: the card of a call shows no real change, because the platform does
  // not wait for an async view or gives it no sandbox. Or the view runs again
  // after the answer, and the call then acts on a state that the owner did
  // not see.
  test("reads the sandbox of the run for its card, and runs one time", async () => {
    const executor = setup()
    const run = await executor.submit({ agentId: card.id, trigger })
    await executor.idle()

    expect((await getRun(db, run.id))?.state).toBe("waiting")
    const approvals = await listApprovals(db, run.id)
    expect(approvals).toHaveLength(1)
    expect(approvals[0]).toMatchObject({
      question: `Save "trip" in run ${run.number}?`,
      fields: [{ label: "Files changed", value: "notes.txt\n" }],
    })

    await createApprovals({ db, executor }).answer(approvals[0]?.id ?? "", {
      decision: "approve",
    })
    const deadline = Date.now() + 10_000
    while ((await getRun(db, run.id))?.state !== "succeeded") {
      if (Date.now() > deadline) throw new Error("The run did not succeed.")
      await Bun.sleep(10)
    }
    await executor.idle()

    expect(viewed).toEqual(["toolu_fixture_01"])
  })

  // Bug: a view that throws fails the run or the service, or opens a card
  // with the words of the model, and the owner approves a change that the
  // card does not show.
  test("that throws fails its call with the reason, and opens no card", async () => {
    const executor = setup()
    const run = await executor.submit({ agentId: broken.id, trigger })
    await executor.idle()

    expect((await getRun(db, run.id))?.state).toBe("succeeded")
    expect(await listApprovals(db, run.id)).toEqual([])
    expect(handled).toEqual([])

    const decision = await approvalDecider(
      db,
      broken,
      run.id,
    )({
      toolName: "demo.read_note",
      toolUseId: "toolu_again",
      input: { name: "groceries" },
    })
    expect(decision).toMatchObject({ decision: "deny" })
    expect(decision).toHaveProperty("reason", expect.stringContaining(noCommit))
  })

  // Bug: a deploy stops the service while a view runs, and the model gets a
  // deny that the owner never gave, so the call never runs.
  test("that a stop for a deploy cuts off denies nothing, and the run stays for the next start", async () => {
    viewWaits = Promise.withResolvers<void>()
    const executor = setup()
    const run = await executor.submit({ agentId: stopped.id, trigger })
    await viewWaits.promise
    await executor.suspend()

    expect(await getRun(db, run.id)).toMatchObject({
      state: "running",
      sessionId: expect.any(String),
    })
    expect(await listApprovals(db, run.id)).toEqual([])
    const decision = await approvalDecider(db, stopped, run.id, {
      signal: AbortSignal.abort(),
    })({
      toolName: "demo.save_note",
      toolUseId: "toolu_again",
      input: { title: "trip", body: "pack" },
    })
    expect(decision).toEqual({ decision: "defer" })
  })

  // Bug: the view of pr.open runs the whole check in the hook. When the hook
  // passes its time, `claude` denies the call, and a late view opened a card
  // for a call that never runs.
  test("that ends after its hook passed its time opens no card", async () => {
    const run = await createRun(db, {
      agentId: card.id,
      trigger,
      title: "Late view run",
      pool: "plan",
    })
    const views = new Map()
    const decide = approvalDecider(db, card, run.id, {}, views)
    const decision = await decide(
      {
        toolName: "demo.send_mail",
        toolUseId: "toolu_late",
        input: { name: "late" },
      },
      { signal: AbortSignal.abort() },
    )
    expect(decision).toMatchObject({ decision: "deny" })
    expect(views.size).toBe(0)
  })

  // Bug: after a crash, a write whose view throws gets a rerun card that does
  // not show what the call does, or its recovery throws at each start.
  test("that throws at a recovery fails the interrupted call, and asks for no rerun", async () => {
    const run = await createRun(db, {
      agentId: broken.id,
      trigger,
      title: "Approval view run",
      pool: "plan",
    })
    await moveRun(db, run.id, "running")
    await beginToolCall(db, {
      runId: run.id,
      toolUseId: "toolu_cut",
      toolName: "demo.read_note",
      effect: "write",
      input: { name: "groceries" },
    })

    expect(await settleInterruptedCalls(db, broken, run.id)).toEqual({
      next: "resume",
    })

    const call = await getToolCall(db, run.id, "toolu_cut")
    expect(call?.state).toBe("failed")
    expect(call?.error).toContain(noCommit)
    expect(await listApprovals(db, run.id)).toEqual([])
    expect(handled).toEqual([])
  })
})

describe("an approval of a call with a long input", () => {
  // Bug: the unique index of an approval held the whole match key, and
  // Postgres refuses an index row over about 2,700 bytes. A `pr.open` call
  // with a long body failed its run with "index row size exceeds btree
  // maximum".
  test("opens its card, and a second card of the same call in one wait fails", async () => {
    const run = await createRun(db, {
      agentId: card.id,
      trigger,
      title: "Long input run",
      pool: "plan",
    })
    await moveRun(db, run.id, "running")
    // Random text, so the index row does not compress under the maximum.
    const input = { body: randomBytes(6000).toString("hex") }
    const approval = (toolUseId: string) => ({
      toolName: "demo.send_mail",
      toolUseId,
      input,
      matchKey: matchKey(input),
      reason: null,
      question: "Send the mail?",
      effect: "Sends a mail.",
      fields: [],
      body: null,
      calls: 1,
    })
    await openApprovals(db, run.id, [approval("toolu_long")])

    const [opened] = await listApprovals(db, run.id)
    expect(opened?.input).toEqual(input)

    const other = await createRun(db, {
      agentId: card.id,
      trigger,
      title: "Long input run, two cards",
      pool: "plan",
    })
    await moveRun(db, other.id, "running")
    expect(
      openApprovals(db, other.id, [approval("toolu_a"), approval("toolu_b")]),
    ).rejects.toThrow(/approvals_run_wait_tool_match_key/)
  })
})

describe("an approval across a stop for a deploy", () => {
  // Bug: a deploy stops the run after the hook took the approved answer and
  // before the call reached the service. At the next start the call comes
  // again, and the owner gets a second card for a call that they approved.
  test("goes back to the call that the stop cut off, and covers one call", async () => {
    const run = await createRun(db, {
      agentId: card.id,
      trigger,
      title: "Approval view run",
      pool: "plan",
    })
    await moveRun(db, run.id, "running")
    const input = { name: "groceries" }
    await openApprovals(db, run.id, [
      {
        toolName: "demo.send_mail",
        toolUseId: "toolu_cut",
        input,
        matchKey: matchKey(input),
        reason: null,
        question: "Send the mail?",
        effect: "Sends a mail.",
        fields: [],
        body: null,
        calls: 1,
      },
    ])
    const [approval] = await listApprovals(db, run.id)
    if (approval === undefined) throw new Error("No approval.")
    await answerApproval(db, approval.id, { state: "approved", note: null })
    const call = (toolUseId: string) => ({
      toolName: "demo.send_mail" as const,
      toolUseId,
      input,
    })
    // The stream before the stop: its hook takes the answer, and the stop
    // kills the CLI before the call reaches the ledger.
    expect(await approvalDecider(db, card, run.id)(call("toolu_cut"))).toEqual({
      decision: "allow",
    })

    // The next start settles the run, and its new stream asks again.
    await settleInterruptedCalls(db, card, run.id)
    const views = new Map()
    const approvedCalls = new Map()
    const decide = approvalDecider(db, card, run.id, {}, views, approvedCalls)

    expect(await decide(call("toolu_cut"))).toEqual({ decision: "allow" })
    expect(approvedCalls.get("toolu_cut")).toMatchObject({ input })
    expect(views.size).toBe(0)
    // The call starts, then a second stop comes. The answer stays with the
    // call, and no other call gets it.
    await beginToolCall(db, {
      runId: run.id,
      ...call("toolu_cut"),
      effect: "write",
    })
    expect(await releaseCutAnswers(db, run.id)).toBe(0)
    expect(await decide(call("toolu_other"))).toEqual({ decision: "defer" })
    expect([...views.keys()]).toEqual(["toolu_other"])
    expect((await listApprovals(db, run.id))[0]).toMatchObject({
      state: "approved",
      uses: 1,
    })
  })
})

describe("the check of the service before an ask call", () => {
  // Bug (design B): claude runs in the sandbox, so a process there can send
  // an ask call with no hook before it, and the handler runs with no answer
  // of the owner.
  test("refuses a call that skipped the hook, and runs no handler", async () => {
    const runner = createFakeRunner({
      recordings: () => ({ start: "defer-allow.start" }),
      runTools: true,
    })
    const executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      egress,
      mirrors: fakeMirrors().mirrors,
      sandbox: createFakeSandbox({
        script: () => ({ exitCode: 0, output: "" }),
      }),
      // A hook that allows every call, as a forged one would.
      runner: {
        start: (input) =>
          runner.start({ ...input, decide: () => ({ decision: "allow" }) }),
        resume: (input) => runner.resume(input),
      },
    })
    const run = await executor.submit({ agentId: card.id, trigger })
    await executor.idle()

    const call = await getToolCall(db, run.id, "toolu_fixture_01")
    expect(call).toMatchObject({
      toolName: "demo.save_note",
      state: "done",
      isError: true,
      output: unapprovedText("demo.save_note", null),
    })
    expect(await listApprovals(db, run.id)).toEqual([])
  })
  // Bug (design B): the hook took the answer for one input, and a process in
  // the sandbox sent a call with the same id and other input, which ran on
  // that answer.
  test("refuses a call with the id of an approved call and other input", async () => {
    const run = await createRun(db, {
      agentId: card.id,
      trigger,
      title: "Approval view run",
      pool: "plan",
    })
    const approved = {
      toolUseId: "toolu_hook",
      input: { name: "groceries" },
      commit: null,
    }
    const approvals = callApprovals(
      db,
      card,
      run.id,
      new Map([["toolu_hook", approved]]),
    )
    const call = { toolName: "demo.save_note", toolUseId: "toolu_hook" }

    expect(
      await approvals({ ...call, input: { name: "secrets" }, restart: false }),
    ).toBeNull()
    expect(
      await approvals({
        ...call,
        input: { name: "groceries" },
        restart: false,
      }),
    ).toEqual({ state: "approved", approved })
  })
  // Bug: an approved read that the service runs again after a stop is
  // refused, as its first attempt used the answer of the owner.
  test("gives a read that runs again the answer that its first attempt took", async () => {
    const run = await createRun(db, {
      agentId: card.id,
      trigger,
      title: "Approval view run",
      pool: "plan",
    })
    await moveRun(db, run.id, "running")
    const input = { name: "groceries" }
    await openApprovals(db, run.id, [
      {
        toolName: "demo.save_note",
        toolUseId: "toolu_read",
        input,
        matchKey: matchKey(input),
        reason: null,
        question: "Save the note?",
        effect: "Saves a note.",
        fields: [],
        body: null,
        calls: 1,
      },
    ])
    const [approval] = await listApprovals(db, run.id)
    if (approval === undefined) throw new Error("No approval.")
    await answerApproval(db, approval.id, { state: "approved", note: null })
    const approvals = callApprovals(db, card, run.id, new Map())
    const call = { toolName: "demo.save_note", input, restart: false }

    const first = await approvals({ ...call, toolUseId: "toolu_read" })
    expect(first?.state).toBe("approved")
    // The answer is used, so only the same call that runs again gets it.
    expect(await approvals({ ...call, toolUseId: "toolu_read" })).toBeNull()
    expect(
      await approvals({ ...call, toolUseId: "toolu_forged", restart: true }),
    ).toBeNull()
    expect(
      await approvals({ ...call, toolUseId: "toolu_read", restart: true }),
    ).toEqual(first)
  })
  // Bug: a repeat call with a new id took the card of another call, so
  // its restart after a stop found no answer of its own id.
  test("gives a repeat call with a new id its answer when it runs again", async () => {
    const run = await createRun(db, {
      agentId: card.id,
      trigger,
      title: "Approval view run",
      pool: "plan",
    })
    await moveRun(db, run.id, "running")
    const input = { name: "groceries" }
    await openApprovals(db, run.id, [
      {
        toolName: "demo.save_note",
        toolUseId: "toolu_card",
        input,
        matchKey: matchKey(input),
        reason: null,
        question: "Save the note?",
        effect: "Saves a note.",
        fields: [],
        body: null,
        calls: 1,
      },
    ])
    const [approval] = await listApprovals(db, run.id)
    if (approval === undefined) throw new Error("No approval.")
    await answerApproval(db, approval.id, { state: "approved", note: null })
    const approvals = callApprovals(db, card, run.id, new Map())
    const call = { toolName: "demo.save_note", input }

    const first = await approvals({
      ...call,
      toolUseId: "toolu_repeat",
      restart: false,
    })
    expect(first?.state).toBe("approved")
    expect(
      await approvals({ ...call, toolUseId: "toolu_repeat", restart: true }),
    ).toEqual(first)
    // The call of the card took no use, so it gets nothing.
    expect(
      await approvals({ ...call, toolUseId: "toolu_card", restart: true }),
    ).toBeNull()
  })
})

describe("a rerun of pr.open after a crash", () => {
  // Bug: the service crashed after it made the branch and before the pull
  // request. The sandbox committed again, the rerun card read the workspace,
  // and the rerun met its own branch with another tree, so the approved work
  // never got its pull request.
  test("publishes the approved commit on its branch, not a later commit of the workspace", async () => {
    const prOpen = createPrOpenTool()
    const agent = defineAgent({ ...base, id: "pr-rerun", tools: [prOpen] })
    const approvedHead = "2".repeat(40)
    const work = (head: string): Received => ({
      base: "1".repeat(40),
      head,
      baseTree: "3".repeat(40),
      headTree: `4${head.slice(1)}`,
      files: [
        {
          path: "a.txt",
          status: "added",
          mode: "100644",
          blob: "5".repeat(40),
          added: 1,
          removed: 0,
        },
      ],
    })
    const mirror = new Map([[approvedHead, work(approvedHead)]])
    const record = {
      repository: "example/repo",
      branch: "agent/pr-rerun/1",
      pullRequest: null,
      branchHead: null,
      pushedCommit: null,
    }
    const state = { received: 0, published: [] as string[] }
    const sandbox: ToolSandbox = {
      commandSec: 60,
      exec: async () => {},
      kill: async () => {},
      status: async () => ({
        state: "ended",
        timedOut: false,
        exitCode: 0,
        output: "",
        durationMs: 1,
      }),
      readFile: async () => new Uint8Array(),
      writeFile: async () => {},
      repository: {
        name: "example/repo",
        branch: "agent/pr-rerun/1",
        baseCommit: "1".repeat(40),
        ticket: null,
        // The sandbox committed again after the crash.
        receive: async () => {
          state.received += 1
          const head = "6".repeat(40)
          mirror.set(head, work(head))
          return work(head)
        },
        imported: async (commit) => {
          const found = mirror.get(commit)
          if (found === undefined) throw new ToolError("not imported")
          return found
        },
        record: async () => record,
        changes: async () => [],
        fetchRef: () => Promise.reject(new Error("Not used.")),
        baseBranch: async () => "main",
        pullRequest: () => Promise.reject(new Error("Not used.")),
        branchHead: () => Promise.reject(new Error("Not used.")),
        openPullRequest: async (published) => {
          state.published.push(published.head)
          return { url: "https://github.com/example/repo/pull/1" }
        },
        updatePullRequest: () => Promise.reject(new Error("Not used.")),
        renew: () => Promise.reject(new Error("Not used.")),
        // The crash came after the branch and before the pull request.
        reconcile: () => Promise.reject(new Error("The result is not known.")),
      },
    }
    const run = await createRun(db, {
      agentId: agent.id,
      trigger,
      title: "Approval view run",
      pool: "plan",
    })
    await moveRun(db, run.id, "running")
    const input = { title: "Add a file", body: "Adds it." }
    const key = { toolName: prOpen.name, matchKey: matchKey(input) }
    await openApprovals(db, run.id, [
      {
        ...key,
        toolUseId: "toolu_pr",
        input,
        reason: null,
        question: "Open this pull request?",
        effect: "",
        fields: [],
        body: null,
        commit: approvedHead,
        target: { mode: "create", ...record },
        calls: 1,
      },
    ])
    const [card] = await listApprovals(db, run.id)
    await answerApproval(db, card!.id, { state: "approved", note: null })
    await takeAnswer(db, run.id, { ...key, toolUseId: "toolu_pr" })
    await moveRun(db, run.id, "running")
    await beginToolCall(db, {
      runId: run.id,
      toolUseId: "toolu_pr",
      toolName: prOpen.name,
      effect: "write",
      input,
    })

    const settled = await settleInterruptedCalls(db, agent, run.id, {
      sandbox,
    })
    expect(settled.next).toBe("waiting")
    const rerun = (await listApprovals(db, run.id)).find(
      (approval) => approval.kind === "rerun",
    )
    expect(rerun?.commit).toBe(approvedHead)
    await answerApproval(db, rerun!.id, { state: "approved", note: null })
    await moveRun(db, run.id, "running")
    expect(await runReruns(db, agent, run, () => false, { sandbox })).toEqual({
      failure: null,
    })

    expect(state.received).toBe(0)
    expect(state.published).toEqual([approvedHead])
    expect(await getToolCall(db, run.id, "toolu_pr")).toMatchObject({
      state: "done",
      isError: false,
    })
  })
})

describe("pr.open of a ticket run", () => {
  const prOpen = createPrOpenTool()
  // The owner cleared example/repo only (ticket loop spec 5.5).
  const agent = defineAgent({
    ...base,
    id: "pr-cleared",
    triggers: [
      tickets({
        label: "ready-for-builder",
        repositories: ["example/repo", "example/other"],
        openPullRequestsWithoutCard: ["Example/Repo"],
      }),
    ],
    workspace: {},
    result: z.object({ sentence: z.string(), url: z.string() }),
    tools: [prOpen],
  })
  const head = "2".repeat(40)
  const work: Received = {
    base: "1".repeat(40),
    head,
    baseTree: "3".repeat(40),
    headTree: "4".repeat(40),
    files: [
      {
        path: "a.txt",
        status: "added",
        mode: "100644",
        blob: "5".repeat(40),
        added: 1,
        removed: 0,
      },
    ],
  }

  // The sandbox of a ticket run on one repository. `published` gets the
  // commit of each pull request that the handler opens.
  function ticketSandbox(repository: string, published: string[]) {
    const record = {
      repository,
      branch: "agent/pr-cleared/issue-7-1",
      pullRequest: null,
      branchHead: null,
      pushedCommit: null,
    }
    const sandbox: ToolSandbox = {
      commandSec: 60,
      exec: async () => {},
      kill: async () => {},
      status: async () => ({
        state: "ended",
        timedOut: false,
        exitCode: 0,
        output: "",
        durationMs: 1,
      }),
      readFile: async () => new Uint8Array(),
      writeFile: async () => {},
      repository: {
        name: repository,
        branch: record.branch,
        baseCommit: work.base,
        ticket: { issue: 7, attempt: 1 },
        receive: async () => work,
        imported: async () => work,
        record: async () => record,
        changes: async () => [],
        fetchRef: () => Promise.reject(new Error("Not used.")),
        baseBranch: async () => "main",
        pullRequest: () => Promise.reject(new Error("Not used.")),
        branchHead: () => Promise.reject(new Error("Not used.")),
        openPullRequest: async (opened) => {
          published.push(opened.head)
          return { url: `https://github.com/${repository}/pull/1` }
        },
        updatePullRequest: () => Promise.reject(new Error("Not used.")),
        renew: () => Promise.reject(new Error("Not used.")),
        reconcile: () => Promise.reject(new Error("Not used.")),
      },
    }
    return sandbox
  }

  const text = { title: "Add a file", body: "Adds it." }
  const call = {
    toolName: prOpen.name,
    toolUseId: "toolu_pr",
    input: { ...text, reason: "The ticket is done." },
  }

  async function decideCall(repository: string, ticketRun: boolean) {
    const run = await createRun(db, {
      agentId: agent.id,
      trigger,
      title: "Ticket run",
      pool: "plan",
    })
    const published: string[] = []
    const sandbox = ticketSandbox(repository, published)
    const views = new Map()
    const approvedCalls = new Map<string, ApprovedCall>()
    const decision = await approvalDecider(
      db,
      agent,
      run.id,
      { sandbox, ticketRun },
      views,
      approvedCalls,
    )(call)
    return { run, published, sandbox, views, approvedCalls, decision }
  }

  // Bug: the owner cleared the repository, and the ticket run still holds
  // the one run slot on a card that the owner always approves (round 1: 3 of
  // 3 cards, 10m11s). Or the call runs, and its handler refuses it for want
  // of an approved commit, so no pull request opens.
  test("on a cleared repository opens the pull request with no card", async () => {
    const { run, published, sandbox, views, approvedCalls, decision } =
      await decideCall("example/repo", true)

    expect(decision).toEqual({ decision: "allow" })
    expect(views.size).toBe(0)
    // No card and no wait: one stored approval, used by this call.
    expect(await listApprovals(db, run.id)).toMatchObject([
      { wait: 1, state: "approved", commit: head, uses: 1 },
    ])

    const answer = await callApprovals(
      db,
      agent,
      run.id,
      approvedCalls,
    )({ ...call, restart: false })
    if (answer?.state !== "approved") throw new Error("No approved card.")
    const output = await prOpen.handler(text, {
      ...callContext(
        db,
        agent,
        { runId: run.id, toolUseId: call.toolUseId },
        { sandbox },
      ),
      approvedCall: answer.approved,
    })
    expect(JSON.stringify(output)).toContain(
      "https://github.com/example/repo/pull/1",
    )
    expect(published).toEqual([head])
  })

  // Bug: the setting of one repository lets a ticket run on another one, or
  // a run that is not a ticket run, open a pull request with no owner.
  test("on another repository, or in a run that is not a ticket run, still asks", async () => {
    for (const [repository, ticketRun] of [
      ["example/other", true],
      ["example/repo", false],
    ] as const) {
      const { run, views, approvedCalls, decision } = await decideCall(
        repository,
        ticketRun,
      )
      expect(decision).toEqual({ decision: "defer" })
      expect([...views.keys()]).toEqual([call.toolUseId])
      expect(approvedCalls.size).toBe(0)
      expect(
        await callApprovals(
          db,
          agent,
          run.id,
          approvedCalls,
        )({ ...call, restart: false }),
      ).toBeNull()
    }
  })

  // Bug: the service crashed after it approved pr.open and before the call
  // began. The sandbox committed again, and the rerun published the workspace
  // commit of that time, not the commit that the service approved.
  test("after a crash, the rerun uses the stored commit, not the workspace commit", async () => {
    const { run, sandbox, views } = await decideCall("example/repo", true)
    expect(views.size).toBe(0)
    const later = "6".repeat(40)
    const moved: Received = { ...work, head: later, headTree: "7".repeat(40) }
    // The workspace holds another commit now.
    const repository = sandbox.repository
    if (repository === undefined) throw new Error("No repository.")
    repository.receive = async () => moved

    // The run restarts. The cut call gets its use back, and the decider of
    // the new stream takes the stored approval.
    await releaseCutAnswers(db, run.id)
    const approvedCalls = new Map<string, ApprovedCall>()
    const decision = await approvalDecider(
      db,
      agent,
      run.id,
      { sandbox, ticketRun: true },
      new Map(),
      approvedCalls,
    )(call)
    expect(decision).toEqual({ decision: "allow" })
    expect(approvedCalls.get(call.toolUseId)?.commit).toBe(head)
    expect(await listApprovals(db, run.id)).toHaveLength(1)
  })
})
