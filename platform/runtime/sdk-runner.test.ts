// The SDK runner against a fake claude binary (tests/support/fake-claude.ts)
// that plays the recordings over the stream-json protocol. The SDK, the
// hooks and the in-process tools are the real ones. Only the model is not.

import {
  isStored,
  type PlatformEvent,
  type ResultEvent,
} from "@jrnxf/agents/chat/protocol"
import { afterAll, describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { EventEmitter } from "node:events"
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough, Readable } from "node:stream"
import { z } from "zod"

import { defaultLimits } from "../profile/limits"
import { createEventMapper, type MapperState } from "./map-events"
import {
  createEventChannel,
  RunNotLiveError,
  type RunHandle,
  type RunOutcome,
  type Runner,
} from "./runner"
import { runnerContract, type Scenario } from "./runner-contract"
import { CLAUDE_PATH, type RunContainer } from "./sandboxed"
import { createSdkRunner, type SdkRunnerDeps } from "./sdk-runner"
import {
  defineAgent,
  defineTool,
  manual,
  type AgentDefinition,
  type ToolContext,
} from "@/platform/define"
import { recordedSteps } from "@/tests/support/fake-claude-steps"
import { until } from "@/tests/support/service-process"

import type { SDKMessage, SessionStore } from "@anthropic-ai/claude-agent-sdk"

import type { AttachedProcess } from "../sandbox/types"
import type { FakeScript, FakeStep } from "@/tests/support/fake-claude"

const fixtureDir = join(import.meta.dir, "..", "..", "tests", "fixtures", "sdk")
const fakePath = join(import.meta.dir, "..", "..", "tests", "support")
const fixtureSession = "00000000-0000-4000-8000-000000000001"
const root = realpathSync(mkdtempSync(join(tmpdir(), "sdk-runner-test-")))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function load(name: string): SDKMessage[] {
  return readFileSync(join(fixtureDir, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as SDKMessage)
}

type Call = { input: unknown; context: ToolContext }
const calls: Call[] = []

// The tools of the recordings (scripts/record-sdk.ts).
const readNote = defineTool({
  name: "demo.read_note",
  description: "Reads a note by its name.",
  effect: "read",
  input: z.object({ name: z.string() }),
  handler: async (input, context) => {
    calls.push({ input, context })
    if (input.name === "broken") throw new Error("the note store is down")
    return `Note ${input.name}: eggs, milk, bread.`
  },
})
const saveNote = defineTool({
  name: "demo.save_note",
  description: "Saves a note.",
  effect: "write",
  input: z.object({ title: z.string(), body: z.string() }),
  handler: async (input, context) => {
    calls.push({ input, context })
    return `Saved the note ${input.title}.`
  },
})
const sendMail = defineTool({
  name: "demo.send_mail",
  description: "Sends a mail.",
  effect: "write",
  input: z.object({ to: z.string(), subject: z.string() }),
  handler: async () => "sent",
})
const addEvent = defineTool({
  name: "demo.add_event",
  description: "Adds a calendar event.",
  effect: "write",
  input: z.object({ title: z.string(), date: z.string() }),
  handler: async () => "added",
})
const kvGet = defineTool({
  name: "kv.get",
  description: "Reads one key.",
  effect: "read",
  input: z.object({ key: z.string() }),
  handler: async () => "value",
})

const base: AgentDefinition = {
  id: "demo-agent",
  description: "An agent for the tests",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [addEvent, readNote, saveNote, sendMail],
  limits: { maxTurns: 6 },
  title: () => "Demo",
  prompt: () => "Read the note groceries.",
}
const demoAgent = defineAgent(base)
const plainAgent = defineAgent({ ...base, tools: [] })

const store: SessionStore = { append: async () => {}, load: async () => null }
const now = () => 1_000
const context = {
  now: new Date("2026-11-28T07:00:00Z"),
  input: null,
  runNumber: 1,
}

type LogEntry = { kind: string; [key: string]: unknown }

let fakes = 0

// A fake claude that plays the steps. The SDK spawns it with an env that
// holds only the allowlisted names, so the paths go into a wrapper script.
function fake(steps: FakeStep[], options: { lifecycle?: boolean } = {}) {
  const dir = join(root, `fake-${++fakes}`)
  const logPath = join(dir, "log.jsonl")
  const scriptPath = join(dir, "script.json")
  const executable = join(dir, "claude")
  const script: FakeScript = {
    steps,
    log: logPath,
    fixtureDir,
    ...(options.lifecycle === false ? { lifecycle: false } : {}),
  }
  rmSync(dir, { recursive: true, force: true })
  Bun.spawnSync(["mkdir", "-p", dir])
  writeFileSync(scriptPath, JSON.stringify(script))
  writeFileSync(
    executable,
    `#!/bin/sh\nexec "${process.execPath}" "${join(fakePath, "fake-claude.ts")}" "${scriptPath}" "$@"\n`,
  )
  chmodSync(executable, 0o755)
  return {
    executable,
    dataDir: join(dir, "data"),
    log(): LogEntry[] {
      if (!existsSync(logPath)) return []
      return readFileSync(logPath, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as LogEntry)
    },
    // Waits until the child is out of the process table. The child writes
    // its pid in its first log line. Signal 0 sends nothing: it only asks.
    // EPERM means that a process of another user now has the pid, so the
    // child is gone too.
    async gone(): Promise<void> {
      const pid = this.log().find((entry) => entry.kind === "argv")?.pid
      if (typeof pid !== "number") throw new Error("the fake wrote no pid")
      await until(
        "end of the fake claude",
        () => {
          try {
            process.kill(pid, 0)
            return null
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            if (code === "ESRCH" || code === "EPERM") return true
            throw error
          }
        },
        5_000,
      )
    },
  }
}

function runner(
  fakeClaude: ReturnType<typeof fake>,
  deps: Partial<SdkRunnerDeps> = {},
) {
  return createSdkRunner({
    sessionStore: store,
    dataDir: fakeClaude.dataDir,
    credentials: { planToken: "plan-token-for-tests" },
    sourceEnv: { PATH: process.env.PATH, HOME: root },
    now,
    executable: fakeClaude.executable,
    ...deps,
  })
}

// Reads every event, and calls `onEvent` on each one as it comes.
async function drain(
  handle: RunHandle,
  onEvent: (event: PlatformEvent) => void = () => {},
): Promise<{ events: PlatformEvent[]; outcome: RunOutcome }> {
  const events: PlatformEvent[] = []
  for await (const event of handle.events) {
    events.push(event)
    onEvent(event)
  }
  return { events, outcome: await handle.outcome }
}

function mapped(name: string, state?: MapperState): PlatformEvent[] {
  const mapper = createEventMapper({ state, now })
  return load(name).flatMap((message) => mapper.map(message))
}

const steerTypes = new Set(["steer", "steer.read", "steer.remove"])

function lastResult(events: PlatformEvent[]): ResultEvent & { seq: number } {
  const results = events.filter(
    (event): event is ResultEvent & { seq: number } =>
      isStored(event) && event.type === "result",
  )
  const last = results.at(-1)
  if (!last) throw new Error("no result event")
  return last
}

function userTexts(log: LogEntry[]): unknown[] {
  return log
    .filter((entry) => entry.kind === "user")
    .map((entry) => {
      const message = entry.message as {
        message: { content: { text: string }[] }
      }
      return message.message.content.map((part) => part.text).join("")
    })
}

// What the fake ends an interrupted turn with. The shape is a guess from
// sdk.d.ts (terminal_reason aborted_streaming). T11 checks it live.
function interruptResult(): SDKMessage {
  const result = load("text").at(-1)
  if (result?.type !== "result" || result.subtype !== "success") {
    throw new Error("the text recording ends with no result")
  }
  return {
    ...result,
    subtype: "error_during_execution" as const,
    is_error: true,
    stop_reason: null,
    terminal_reason: "aborted_streaming" as const,
    errors: [],
  }
}

const readGroceries: FakeStep = {
  type: "tool",
  server: "demo",
  tool: "read_note",
  toolUseId: "toolu_fixture_01",
  input: { name: "groceries" },
}

// The line of a recording that holds the nth message of a kind.
function lineOf(
  name: string,
  match: (message: SDKMessage) => boolean,
  nth = 0,
): number {
  const lines = load(name).flatMap((message, at) =>
    match(message) ? [at] : [],
  )
  const at = lines[nth]
  if (at === undefined) throw new Error(`${name} has no such line`)
  return at
}

const isModelCall = (message: SDKMessage) =>
  message.type === "stream_event" && message.event.type === "message_start"
const isTextDelta = (message: SDKMessage) =>
  message.type === "stream_event" &&
  message.event.type === "content_block_delta" &&
  message.event.delta.type === "text_delta"

// The agent and the script of each scenario of the contract. The tool steps
// come from the recording. The child does not wait for the reader of its
// events, so where a test acts on a live run, the script waits for that act.
function scenarioScript(scenario: Scenario): {
  agent: typeof demoAgent
  start: FakeStep[]
  resume?: FakeStep[]
} {
  const play = (name: string, range?: { from?: number; to?: number }) =>
    recordedSteps(fixtureDir, `${name}.jsonl`, range)
  const first: FakeStep = { type: "wait_user" }
  // The recording with the step `hold` before its line `at`.
  const held = (name: string, at: number, hold: FakeStep): FakeStep[] => [
    first,
    ...play(name, { to: at }),
    hold,
    ...play(name, { from: at }),
  ]
  switch (scenario) {
    case "answer":
      return { agent: plainAgent, start: [first, ...play("text")] }
    case "answer-steered-late":
      // The CLI wrote its last result after the runner accepted the steer
      // and before the pump read that result, so the result counts no
      // waiting turn. The runner must take the message back, or the CLI
      // starts an extra turn after the end.
      return {
        agent: plainAgent,
        start: held(
          "text",
          lineOf("text", (message) => message.type === "result"),
          { type: "wait_queued" },
        ),
      }
    case "answer-cut":
      return {
        agent: plainAgent,
        start: [
          first,
          ...play("text", { to: lineOf("text", isTextDelta) + 1 }),
          { type: "wait_interrupt", result: interruptResult() },
        ],
      }
    case "tool-steered":
      return {
        agent: demoAgent,
        start: held("tool-call", lineOf("tool-call", isModelCall, 1), {
          type: "wait_user",
        }),
      }
    case "tool-steer-removed":
      // The script goes on only when the runner took the steer back from
      // the queue of the CLI, so the case of the contract also proves the
      // cancel request.
      return {
        agent: demoAgent,
        start: held("tool-call", lineOf("tool-call", isModelCall, 1), {
          type: "wait_cancel",
        }),
      }
    case "defer":
      return {
        agent: demoAgent,
        start: [first, ...play("defer-allow.start")],
        resume: [first, ...play("defer-allow.resume")],
      }
  }
}

// A runner that plays a scenario of the contract: one child for the start,
// and one for the resume when the scenario has one. The grace time is far
// above a test, so a run that ends after an interrupt ended on the
// interrupt, and not on the abort.
function contractRun(scenario: Scenario, deps: Partial<SdkRunnerDeps> = {}) {
  const script = scenarioScript(scenario)
  const claude = fake(script.start)
  const resumed = script.resume ? fake(script.resume) : null
  const sdk = (child: ReturnType<typeof fake>) =>
    runner(child, { interruptGraceMs: 60_000, ...deps })
  const contract: Runner = {
    start: (input) => sdk(claude).start(input),
    resume(input) {
      if (resumed === null) throw new Error(`${scenario} has no resume`)
      return sdk(resumed).resume(input)
    },
  }
  return {
    runner: contract,
    input: { agent: script.agent, run: { id: "run-0001" }, context },
    /** The child of the start, for what it saw of the runner. */
    claude,
    /** The child of the resume. */
    resumed,
  }
}

runnerContract("SdkRunner", contractRun)

// What the SDK runner tells the CLI in the cases of the contract. Only the
// log of the child shows it.
// Each test starts a child, so each has the 10 s limit of the contract cases.
describe("SdkRunner and the CLI", () => {
  test("a start gives the CLI the prompt of the agent and no session to resume, and closes its input at the result", async () => {
    const { runner, input, claude } = contractRun("answer")
    await drain(runner.start(input))
    const log = claude.log()
    expect(userTexts(log)).toEqual(["Read the note groceries."])
    expect(log.at(-2)).toEqual({ kind: "eof" })
    expect(log.at(-1)).toEqual({ kind: "exit", code: 0 })
    const argv = log[0]?.argv as string[]
    expect(argv).toContain("--input-format")
    expect(argv.some((arg) => arg.startsWith("--resume"))).toBe(false)
  }, 10_000)

  test("run B does not see the note", async () => {
    const { runner, input, claude } = contractRun("answer")
    const note = '<reminder-note set-by="the owner">\nPR #12\n</reminder-note>'
    await drain(
      runner.start({ ...input, run: { ...input.run, reminderNote: note } }),
    )
    // The note follows the prompt of the agent in the first message.
    expect(userTexts(claude.log())).toEqual([
      `Read the note groceries.\n\n${note}`,
    ])
  }, 10_000)

  test("a defer runs no handler and closes the input, and the resume names the session, sends an empty prompt and runs the call that the owner allowed", async () => {
    calls.length = 0
    const { runner, input, claude, resumed } = contractRun("defer")
    const first = await drain(runner.start(input))
    expect(calls).toEqual([])
    expect(claude.log().at(-2)).toEqual({ kind: "eof" })

    // On resume, the CLI runs the deferred call before system:init.
    await drain(
      runner.resume({
        ...input,
        decide: () => ({ decision: "allow" }),
        sessionId: first.outcome.sessionId ?? "",
        mapperState: first.outcome.mapperState,
      }),
    )
    // The handler gets the input without the reason that the model gave.
    expect(calls.map((call) => call.input)).toEqual([
      { title: "trip", body: "pack the tent" },
    ])
    const log = resumed?.log() ?? []
    const argv = log[0]?.argv as string[]
    expect(argv).toContain(`--resume=${fixtureSession}`)
    expect(userTexts(log)).toEqual([""])
  }, 10_000)

  // A retry resumes the session of the failed run. With no fork, the new run
  // writes into the session of the old one.
  test("a resume that asks for a fork tells the CLI to fork the session", async () => {
    const { runner, input, resumed } = contractRun("defer")
    const first = await drain(runner.start(input))
    await drain(
      runner.resume({
        ...input,
        decide: () => ({ decision: "allow" }),
        sessionId: first.outcome.sessionId ?? "",
        mapperState: first.outcome.mapperState,
        forkSession: true,
      }),
    )
    expect(resumed?.log()[0]?.argv).toContain("--fork-session")
  }, 10_000)

  test("a steer goes to the CLI as a user message with the priority next", async () => {
    const { runner, input, claude } = contractRun("tool-steered")
    const handle = runner.start(input)
    await drain(handle, (event) => {
      if (event.type === "run.start") handle.steer("Also the sea.")
    })
    // The CLI got the text as a user message, and the live run reads it next.
    const users = claude.log().filter((entry) => entry.kind === "user")
    expect(users).toHaveLength(2)
    expect(users[1]?.message).toMatchObject({
      priority: "next",
      message: { content: [{ type: "text", text: "Also the sea." }] },
    })
  }, 10_000)

  test.each([
    ["the last result", "answer-steered-late", () => null],
    ["an interrupt", "answer-cut", (handle: RunHandle) => handle.interrupt()],
  ] as const)(
    "%s takes a queued steer back from the CLI, so the CLI starts no turn for it",
    async (_name, scenario, act) => {
      const { runner, input, claude } = contractRun(scenario)
      const handle = runner.start(input)
      let acting: Promise<unknown> | null = null
      await drain(handle, (event) => {
        if (event.type !== "run.start") return
        handle.steer("Never mind.")
        acting = act(handle)
      })
      await acting
      const log = claude.log()
      expect(
        log.filter((entry) => entry.kind === "control").map((e) => e.subtype),
      ).toContain("cancel_async_message")
      expect(log.at(-1)).toEqual({ kind: "exit", code: 0 })
    },
    10_000,
  )

  test("two interrupts at once send the child one interrupt request and start one grace timer, and the child ends with no abort", async () => {
    // The grace time is far above the time limit of a test, so a test that
    // ends shows that the child stopped on the interrupt, and not on the abort.
    const graceMs = 54_321
    const timers: unknown[] = []
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: []) => {
      if (ms === graceMs) timers.push(ms)
      return realSetTimeout(fn, ms, ...rest)
    }) as typeof setTimeout
    try {
      const { runner, input, claude } = contractRun("answer-cut", {
        interruptGraceMs: graceMs,
      })
      const handle = runner.start(input)
      let both: Promise<unknown> | null = null
      await drain(handle, (event) => {
        if (event.type !== "run.start") return
        both = Promise.all([handle.interrupt(), handle.interrupt()])
      })
      await both
      expect(timers).toHaveLength(1)
      const log = claude.log()
      expect(log.filter((entry) => entry.subtype === "interrupt")).toHaveLength(
        1,
      )
      expect(log.at(-2)).toEqual({ kind: "eof" })
      expect(log.at(-1)).toEqual({ kind: "exit", code: 0 })
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
  }, 10_000)
})

describe("SdkRunner", () => {
  test("a tool call runs the handler with the tool_use_id of the model call", async () => {
    calls.length = 0
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "tool-call.jsonl", to: 7 },
      readGroceries,
      { type: "fixture", file: "tool-call.jsonl", from: 7 },
    ])
    const { outcome } = await drain(
      runner(claude).start({
        agent: demoAgent,
        run: { id: "run-0002" },
        context,
      }),
    )
    expect(outcome.status).toBe("finished")
    expect(calls).toEqual([
      {
        input: { name: "groceries" },
        context: {
          run: { id: "run-0002" },
          agent: { id: "demo-agent" },
          toolCall: { id: "toolu_fixture_01", attempt: 1 },
          store: expect.anything(),
        },
      },
    ])
    expect(claude.log().filter((entry) => entry.kind === "hook")).toEqual([
      {
        kind: "hook",
        toolUseId: "toolu_fixture_01",
        decision: "allow",
        reason: null,
      },
    ])
  })

  test("the run fails at start when the init tools differ, before any tool runs", async () => {
    calls.length = 0
    const agent = defineAgent({ ...base, tools: [readNote, kvGet] })
    // The fake calls the tool at once after system:init, as fast as the
    // protocol allows.
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "tool-call.jsonl", to: 1 },
      readGroceries,
      { type: "fixture", file: "tool-call.jsonl", from: 1 },
    ])
    const { events, outcome } = await drain(
      runner(claude).start({ agent, run: { id: "run-0003" }, context }),
    )
    expect(calls).toEqual([])
    expect(claude.log().some((entry) => entry.kind === "tool")).toBe(false)
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") return
    expect(outcome.failure).toEqual({
      kind: "init_tools",
      missing: ["mcp__kv__get"],
      extra: [
        "mcp__demo__add_event",
        "mcp__demo__save_note",
        "mcp__demo__send_mail",
      ],
      message: expect.stringContaining("mcp__kv__get"),
    })
    expect(outcome.result).toBeNull()
    expect(events.some((event) => event.type === "result")).toBe(false)
  })

  test("a mirror_error goes on to the events, and the run reads past its result", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "mirror-error.jsonl" },
    ])
    const { events, outcome } = await drain(
      runner(claude).start({
        agent: plainAgent,
        run: { id: "run-0005" },
        context,
      }),
    )
    expect(
      events.filter((event) => event.type === "mirror_error"),
    ).toHaveLength(2)
    expect(events).toEqual(mapped("mirror-error"))
    expect(outcome.status).toBe("finished")
  })

  test("the input stays open while the result says that turns wait", async () => {
    const text = load("text")
    const result = text.at(-1)
    if (result?.type !== "result") throw new Error("no result")
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 28 },
      { type: "emit", message: { ...result, queued_turn_count: 1 } },
      { type: "sleep", ms: 300 },
      { type: "mark", label: "second turn" },
      { type: "fixture", file: "text.jsonl", from: 24 },
    ])
    const { outcome } = await drain(
      runner(claude).start({
        agent: plainAgent,
        run: { id: "run-0006" },
        context,
      }),
    )
    expect(outcome.status).toBe("finished")
    const kinds = claude.log().map((entry) => entry.kind)
    expect(kinds.indexOf("mark")).toBeGreaterThan(-1)
    expect(kinds.indexOf("eof")).toBeGreaterThan(kinds.indexOf("mark"))
  })

  // Bug: "a cancel or a limit after a turn with a queued steer ends the run
  // as succeeded", as the kill of the run ends `claude` in the sandbox in
  // the next turn, and the result of the turn before stayed the outcome.
  test("a child that dies after the result of a turn with queued turns fails the run as a process", async () => {
    const text = load("text")
    const result = text.at(-1)
    if (result?.type !== "result") throw new Error("no result")
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 28 },
      { type: "emit", message: { ...result, queued_turn_count: 1 } },
      { type: "exit", code: 137 },
    ])
    const { outcome } = await drain(
      runner(claude).start({
        agent: plainAgent,
        run: { id: "run-0035" },
        context,
      }),
    )
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") return
    expect(outcome.failure.kind).toBe("process")
  })

  // Bug: `claude` keeps a background subagent after the last result of the
  // main turn. A child that died while the subagent worked ended the run as
  // succeeded, with the word of the main turn as its result.
  test("a child that dies while a background subagent works fails the run as a process", async () => {
    const result = load("text").at(-1)
    if (result?.type !== "result") throw new Error("no result")
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 28 },
      {
        type: "emit",
        message: {
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [{ task_id: "a1", task_type: "local_agent" }],
          session_id: result.session_id,
          uuid: "00000000-0000-4000-8000-0000000000b1",
        },
      },
      { type: "emit", message: result },
      { type: "exit", code: 137 },
    ])
    const { outcome } = await drain(
      runner(claude).start({
        agent: plainAgent,
        run: { id: "run-0036" },
        context,
      }),
    )
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") return
    expect(outcome.failure.kind).toBe("process")
  })

  // Bug: after the last result, a stop for a deploy waited for a background
  // subagent to end by itself, so the deploy waited as long as it worked.
  // The list of background tasks can also come after the result and the
  // stop.
  test.each([
    ["before", false],
    ["after", true],
  ])(
    "a stop for a deploy kills a child whose background subagent works after the last result (list %s the result)",
    async (_, late) => {
      const result = load("text").at(-1)
      if (result?.type !== "result") throw new Error("no result")
      const list: FakeStep = {
        type: "emit",
        message: {
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [{ task_id: "a1", task_type: "local_agent" }],
          session_id: result.session_id,
          uuid: "00000000-0000-4000-8000-0000000000b2",
        },
      }
      const last: FakeStep = { type: "emit", message: result }
      const claude = fake([
        { type: "wait_user" },
        { type: "fixture", file: "text.jsonl", to: 28 },
        ...(late
          ? [
              { type: "outlive_input" } as const,
              last,
              { type: "sleep", ms: 300 } as const,
              list,
            ]
          : [list, last]),
        { type: "hang" },
      ])
      const handle = runner(claude, { interruptGraceMs: 60_000 }).start({
        agent: plainAgent,
        run: { id: "run-0038" },
        context,
      })
      const { outcome } = await drain(handle, (event) => {
        if (event.type === "result") void handle.interrupt({ now: true })
      })
      // The run goes on at the next start.
      expect(outcome.status).toBe("interrupted")
      await claude.gone()
    },
    10_000,
  )

  // Bug: a defer while a background subagent worked did not pause the run.
  // `claude` ran one more turn on the report of the subagent, and its result
  // ended the run with the call of the owner still open.
  // The list of background tasks can come before or after the result.
  test.each([
    ["before", false],
    ["after", true],
  ])(
    "a defer pauses the run while a background subagent works (list %s the result)",
    async (_, late) => {
      const pause = load("defer-allow.start").at(-1)
      const report = load("text").at(-1)
      if (pause?.type !== "result" || report?.type !== "result") {
        throw new Error("no result")
      }
      const list: FakeStep = {
        type: "emit",
        message: {
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [{ task_id: "a1", task_type: "local_agent" }],
          session_id: pause.session_id,
          uuid: "00000000-0000-4000-8000-0000000000b3",
        },
      }
      const result: FakeStep = { type: "emit", message: pause }
      const claude = fake([
        { type: "wait_user" },
        ...recordedSteps(fixtureDir, "defer-allow.start.jsonl", { to: 18 }),
        { type: "outlive_input" },
        ...(late ? [result, list] : [list, result]),
        { type: "emit", message: { ...report, session_id: pause.session_id } },
        { type: "exit", code: 0 },
      ])
      const { outcome } = await drain(
        runner(claude, { interruptGraceMs: 60_000 }).start({
          agent: demoAgent,
          run: { id: "run-0039" },
          context,
        }),
      )
      expect(outcome.status).toBe("deferred")
    },
  )

  // Bug: the start result of a background Agent call ended the live output
  // of the open calls of its subagent, so a Bash call of the subagent that
  // started first showed no output while it ran.
  test("the start result of a background Agent call keeps the live output of its subagent", async () => {
    const recording = load("sandbox-builtins")
    const line = (at: number) => {
      const message = recording[at]
      if (message === undefined) throw new Error(`no line ${at}`)
      // Only the first block of each line changes.
      return structuredClone(message) as unknown as {
        message: { content: [Record<string, unknown>] }
      }
    }
    const block = (frame: ReturnType<typeof line>) => frame.message.content[0]
    // The Agent call of the recording, in the background, and the Bash call
    // of its subagent before the start result of the Agent call.
    const agentCall = line(143)
    block(agentCall).input = {
      ...Object(block(agentCall).input),
      run_in_background: true,
    }
    const subagentBash = line(153)
    block(subagentBash).input = {
      ...Object(block(subagentBash).input),
      command: "make",
    }
    const started = line(157)
    block(started).content = "Async agent launched."
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "sandbox-builtins.jsonl", to: 3 },
      { type: "emit", message: agentCall },
      { type: "emit", message: subagentBash },
      { type: "emit", message: started },
      { type: "sleep", ms: 2500 },
      { type: "emit", message: recording[230] },
    ])
    // The file of the Bash call, as the command prefix writes it.
    const file = `1000000000-42`
    const shell = "eval 'make' < /dev/null && pwd -P >| /tmp/claude-1-cwd"
    const listing = [
      `C ${file} ${Buffer.from(shell).toString("base64")}`,
      `O ${file} 0 ${Buffer.from("building\n").toString("base64")}`,
    ]
    const container: RunContainer = {
      attach: (command, options) => {
        if (command[0] === CLAUDE_PATH) {
          return spawn(claude.executable, command.slice(1), {
            env: { ...options.env, PATH: process.env.PATH },
            stdio: ["pipe", "pipe", "pipe"],
          }) as unknown as AttachedProcess
        }
        const stdout = Readable.from([Buffer.from(listing.join("\n") + "\n")])
        return Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout,
          killed: false,
          exitCode: null,
          kill: () => true,
        }) as unknown as AttachedProcess
      },
      proxyEnv: {},
      branch: "agents/run-0037",
      repository: "example/project",
      network: "limited",
      limits: { ...defaultLimits, commandSec: 90 },
    }
    const agent = defineAgent({
      ...base,
      tools: [],
      workspace: {
        repository: "example/repo",
        egress: [],
      },
    })
    const { events, outcome } = await drain(
      runner(claude).start({
        agent,
        run: { id: "run-0037" },
        context,
        container,
      }),
    )
    expect(outcome.status).toBe("finished")
    const step = events.find(
      (event) =>
        event.type === "step.start" && event.toolUseId === "toolu_fixture_09",
    )
    expect(step).toBeDefined()
    expect(
      events.filter(
        (event) =>
          event.type === "tool.output" &&
          event.step === (step as { step: number }).step,
      ),
    ).not.toEqual([])
  })

  test("an error result fails the run, and the throw of the iterator after it keeps the result", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "error-max-turns.jsonl", to: 7 },
      readGroceries,
      { type: "fixture", file: "error-max-turns.jsonl", from: 7 },
      { type: "exit", code: 1 },
    ])
    const { events, outcome } = await drain(
      runner(claude).start({
        agent: demoAgent,
        run: { id: "run-0007" },
        context,
      }),
    )
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") return
    expect(outcome.failure).toEqual({
      kind: "result",
      subtype: "error_max_turns",
      message: expect.stringContaining("error_max_turns"),
    })
    expect(outcome.result).toEqual(lastResult(events))
  })

  test("a child that ends with no result fails the run", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 2 },
      { type: "exit", code: 1 },
    ])
    const { outcome } = await drain(
      runner(claude).start({
        agent: plainAgent,
        run: { id: "run-0008" },
        context,
      }),
    )
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") return
    expect(outcome.failure.kind).toBe("process")
    expect(outcome.result).toBeNull()
    expect(outcome.sessionId).toBe(fixtureSession)
  })

  // Bug: a child that exits at startup showed only the first line of its
  // error, and nothing named the CLI version or the flags it got.
  test("a child that exits at startup keeps its full error and the start facts in the detail", async () => {
    const claude = fake([
      {
        type: "stderr",
        text: "Error: --json-schema is not valid\nsee line 2\n",
      },
      { type: "exit", code: 1 },
    ])
    const { outcome } = await drain(
      runner(claude).start({
        agent: plainAgent,
        run: { id: "run-0009" },
        context,
      }),
    )
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed" || outcome.failure.kind !== "process") {
      throw new Error(`expected a process failure, got ${outcome.status}`)
    }
    expect(outcome.failure.message).not.toContain("see line 2")
    expect(outcome.failure.detail).toContain("see line 2")
    expect(outcome.failure.detail).toContain(`Model: ${plainAgent.model}`)
  })

  // A startup exit sends no system:init, so the version comes from the SDK.
  test("the detail of a failed child of the bundled CLI names the version that ships with the SDK", async () => {
    const exits = (() => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error("The process exited with code 1")),
      }),
    })) as unknown as NonNullable<SdkRunnerDeps["query"]>
    const { outcome } = await drain(
      runner(fake([]), { executable: undefined, query: exits }).start({
        agent: plainAgent,
        run: { id: "run-0048" },
        context,
      }),
    )
    if (outcome.status !== "failed" || outcome.failure.kind !== "process") {
      throw new Error(`expected a process failure, got ${outcome.status}`)
    }
    expect(outcome.failure.detail).toMatch(
      /^Claude Code: \d+\.\d+\.\d+, bundled with the Agent SDK$/m,
    )
  })

  test("a tool handler that fails stops the run with a tool failure, interrupts the turn and maps no later step", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "tool-call.jsonl", to: 7 },
      { ...readGroceries, input: { name: "broken" } },
      // The CLI ends the failed step with an error result, and its model
      // goes on for a while before the child stops.
      {
        type: "emit",
        message: {
          type: "user",
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_fixture_01",
                is_error: true,
                content: [{ type: "text", text: "interrupted" }],
              },
            ],
          },
          parent_tool_use_id: null,
          session_id: fixtureSession,
        },
      },
      { type: "fixture", file: "tool-call.jsonl", from: 12, to: 23 },
      { type: "wait_interrupt", result: interruptResult() },
    ])
    // A grace far above the test proves that the interrupt stopped the
    // child, and not the abort.
    const { events, outcome } = await drain(
      runner(claude, { interruptGraceMs: 60_000 }).start({
        agent: demoAgent,
        run: { id: "run-0023" },
        context,
      }),
    )
    // The failure stays the reason, and the run is not marked interrupted.
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") return
    expect(outcome.failure).toEqual({
      kind: "tool",
      toolName: "demo.read_note",
      toolUseId: "toolu_fixture_01",
      message: "the note store is down",
      facts: { layer: "tool", status: null },
    })
    const steps = events.flatMap((event) =>
      "step" in event && typeof event.step === "number" ? [event.step] : [],
    )
    expect(Math.max(...steps)).toBe(1)
    expect(events.filter((event) => event.type === "step.start")).toHaveLength(
      1,
    )
    expect(
      events.find((event) => event.type === "step.end" && event.step === 1),
    ).toMatchObject({ status: "error" })
    expect(events.find((event) => event.type === "tool.result")).toMatchObject({
      step: 1,
      isError: true,
    })
    expect(outcome.mapperState.nextStep).toBe(2)
    expect(
      claude.log().filter((entry) => entry.kind === "control"),
    ).toContainEqual({ kind: "control", subtype: "interrupt" })
  })

  test("a run that cannot start fails with the reason, and the events end", async () => {
    const claude = fake([{ type: "wait_user" }])
    const handle = runner(claude, { credentials: {} }).start({
      agent: plainAgent,
      run: { id: "run-0010" },
      context,
    })
    const { events, outcome } = await drain(handle)
    expect(events).toEqual([])
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") return
    expect(outcome.failure.kind).toBe("start")
    expect(outcome.failure.message).toContain("CLAUDE_CODE_OAUTH_TOKEN")
    expect(claude.log()).toEqual([])
  })

  test("with no lifecycle frame, the stamp of the model call marks the steer read", async () => {
    const claude = fake(
      [
        { type: "wait_user" },
        { type: "fixture", file: "text.jsonl", to: 2 },
        { type: "wait_user" },
        { type: "fixture", file: "text.jsonl", from: 2 },
      ],
      { lifecycle: false },
    )
    const handle = runner(claude).start({
      agent: plainAgent,
      run: { id: "run-0019" },
      context,
    })
    let id = ""
    const { events } = await drain(handle, (event) => {
      if (event.type === "run.start") id = handle.steer("Also the sea.").id
    })
    const types = events.map((event) => event.type)
    expect(events.find((event) => event.type === "steer.read")).toEqual({
      type: "steer.read",
      id,
      seq: expect.any(Number),
    })
    expect(types.indexOf("steer.read")).toBeLessThan(
      types.indexOf("step.start"),
    )
  })

  // Bug: "a plain steer after a /skill steer reaches the model before the
  // skill". `claude` 2.1.332 takes a plain message into the turn in flight,
  // but starts a `/` message only after the result of that turn, and that
  // result counts no queued turn (tests/live/steer-order.live.ts). The fake
  // plays that order.
  test("a steer after a / steer reaches the CLI only when the CLI starts the / steer", async () => {
    const text = load("text")
    const result = text.at(-1)
    if (result?.type !== "result") throw new Error("no result")
    const end = text.length - 1
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 2 },
      { type: "wait_queued" },
      // Time for a second message that the runner pushes at once.
      { type: "sleep", ms: 300 },
      { type: "fixture", file: "text.jsonl", from: 2, to: end },
      { type: "emit", message: { ...result, queued_turn_count: 0 } },
      { type: "mark", label: "start the / steer" },
      { type: "wait_user" },
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", from: 2 },
    ])
    const handle = runner(claude).start({
      agent: plainAgent,
      run: { id: "run-0049" },
      context,
    })
    const { events, outcome } = await drain(handle, (event) => {
      if (event.type !== "run.start") return
      handle.steer("/marker Say the word.")
      handle.steer("Also the sea.")
    })
    expect(outcome.status).toBe("finished")
    expect(outcome.undeliveredSteers).toEqual([])
    const order = claude
      .log()
      .flatMap((entry) =>
        entry.kind === "mark"
          ? [entry.label]
          : entry.kind === "user"
            ? userTexts([entry])
            : [],
      )
    expect(order).toEqual([
      "Read the note groceries.",
      "/marker Say the word.",
      "start the / steer",
      "Also the sea.",
    ])
    expect(events.filter((event) => event.type === "steer.read")).toHaveLength(
      2,
    )
  })

  // Bug: "a /skill steer with an image does not start the skill". `claude`
  // 2.1.332 takes a message as a skill call only when its last block is a
  // `/` text, so the image block must go before the text
  // (tests/live/skills.live.ts). The steer after it then waits, as after a
  // `/` steer with no image.
  test("a / steer with an image goes with its text last, and the steer after it waits for its start", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 2 },
      { type: "wait_queued" },
      // Time for a second message that the runner pushes at once.
      { type: "sleep", ms: 300 },
      { type: "mark", label: "the next model call" },
      { type: "wait_user" },
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", from: 2 },
    ])
    const handle = runner(claude).start({
      agent: plainAgent,
      run: { id: "run-0051" },
      context,
    })
    const image = {
      type: "image" as const,
      source: {
        type: "base64" as const,
        media_type: "image/png" as const,
        data: "aGk=",
      },
    }
    await drain(handle, (event) => {
      if (event.type !== "run.start") return
      handle.steer("/marker Say the word.", {
        id: crypto.randomUUID(),
        refs: [],
        images: [image],
        lines: [],
      })
      handle.steer("Also the sea.")
    })
    const order = claude
      .log()
      .flatMap((entry) =>
        entry.kind === "mark"
          ? [entry.label]
          : entry.kind === "user"
            ? userTexts([entry])
            : [],
      )
    expect(order).toEqual([
      "Read the note groceries.",
      "/marker Say the word.",
      "the next model call",
      "Also the sea.",
    ])
    const slash = claude.log().filter((entry) => entry.kind === "user")[1]
    const blocks = (
      slash?.message as { message: { content: { type: string }[] } } | undefined
    )?.message.content.map((block) => block.type)
    expect(blocks).toEqual(["image", "text"])
  })

  // Bug: "a run never ends when `claude` starts no turn for a queued /
  // steer", as the result before it counts no queued turn.
  test("a result with a / steer that the CLI never starts ends the run after the queued wait, and the steer is undelivered", async () => {
    const text = load("text")
    const result = text.at(-1)
    if (result?.type !== "result") throw new Error("no result")
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 2 },
      { type: "wait_queued" },
      { type: "fixture", file: "text.jsonl", from: 2, to: text.length - 1 },
      { type: "emit", message: { ...result, queued_turn_count: 0 } },
      { type: "wait_cancel" },
    ])
    const handle = runner(claude, { steerWaits: { queuedMs: 100 } }).start({
      agent: plainAgent,
      run: { id: "run-0050" },
      context,
    })
    let id = ""
    const { outcome } = await drain(handle, (event) => {
      if (event.type === "run.start") id = handle.steer("/marker Hi.").id
    })
    expect(outcome.status).toBe("finished")
    expect(outcome.undeliveredSteers).toEqual([{ id, text: "/marker Hi." }])
  })

  test.each([
    ["does not stop after the interrupt", [], 100],
    [
      "never answers the interrupt request",
      [{ type: "ignore_interrupts" }],
      200,
    ],
  ] as const)(
    "a run with a child that %s ends as interrupted after the grace time, with one interrupt sent and the child gone",
    async (_name, extra, interruptGraceMs) => {
      // The child hangs and ignores the end of its input, so only a signal
      // ends it: the grace timer aborts, and the SDK sends SIGTERM 2 s after
      // the abort. The test reads no clock, because the start of the child
      // takes seconds on a busy machine.
      const claude = fake([
        { type: "wait_user" },
        ...extra,
        { type: "fixture", file: "text.jsonl", to: 2 },
        { type: "hang" },
      ])
      const handle = runner(claude, { interruptGraceMs }).start({
        agent: plainAgent,
        run: { id: "run-0013" },
        context,
      })
      let interrupting: Promise<void> | null = null
      const { outcome } = await drain(handle, (event) => {
        if (event.type === "run.start") interrupting = handle.interrupt()
      })
      await interrupting
      expect(outcome.status).toBe("interrupted")
      expect(outcome.result).toBeNull()
      expect(
        claude.log().filter((entry) => entry.subtype === "interrupt"),
      ).toHaveLength(1)
      // The run ends when the output of the child ends. Its parent takes
      // the dead child out of the process table a moment later.
      await claude.gone()
    },
    10_000,
  )

  test("a stop for a deploy kills the child at once, with no SDK interrupt", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 2 },
      { type: "hang" },
    ])
    // A grace time far above the timeout of the test proves that the abort
    // did not wait for it.
    const handle = runner(claude, { interruptGraceMs: 60_000 }).start({
      agent: plainAgent,
      run: { id: "run-0024" },
      context,
    })
    const { outcome } = await drain(handle, (event) => {
      if (event.type === "run.start") void handle.interrupt({ now: true })
    })
    expect(outcome.status).toBe("interrupted")
    expect(outcome.result).toBeNull()
    // The SDK sends SIGTERM 2 s after the abort.
    await claude.gone()
    // No interrupt request, so the CLI writes no end of the turn into the
    // transcript, and the next start resumes the session as it was.
    expect(
      claude.log().filter((entry) => entry.subtype === "interrupt"),
    ).toHaveLength(0)
    expect(() => handle.steer("too late")).toThrow(RunNotLiveError)
  }, 10_000)
})

// A query that the test drives by hand: it sends the messages of a recording
// when the test says so, and it answers a take-back of a steer from a
// deferred promise. The races of the steer waits then need no sleeps.
function scriptedQuery() {
  const messages = createEventChannel<SDKMessage>()
  const cancels: { id: string; answer: (cancelled: boolean) => void }[] = []
  let cancelCalled: () => void = () => {}
  const cancelAsked = new Promise<void>((resolve) => (cancelCalled = resolve))
  let promptClosed: () => void = () => {}
  const promptEnded = new Promise<void>((resolve) => (promptClosed = resolve))
  let autoAnswer: boolean | null = null
  const fakeQuery: NonNullable<SdkRunnerDeps["query"]> = (args) => {
    void (async () => {
      for await (const message of args.prompt as AsyncIterable<unknown>) {
        void message
      }
      promptClosed()
    })()
    return {
      [Symbol.asyncIterator]: () => messages.iterable[Symbol.asyncIterator](),
      interrupt: async () => {},
      cancelAsyncMessage: (id: string) =>
        new Promise<boolean>((resolve) => {
          cancelCalled()
          if (autoAnswer !== null) return resolve(autoAnswer)
          cancels.push({ id, answer: resolve })
        }),
    } as unknown as ReturnType<NonNullable<SdkRunnerDeps["query"]>>
  }
  return {
    query: fakeQuery,
    send(list: SDKMessage[]) {
      for (const message of list) messages.push(message)
    },
    end: () => messages.close(),
    cancelAsked,
    promptEnded,
    /** Every later take-back answers at once. */
    answerAll(answer: boolean) {
      autoAnswer = answer
    },
    cancels,
  }
}

describe("SdkRunner steer waits", () => {
  const waits = { queuedMs: 1, cancelMs: 20, removeMs: 30 }

  test("a remove that no read follows tells the owner read, and the steer is read in the log", async () => {
    const text = load("text")
    const script = scriptedQuery()
    script.answerAll(false)
    const handle = runner(fake([]), {
      query: script.query,
      steerWaits: waits,
    }).start({ agent: plainAgent, run: { id: "run-0031" }, context })
    const draining = drain(handle)
    script.send(text.slice(0, 2))
    const { id } = handle.steer("Also the sea.")
    expect(await handle.removeSteer(id)).toBe("read")
    script.send(text.slice(2))
    script.end()
    const { events, outcome } = await draining
    expect(outcome.undeliveredSteers).toEqual([])
    expect(events.filter((event) => steerTypes.has(event.type))).toEqual([
      { type: "steer", id, text: "Also the sea.", seq: expect.any(Number) },
      { type: "steer.read", id, seq: expect.any(Number) },
    ])
  })

  test("a remove that answers after the stream ended is dropped, with no event after the end", async () => {
    const text = load("text")
    const script = scriptedQuery()
    const handle = runner(fake([]), {
      query: script.query,
      steerWaits: waits,
    }).start({ agent: plainAgent, run: { id: "run-0032" }, context })
    const draining = drain(handle)
    script.send(text.slice(0, 2))
    const { id } = handle.steer("Also the sea.")
    const removal = handle.removeSteer(id)
    await script.cancelAsked
    script.send(text.slice(2))
    script.end()
    const { events, outcome } = await draining
    // The stream ended while the take-back was in flight.
    expect(outcome.undeliveredSteers).toEqual([{ id, text: "Also the sea." }])
    script.cancels[0]?.answer(true)
    expect(await removal).toBe("dropped")
    expect(events.some((event) => event.type === "steer.remove")).toBe(false)
  })

  test("a remove whose cancelled frame comes before the cancel answer is removed", async () => {
    const text = load("text")
    const script = scriptedQuery()
    const handle = runner(fake([]), {
      query: script.query,
      steerWaits: waits,
    }).start({ agent: plainAgent, run: { id: "run-0034" }, context })
    const draining = drain(handle)
    script.send(text.slice(0, 2))
    const { id } = handle.steer("Also the sea.")
    const removal = handle.removeSteer(id)
    await script.cancelAsked
    // The CLI sends its frame first, and answers the cancel after it.
    script.send([
      {
        type: "command_lifecycle",
        command_uuid: id,
        state: "cancelled",
      } as unknown as SDKMessage,
    ])
    await new Promise((resolve) => setImmediate(resolve))
    script.cancels[0]?.answer(true)
    expect(await removal).toBe("removed")
    script.send(text.slice(2))
    script.end()
    const { events, outcome } = await draining
    expect(outcome.undeliveredSteers).toEqual([])
    expect(events.filter((event) => steerTypes.has(event.type))).toEqual([
      { type: "steer", id, text: "Also the sea.", seq: expect.any(Number) },
      { type: "steer.remove", id, seq: expect.any(Number) },
    ])
  })

  test("a remove that waits for a sign does not hold the input open after the last result", async () => {
    const text = load("text")
    const script = scriptedQuery()
    script.answerAll(false)
    const handle = runner(fake([]), {
      query: script.query,
      steerWaits: { queuedMs: 1, cancelMs: 20, removeMs: 1_000_000 },
    }).start({ agent: plainAgent, run: { id: "run-0033" }, context })
    const draining = drain(handle)
    script.send(text.slice(0, 2))
    const { id } = handle.steer("Also the sea.")
    const removal = handle.removeSteer(id)
    await script.cancelAsked
    script.send(text.slice(2))
    // The input closes within the cancel wait, not after the remove wait.
    const closed = await Promise.race([
      script.promptEnded.then(() => true),
      new Promise<boolean>((resolve) =>
        setTimeout(() => resolve(false), 3_000),
      ),
    ])
    script.end()
    await draining
    expect(await removal).toBe("dropped")
    expect(closed).toBe(true)
  })
})

describe("SdkRunner model and effort", () => {
  // The bug: "a follow-up runs at medium after the owner picked high"
  // (interactive session spec 3.1, spike 3). `claude` keeps no effort in the
  // session, so each query of a run must send it: the start, a resume after
  // a wait or a recovery, and the fork of a follow-up or a retry.
  test("the start, a resume and a fork of a sandbox run send the model and the effort of the run", async () => {
    const seen: NonNullable<
      Parameters<NonNullable<SdkRunnerDeps["query"]>>[0]["options"]
    >[] = []
    const query: NonNullable<SdkRunnerDeps["query"]> = (args) => {
      seen.push(args.options ?? {})
      const script = scriptedQuery()
      script.end()
      return script.query(args)
    }
    const agent = defineAgent({
      ...base,
      tools: [],
      workspace: {
        repository: "example/repo",
        models: ["claude-sonnet-5-5"],
      },
    })
    const container: RunContainer = {
      attach: () => {
        throw new Error("The fake query starts no claude.")
      },
      proxyEnv: {},
      branch: "agents/run-0041",
      repository: "example/project",
      network: "limited",
      limits: { ...defaultLimits, commandSec: 90 },
    }
    const input = {
      agent,
      run: {
        id: "run-0041",
        model: "claude-sonnet-5-5",
        effort: "high" as const,
      },
      context,
      container,
    }
    const sdk = runner(fake([]), { query })
    const mapperState = createEventMapper({ now }).state()
    await drain(sdk.start(input))
    await drain(
      sdk.resume({ ...input, sessionId: fixtureSession, mapperState }),
    )
    await drain(
      sdk.resume({
        ...input,
        sessionId: fixtureSession,
        mapperState,
        forkSession: true,
        prompt: "Now add a test.",
      }),
    )
    expect(
      seen.map((options) => ({
        model: options.model,
        effort: options.effort,
        small: options.env?.ANTHROPIC_SMALL_FAST_MODEL,
        fork: options.forkSession === true,
      })),
    ).toEqual([
      {
        model: "claude-sonnet-5-5",
        effort: "high",
        small: "claude-sonnet-5-5",
        fork: false,
      },
      {
        model: "claude-sonnet-5-5",
        effort: "high",
        small: "claude-sonnet-5-5",
        fork: false,
      },
      {
        model: "claude-sonnet-5-5",
        effort: "high",
        small: "claude-sonnet-5-5",
        fork: true,
      },
    ])
  })
})
