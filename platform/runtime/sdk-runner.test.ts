// The SDK runner against a fake claude binary (tests/support/fake-claude.ts)
// that plays the recordings over the stream-json protocol. The SDK, the
// hooks and the in-process tools are the real ones. Only the model is not.

import { afterAll, describe, expect, test } from "bun:test"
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
import type { SDKMessage, SessionStore } from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"

import {
  defineAgent,
  defineTool,
  manual,
  type AgentDefinition,
  type ToolContext,
} from "@/platform/define"
import type { FakeScript, FakeStep } from "@/tests/support/fake-claude"
import { until } from "@/tests/support/service-process"

import { bundledCliVersion } from "./child-detail"
import { isStored, type PlatformEvent, type ResultEvent } from "./events"
import { createEventMapper, type MapperState } from "./map-events"
import {
  createEventChannel,
  RunNotLiveError,
  type RunHandle,
  type RunOutcome,
  type ToolDecider,
} from "./runner"
import { createSdkRunner, type SdkRunnerDeps } from "./sdk-runner"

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
const context = { now: new Date("2026-11-28T07:00:00Z"), input: null }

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
    `#!/bin/sh\nexec "${process.execPath}" "${join(fakePath, "fake-claude.ts")}" "${scriptPath}" "$@"\n`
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
        5_000
      )
    },
  }
}

function runner(
  fakeClaude: ReturnType<typeof fake>,
  deps: Partial<SdkRunnerDeps> = {}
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
  onEvent: (event: PlatformEvent) => void = () => {}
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
      isStored(event) && event.type === "result"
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

describe("SdkRunner", () => {
  test("a run passes on the mapped events, finishes at its result and closes the input", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl" },
    ])
    const handle = runner(claude).start({
      agent: plainAgent,
      run: { id: "run-0001" },
      context,
    })
    const { events, outcome } = await drain(handle)
    const expected = mapped("text")
    expect(events).toEqual(expected)
    expect(outcome.status).toBe("finished")
    expect(outcome.sessionId).toBe(fixtureSession)
    if (outcome.status === "finished") {
      expect(outcome.result).toEqual(lastResult(expected))
    }
    expect(outcome.mapperState.nextSeq).toBe(lastResult(expected).seq + 1)
    const log = claude.log()
    expect(userTexts(log)).toEqual(["Read the note groceries."])
    expect(log.at(-2)).toEqual({ kind: "eof" })
    expect(log.at(-1)).toEqual({ kind: "exit", code: 0 })
    const argv = log[0]?.argv as string[]
    expect(argv).toContain("--input-format")
    expect(argv.some((arg) => arg.startsWith("--resume"))).toBe(false)
  })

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
      })
    )
    expect(outcome.status).toBe("finished")
    expect(calls).toEqual([
      {
        input: { name: "groceries" },
        context: {
          run: { id: "run-0002" },
          agent: { id: "demo-agent" },
          toolCall: { id: "toolu_fixture_01" },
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
      runner(claude).start({ agent, run: { id: "run-0003" }, context })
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

  test("a defer ends the stream, and the resume runs the call and goes on with the numbers", async () => {
    calls.length = 0
    const tripInput = {
      title: "trip",
      body: "pack the tent",
      reason: "The user asked for the note.",
    }
    const saveTrip: FakeStep = {
      type: "tool",
      server: "demo",
      tool: "save_note",
      toolUseId: "toolu_fixture_01",
      input: tripInput,
    }
    const start = fake([
      { type: "wait_user" },
      { type: "fixture", file: "defer-allow.start.jsonl", to: 14 },
      saveTrip,
      { type: "fixture", file: "defer-allow.start.jsonl", from: 14 },
    ])
    const first = await drain(
      runner(start).start({
        agent: demoAgent,
        run: { id: "run-0004" },
        context,
      })
    )
    expect(calls).toEqual([])
    expect(first.outcome.status).toBe("deferred")
    if (first.outcome.status !== "deferred") return
    expect(first.outcome.sessionId).toBe(fixtureSession)
    expect(first.outcome.deferred).toEqual([
      {
        toolName: "demo.save_note",
        toolUseId: "toolu_fixture_01",
        input: tripInput,
      },
    ])
    expect(start.log().at(-2)).toEqual({ kind: "eof" })

    // On resume, the CLI runs the deferred call before system:init.
    const resume = fake([
      { type: "wait_user" },
      { type: "fixture", file: "defer-allow.resume.jsonl", to: 3 },
      saveTrip,
      { type: "fixture", file: "defer-allow.resume.jsonl", from: 3 },
    ])
    const decide: ToolDecider = () => ({ decision: "allow" })
    const second = await drain(
      runner(resume).resume({
        agent: demoAgent,
        run: { id: "run-0004" },
        context,
        decide,
        sessionId: first.outcome.sessionId ?? "",
        mapperState: first.outcome.mapperState,
      })
    )
    expect(second.outcome.status).toBe("finished")
    expect(calls.map((call) => call.input)).toEqual([
      { title: "trip", body: "pack the tent" },
    ])
    expect(second.events).toEqual(
      mapped("defer-allow.resume", first.outcome.mapperState)
    )
    const log = resume.log()
    const argv = log[0]?.argv as string[]
    expect(argv).toContain(`--resume=${fixtureSession}`)
    expect(userTexts(log)).toEqual([""])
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
      })
    )
    expect(
      events.filter((event) => event.type === "mirror_error")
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
      })
    )
    expect(outcome.status).toBe("finished")
    const kinds = claude.log().map((entry) => entry.kind)
    expect(kinds.indexOf("mark")).toBeGreaterThan(-1)
    expect(kinds.indexOf("eof")).toBeGreaterThan(kinds.indexOf("mark"))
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
      })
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
      })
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
      })
    )
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed" || outcome.failure.kind !== "process") {
      throw new Error(`expected a process failure, got ${outcome.status}`)
    }
    expect(outcome.failure.message).not.toContain("see line 2")
    expect(outcome.failure.detail).toContain("see line 2")
    expect(outcome.failure.detail).toContain(`Model: ${plainAgent.model}`)
    // A startup exit sends no system:init, so the version comes from the SDK.
    expect(bundledCliVersion()).toMatch(/^\d+\.\d+\.\d+$/)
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
      })
    )
    // The failure stays the reason, and the run is not marked interrupted.
    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") return
    expect(outcome.failure).toEqual({
      kind: "tool",
      toolName: "demo.read_note",
      toolUseId: "toolu_fixture_01",
      message: "the note store is down",
    })
    const steps = events.flatMap((event) =>
      "step" in event && typeof event.step === "number" ? [event.step] : []
    )
    expect(Math.max(...steps)).toBe(1)
    expect(events.filter((event) => event.type === "step.start")).toHaveLength(
      1
    )
    expect(
      events.find((event) => event.type === "step.end" && event.step === 1)
    ).toMatchObject({ status: "error" })
    expect(events.find((event) => event.type === "tool.result")).toMatchObject({
      step: 1,
      isError: true,
    })
    expect(outcome.mapperState.nextStep).toBe(2)
    expect(
      claude.log().filter((entry) => entry.kind === "control")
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

  test("a steer is queued at once and read when the CLI starts it, with the same seq rules as the fake runner", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 2 },
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", from: 2 },
    ])
    const handle = runner(claude).start({
      agent: plainAgent,
      run: { id: "run-0014" },
      context,
    })
    let id = ""
    const { events, outcome } = await drain(handle, (event) => {
      if (event.type === "run.start") id = handle.steer("Also the sea.").id
    })
    expect(events.filter((event) => steerTypes.has(event.type))).toEqual([
      { type: "steer", id, text: "Also the sea.", seq: expect.any(Number) },
      { type: "steer.read", id, seq: expect.any(Number) },
    ])
    const types = events.map((event) => event.type)
    expect(types.indexOf("steer")).toBeGreaterThan(types.indexOf("run.start"))
    expect(types.indexOf("steer.read")).toBeLessThan(
      types.indexOf("step.start")
    )
    const seqs = events.filter(isStored).map((event) => event.seq)
    expect(seqs).toEqual(seqs.map((_, i) => i + 1))
    expect(outcome.mapperState.nextSeq).toBe(seqs.length + 1)
    expect(outcome.undeliveredSteers).toEqual([])
    // The CLI got the text as a user message, and the live run reads it next.
    const users = claude.log().filter((entry) => entry.kind === "user")
    expect(users).toHaveLength(2)
    expect(users[1]?.message).toMatchObject({
      priority: "next",
      message: { content: [{ type: "text", text: "Also the sea." }] },
    })
    expect(() => handle.steer("too late")).toThrow(RunNotLiveError)
  })

  test("with no lifecycle frame, the stamp of the model call marks the steer read", async () => {
    const claude = fake(
      [
        { type: "wait_user" },
        { type: "fixture", file: "text.jsonl", to: 2 },
        { type: "wait_user" },
        { type: "fixture", file: "text.jsonl", from: 2 },
      ],
      { lifecycle: false }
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
      types.indexOf("step.start")
    )
  })

  test("a queued steer is taken back from the CLI, and the run goes on without it", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 2 },
      { type: "sleep", ms: 300 },
      { type: "fixture", file: "text.jsonl", from: 2 },
    ])
    const handle = runner(claude).start({
      agent: plainAgent,
      run: { id: "run-0020" },
      context,
    })
    let id = ""
    const removal: { current: Promise<unknown> | null } = { current: null }
    const { events, outcome } = await drain(handle, (event) => {
      if (event.type === "run.start") {
        id = handle.steer("Never mind.").id
        removal.current = handle.removeSteer(id)
      }
    })
    expect(await removal.current).toBe("removed")
    expect(outcome.status).toBe("finished")
    expect(events.filter((event) => steerTypes.has(event.type))).toEqual([
      { type: "steer", id, text: "Never mind.", seq: expect.any(Number) },
      { type: "steer.remove", id, seq: expect.any(Number) },
    ])
    expect(outcome.undeliveredSteers).toEqual([])
    expect(
      claude
        .log()
        .filter((entry) => entry.kind === "control")
        .map((entry) => entry.subtype)
    ).toContain("cancel_async_message")
    expect(await handle.removeSteer(id)).toBe("removed")
    expect(await handle.removeSteer("no-such-steer")).toBe("not_found")
  })

  test("a steer that the CLI started cannot be removed", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 2 },
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", from: 2 },
    ])
    const handle = runner(claude).start({
      agent: plainAgent,
      run: { id: "run-0021" },
      context,
    })
    let id = ""
    const removal: { current: Promise<unknown> | null } = { current: null }
    const { events } = await drain(handle, (event) => {
      if (event.type === "run.start") id = handle.steer("Also the sea.").id
      if (event.type === "steer.read") removal.current = handle.removeSteer(id)
    })
    expect(await removal.current).toBe("read")
    expect(events.some((event) => event.type === "steer.remove")).toBe(false)
  })

  test("a steer that no model call follows is taken back at the last result and reported as not delivered", async () => {
    // The CLI wrote its last result after the steer was accepted and before
    // the pump read it. The runner takes the message back, so the CLI starts
    // no extra turn, and the outcome names it.
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 5 },
      { type: "sleep", ms: 300 },
      { type: "fixture", file: "text.jsonl", from: 5 },
    ])
    const handle = runner(claude).start({
      agent: plainAgent,
      run: { id: "run-0015" },
      context,
    })
    let id = ""
    const { events, outcome } = await drain(handle, (event) => {
      if (event.type === "text.delta" && id === "") {
        id = handle.steer("Make it short.").id
      }
    })
    expect(outcome.status).toBe("finished")
    expect(events.filter((event) => steerTypes.has(event.type))).toEqual([
      { type: "steer", id, text: "Make it short.", seq: expect.any(Number) },
    ])
    expect(outcome.undeliveredSteers).toEqual([{ id, text: "Make it short." }])
    const log = claude.log()
    expect(
      log.filter((entry) => entry.kind === "control").map((e) => e.subtype)
    ).toContain("cancel_async_message")
    expect(log.at(-1)).toEqual({ kind: "exit", code: 0 })
    expect(() => handle.steer("too late")).toThrow(RunNotLiveError)
    expect(await handle.removeSteer(id)).toBe("dropped")
  })

  test("an interrupt stops the live run through the SDK, with no abort", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 2 },
      { type: "wait_interrupt", result: interruptResult() },
    ])
    // A grace time far above the timeout of the test (10 s) proves that the
    // child stopped on the interrupt, and not on the abort.
    const handle = runner(claude, { interruptGraceMs: 60_000 }).start({
      agent: plainAgent,
      run: { id: "run-0012" },
      context,
    })
    const { outcome } = await drain(handle, (event) => {
      if (event.type === "run.start") void handle.interrupt()
    })
    expect(outcome.status).toBe("interrupted")
    expect(outcome.sessionId).toBe(fixtureSession)
    expect(outcome.result?.terminalReason).toBe("aborted_streaming")
    const log = claude.log()
    expect(log.some((entry) => entry.subtype === "interrupt")).toBe(true)
    expect(log.at(-2)).toEqual({ kind: "eof" })
    expect(log.at(-1)).toEqual({ kind: "exit", code: 0 })
    expect(() => handle.steer("too late")).toThrow(RunNotLiveError)
  }, 10_000)

  test("an interrupt takes a queued steer back, so the CLI starts no turn for it", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 2 },
      { type: "wait_interrupt", result: interruptResult() },
    ])
    const handle = runner(claude, { interruptGraceMs: 60_000 }).start({
      agent: plainAgent,
      run: { id: "run-0022" },
      context,
    })
    let id = ""
    let interrupting: Promise<void> | null = null
    const { outcome } = await drain(handle, (event) => {
      if (event.type === "run.start") {
        id = handle.steer("Stop and say hi.").id
        interrupting = handle.interrupt()
      }
    })
    await interrupting
    expect(outcome.status).toBe("interrupted")
    expect(outcome.undeliveredSteers).toEqual([
      { id, text: "Stop and say hi." },
    ])
    const log = claude.log()
    expect(
      log.filter((entry) => entry.kind === "control").map((e) => e.subtype)
    ).toContain("cancel_async_message")
    expect(log.at(-1)).toEqual({ kind: "exit", code: 0 })
    expect(await handle.removeSteer(id)).toBe("dropped")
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
        claude.log().filter((entry) => entry.subtype === "interrupt")
      ).toHaveLength(1)
      // The run ends when the output of the child ends. Its parent takes
      // the dead child out of the process table a moment later.
      await claude.gone()
    },
    10_000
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
      claude.log().filter((entry) => entry.subtype === "interrupt")
    ).toHaveLength(0)
    expect(() => handle.steer("too late")).toThrow(RunNotLiveError)
  }, 10_000)

  test("two interrupts at once share one call and one grace timer", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl", to: 2 },
      { type: "wait_interrupt", result: interruptResult() },
    ])
    const graceMs = 54_321
    const timers: unknown[] = []
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: []) => {
      if (ms === graceMs) timers.push(ms)
      return realSetTimeout(fn, ms, ...rest)
    }) as typeof setTimeout
    try {
      const handle = runner(claude, { interruptGraceMs: graceMs }).start({
        agent: plainAgent,
        run: { id: "run-0017" },
        context,
      })
      let first: Promise<void> | null = null
      let second: Promise<void> | null = null
      const { outcome } = await drain(handle, (event) => {
        if (event.type === "run.start") {
          first = handle.interrupt()
          second = handle.interrupt()
        }
      })
      expect(first).not.toBeNull()
      expect(second).toBe(first)
      await first
      expect(outcome.status).toBe("interrupted")
      expect(timers).toHaveLength(1)
      expect(
        claude.log().filter((entry) => entry.subtype === "interrupt")
      ).toHaveLength(1)
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
  })

  test("an interrupt after the run ended sends nothing to the child and hangs on nothing", async () => {
    const claude = fake([
      { type: "wait_user" },
      { type: "fixture", file: "text.jsonl" },
    ])
    const handle = runner(claude, { interruptGraceMs: 60_000 }).start({
      agent: plainAgent,
      run: { id: "run-0018" },
      context,
    })
    const { outcome } = await drain(handle)
    await handle.interrupt()
    expect(outcome.status).toBe("finished")
    expect(
      claude.log().filter((entry) => entry.subtype === "interrupt")
    ).toEqual([])
  })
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
        setTimeout(() => resolve(false), 3_000)
      ),
    ])
    script.end()
    await draining
    expect(await removal).toBe("dropped")
    expect(closed).toBe(true)
  })
})
