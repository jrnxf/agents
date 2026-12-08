// Steer on the real SDK (spec 5.8, risk U3). It runs a real Haiku query.
// The agent calls a tool that waits 5 s, and the steer comes during that
// call. The two tests cost about 0.0005 USD together.
//
// What the live runs showed (Agent SDK 0.3.332, CLI 2.1.332, 2026-11-28):
// - Hand-over. The CLI queues a message with priority "next" at once: a
//   raw `command_lifecycle` frame with state "queued" and the uuid of the
//   message comes about 2 ms after the push. The tool call goes on. About
//   10 ms after the tool result, a frame with state "started" comes, and
//   the next model call carries the uuid in `user_message_uuid(s)`. The
//   reply then has the word of the steer. "completed" comes at the end of
//   that turn. The runner marks the steer read at "started" or at a stamp.
// - Signals. `command_lifecycle` is not in the SDKMessage union of the TS
//   types. The stream has no echo of the user message.
// - Take-back. `Query.cancelAsyncMessage(uuid)` is in sdk.mjs but not in
//   the d.ts, while its control request (SDKControlCancelAsyncMessageRequest)
//   is typed. It gives true while the message is queued, and a "cancelled"
//   frame follows. The model never sees the message. After "started" it
//   gives false.
// - The SDK source shows that interrupt() keeps the queued messages (its
//   answer lists them as still_queued), and the CLI then runs them. The
//   runner takes them back first. tests/support/fake-claude.ts plays this.

import {
  query,
  type Options,
  type SessionStore,
  type SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk"
import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { removeClaudeProject } from "./support"
import {
  defineAgent,
  defineTool,
  manual,
  type AgentDefinition,
} from "@/platform/define"
import { configDirVariable, type Credentials } from "@/platform/runtime/env"
import { createSdkRunner } from "@/platform/runtime/sdk-runner"

import type { PlatformEvent } from "@jrnxf/agents/chat/protocol"

import type { RunOutcome } from "@/platform/runtime/runner"

const planVariable = "CLAUDE_CODE_OAUTH_TOKEN"
const apiVariable = "ANTHROPIC_API_KEY"

const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-steer-")))
afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true })
  removeClaudeProject(dataDir, "live-steer")
})

let onWaitStart: () => void = () => {}

const wait = defineTool({
  name: "clock.wait",
  description: "Waits the given number of seconds, then returns.",
  effect: "read",
  input: z.object({ seconds: z.number() }),
  handler: async (input) => {
    onWaitStart()
    const seconds = Math.min(Math.max(input.seconds, 1), 8)
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
    return `Waited ${seconds} seconds.`
  },
})

const shared = {
  id: "live-steer",
  description: "The live steer test",
  model: "claude-haiku-5-5",
  triggers: [manual()],
  tools: [wait],
  limits: { maxTurns: 4 },
  title: () => "Live steer",
  prompt: () =>
    "Call the clock wait tool one time with seconds set to 5. When it returns, reply with one short sentence.",
}

type Setup = {
  definition: AgentDefinition
  credentials: Credentials
  storedLogin: boolean
}

function setup(): Setup {
  const planToken = process.env[planVariable]
  if (planToken !== undefined && planToken !== "") {
    return {
      definition: {
        ...shared,
        pool: "plan",
        budget: { usdPerWeek: 5, atBudget: "ask" },
      },
      credentials: { planToken },
      storedLogin: false,
    }
  }
  const apiKey = process.env[apiVariable]
  if (apiKey !== undefined && apiKey !== "") {
    return {
      definition: {
        ...shared,
        pool: "api",
        budget: { usdPerMonth: 5, atBudget: "ask" },
      },
      credentials: { apiKey },
      storedLogin: false,
    }
  }
  return {
    definition: {
      ...shared,
      pool: "plan",
      budget: { usdPerWeek: 5, atBudget: "ask" },
    },
    credentials: { planToken: "placeholder-for-the-stored-login" },
    storedLogin: true,
  }
}

function keyOf(key: { projectKey: string; sessionId: string }): string {
  return `${key.projectKey}/${key.sessionId}`
}

function memoryStore(): SessionStore {
  const entries = new Map<string, SessionStoreEntry[]>()
  return {
    append: async (key, added) => {
      entries.set(keyOf(key), [...(entries.get(keyOf(key)) ?? []), ...added])
    },
    load: async (key) => entries.get(keyOf(key)) ?? null,
  }
}

function withoutCredential(options: Options | undefined): Options | undefined {
  if (options?.env === undefined) return options
  const env = { ...options.env }
  delete env[planVariable]
  delete env[apiVariable]
  delete env[configDirVariable]
  return { ...options, env }
}

type Frame = Record<string, unknown>

function stampsOf(frame: Frame): unknown[] {
  const one = frame.user_message_uuid
  const many = frame.user_message_uuids
  return [
    ...(one === undefined ? [] : [one]),
    ...(Array.isArray(many) ? many : []),
  ]
}

// Plays the run through the SDK runner, with a tap on the raw SDK frames.
function startRun(storedLogin: boolean, credentials: Credentials) {
  const frames: Frame[] = []
  const tapped: typeof query = (params) => {
    const run = query({
      ...params,
      options: storedLogin ? withoutCredential(params.options) : params.options,
    })
    const iterate = run[Symbol.asyncIterator].bind(run)
    run[Symbol.asyncIterator] = async function* () {
      for await (const message of { [Symbol.asyncIterator]: iterate }) {
        frames.push({ ...message })
        yield message
      }
    }
    return run
  }
  const runner = createSdkRunner({
    sessionStore: memoryStore(),
    dataDir,
    credentials,
    sourceEnv: process.env,
    query: tapped,
  })
  return { frames, runner }
}

function lifecycle(frames: Frame[], id: string): unknown[] {
  return frames
    .filter((f) => f.type === "command_lifecycle" && f.command_uuid === id)
    .map((f) => f.state)
}

function report(name: string, outcome: RunOutcome) {
  // The session id names the session file that the CLI writes under the
  // config dir, for the cleanup after a live run.
  console.log(
    `${name}: session ${outcome.sessionId}, cost ${outcome.result?.totalCostUsd} USD`,
  )
}

const word = () => `WORD${Math.floor(Math.random() * 9000 + 1000)}`

test("a steer during a tool call reaches the next model turn", async () => {
  const { definition, credentials, storedLogin } = setup()
  const { frames, runner } = startRun(storedLogin, credentials)
  const code = word()
  const handle = runner.start({
    agent: defineAgent(definition),
    run: { id: "live-steer-read" },
    context: { now: new Date(), input: null, runNumber: 1 },
  })
  const steer: { id: string | null } = { id: null }
  onWaitStart = () => {
    steer.id = handle.steer(
      `Owner note: end your reply with the code word ${code}.`,
    ).id
  }
  const events: PlatformEvent[] = []
  let lateRemoval: string | null = null
  for await (const event of handle.events) {
    events.push(event)
    if (event.type === "steer.read") {
      lateRemoval = await handle.removeSteer(event.id)
    }
  }
  const outcome = await handle.outcome
  report("read", outcome)
  const id = steer.id ?? ""

  expect(outcome.status).toBe("finished")
  expect(outcome.undeliveredSteers).toEqual([])
  expect(lateRemoval).toBe("read")
  // The runner events: steer at once, read before the next model call.
  const types = events.map((e) => e.type)
  const read = types.indexOf("steer.read")
  expect(types.indexOf("steer")).toBeLessThan(read)
  expect(types.lastIndexOf("tool.result")).toBeLessThan(read)
  expect(types.lastIndexOf("step.start")).toBeGreaterThan(read)
  expect(outcome.result?.text ?? "").toContain(code)
  // The raw frames: queued, started, and a model call stamped with the id.
  expect(lifecycle(frames, id).slice(0, 2)).toEqual(["queued", "started"])
  expect(frames.some((f) => stampsOf(f).includes(id))).toBe(true)
}, 120_000)

test("a queued steer is taken back before the model reads it", async () => {
  const { definition, credentials, storedLogin } = setup()
  const { frames, runner } = startRun(storedLogin, credentials)
  const code = word()
  const handle = runner.start({
    agent: defineAgent(definition),
    run: { id: "live-steer-remove" },
    context: { now: new Date(), input: null, runNumber: 1 },
  })
  const steer: { id: string | null; removal: Promise<string> | null } = {
    id: null,
    removal: null,
  }
  onWaitStart = () => {
    const { id } = handle.steer(
      `Owner note: end your reply with the code word ${code}.`,
    )
    steer.id = id
    steer.removal = handle.removeSteer(id)
  }
  const events: PlatformEvent[] = []
  for await (const event of handle.events) events.push(event)
  const outcome = await handle.outcome
  report("remove", outcome)
  const id = steer.id ?? ""

  expect(outcome.status).toBe("finished")
  expect(await steer.removal).toBe("removed")
  expect(
    events.filter((e) => e.type.startsWith("steer")).map((e) => e.type),
  ).toEqual(["steer", "steer.remove"])
  expect(outcome.undeliveredSteers).toEqual([])
  expect(outcome.result?.text ?? "").not.toContain(code)
  expect(lifecycle(frames, id)).toEqual(["queued", "cancelled"])
  expect(frames.some((f) => stampsOf(f).includes(id))).toBe(false)
}, 120_000)
