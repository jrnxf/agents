// Send now in the SDK runner (interactive session spec 5.3), against a query
// that the test drives by hand. The test sends each frame of `claude`, so
// the order of the frames and the calls of the runner is fixed. The live
// test tests/live/send-now.live.ts holds the same flow in the real `claude`.

import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  createEventChannel,
  type RunOutcome,
  type SteerMessage,
} from "./runner"
import { createSdkRunner, type SdkRunnerDeps } from "./sdk-runner"
import { defineAgent, manual } from "@/platform/define"
import { until } from "@/tests/support/service-process"

import type {
  SDKMessage,
  SDKUserMessage,
  SessionStore,
} from "@anthropic-ai/claude-agent-sdk"
import type { PlatformEvent, StoredEvent } from "@jrnxf/agents/chat/protocol"

const fixtureDir = join(import.meta.dir, "..", "..", "tests", "fixtures", "sdk")
const root = realpathSync(mkdtempSync(join(tmpdir(), "send-now-test-")))

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

const text = readFileSync(join(fixtureDir, "text.jsonl"), "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line) as SDKMessage)
// system:init and a status line.
const init = text.slice(0, 2)
// One model call with text, up to its result.
const turn = text.slice(2, -1)
// The start of a model call: message_start, the text block and one delta.
const turnStart = turn.slice(0, 3)
const success = text.at(-1) as Extract<SDKMessage, { type: "result" }>

// The result of a turn that ended by itself while steers wait in the queue.
const resultWithQueue = (queued: number): SDKMessage => ({
  ...success,
  queued_turn_count: queued,
})

// The interrupt result of claude 2.1.332 (spike 1): an error with no queued
// turn, also when steers wait.
const aborted = (reason: "aborted_streaming" | "aborted_tools"): SDKMessage =>
  ({
    ...success,
    subtype: "error_during_execution",
    is_error: true,
    stop_reason: null,
    terminal_reason: reason,
    errors: [],
    queued_turn_count: 0,
  }) as SDKMessage

const frame = (uuid: string, state: string) =>
  ({
    type: "command_lifecycle",
    command_uuid: uuid,
    state,
  }) as unknown as SDKMessage

const agent = defineAgent({
  id: "demo-agent",
  description: "An agent for the tests",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  limits: { maxTurns: 6 },
  title: () => "Demo",
  prompt: () => "Read the note groceries.",
})

const store: SessionStore = { append: async () => {}, load: async () => null }
let runs = 0

type Options = {
  graceMs?: number
  /** False: the interrupt request never gets an answer. */
  answerInterrupt?: boolean
}

// A run on a query that the test drives. The query ends at an abort, as the
// SDK ends the stream of a killed child.
function sendNowRun(options: Options = {}) {
  const messages = createEventChannel<SDKMessage>()
  const pushed: SDKUserMessage[] = []
  const cancels: string[] = []
  let interrupts = 0
  let inputClosed = false
  const query: NonNullable<SdkRunnerDeps["query"]> = (args) => {
    args.options?.abortController?.signal.addEventListener("abort", () =>
      messages.close(),
    )
    void (async () => {
      for await (const message of args.prompt as AsyncIterable<SDKUserMessage>) {
        pushed.push(message)
      }
      // The CLI exits at the end of its input.
      inputClosed = true
      messages.close()
    })()
    return {
      [Symbol.asyncIterator]: () => messages.iterable[Symbol.asyncIterator](),
      interrupt: () => {
        interrupts++
        return options.answerInterrupt === false
          ? new Promise<void>(() => {})
          : Promise.resolve()
      },
      cancelAsyncMessage: async (id: string) => {
        cancels.push(id)
        return true
      },
    } as unknown as ReturnType<NonNullable<SdkRunnerDeps["query"]>>
  }
  const handle = createSdkRunner({
    sessionStore: store,
    dataDir: join(root, `run-${++runs}`),
    credentials: { planToken: "plan-token-for-tests" },
    sourceEnv: { PATH: process.env.PATH, HOME: root },
    now: () => 1_000,
    query,
    interruptGraceMs: options.graceMs ?? 60_000,
    steerWaits: { queuedMs: 1, cancelMs: 20, removeMs: 30 },
  }).start({ agent, run: { id: `run-${runs}` }, context: runContext })
  const events: PlatformEvent[] = []
  const outcome: Promise<RunOutcome> = (async () => {
    for await (const event of handle.events) events.push(event)
    return handle.outcome
  })()
  const stored = (type: string) =>
    events.filter(
      (event): event is StoredEvent => "seq" in event && event.type === type,
    )
  return {
    handle,
    send: (...list: SDKMessage[]) => {
      for (const message of list) messages.push(message)
    },
    end: () => messages.close(),
    events,
    outcome,
    stored,
    /** Resolves when the log holds `count` events of the type. */
    logged: (type: string, count = 1) =>
      until(
        `${count} ${type} events`,
        () => (stored(type).length >= count ? true : null),
        5_000,
      ),
    /** Resolves when the query got `count` user messages. */
    pushes: (count: number) =>
      until(
        `${count} user messages`,
        () => (pushed.length >= count ? pushed : null),
        5_000,
      ),
    pushed,
    cancels,
    interrupts: () => interrupts,
    inputClosed: () => inputClosed,
  }
}

const runContext = {
  now: new Date("2026-11-28T07:00:00Z"),
  input: null,
  runNumber: 1,
}

const textOf = (message: SDKUserMessage | undefined) => {
  const content = message?.message.content
  return Array.isArray(content)
    ? content.map((part) => ("text" in part ? part.text : "")).join("")
    : content
}

describe("Send now", () => {
  // Bug: Send now ends the run as failed, or takes the queued message back.
  test("ends the turn in flight, the queued steer runs next in the same stream, and the aborted result is not the outcome", async () => {
    const run = sendNowRun()
    run.send(...init, ...turnStart)
    const { id } = run.handle.steer("Use the map.")
    run.send(frame(id, "queued"))
    await run.pushes(2)
    expect(await run.handle.sendNow?.(id)).toBe("sending")
    expect(run.interrupts()).toBe(1)
    run.send(aborted("aborted_streaming"))
    await run.logged("steer.now")
    expect(run.inputClosed()).toBe(false)
    run.send(frame(id, "started"), ...turn, success)
    await run.logged("steer.read")
    run.end()
    const outcome = await run.outcome
    expect(outcome.status).toBe("finished")
    expect(outcome.result?.subtype).toBe("success")
    expect(outcome.undeliveredSteers).toEqual([])
    expect(run.cancels).toEqual([])
    expect(run.stored("steer.now")).toEqual([
      {
        type: "steer.now",
        id,
        cut: "text",
        resent: [],
        held: [],
        seq: expect.any(Number),
      },
    ])
    // The interrupt result is still in the log, for its cost.
    expect(run.stored("result")).toHaveLength(2)
  })

  // Bug: a stuck `claude` keeps a Send now pending for ever.
  test.each([
    ["does not answer the interrupt", false],
    ["answers the interrupt and writes no result for its turn", true],
  ] as const)(
    "a child that %s in the grace time takes the cancel path",
    async (_name, answerInterrupt) => {
      const run = sendNowRun({ graceMs: 50, answerInterrupt })
      run.send(...init, ...turnStart)
      const { id } = run.handle.steer("Use the map.")
      run.send(frame(id, "queued"))
      expect(await run.handle.sendNow?.(id)).toBe("sending")
      const outcome = await run.outcome
      expect(outcome.status).toBe("interrupted")
      expect(run.stored("steer.now")).toEqual([])
      expect(outcome.undeliveredSteers).toEqual([{ id, text: "Use the map." }])
    },
  )

  // Bug: a Send now at the end of a turn cancels a healthy run. `claude`
  // answers an interrupt with no turn in flight, and writes no result. The
  // queued turn then starts, and is still in flight at the end of the grace
  // time.
  test("an interrupt that finds no turn in flight cuts nothing, and the run goes on", async () => {
    const run = sendNowRun({ graceMs: 50 })
    run.send(...init, ...turn)
    const { id } = run.handle.steer("Use the map.")
    run.send(frame(id, "queued"), resultWithQueue(1))
    await run.logged("result")
    expect(await run.handle.sendNow?.(id)).toBe("sending")
    run.send(frame(id, "started"), ...turnStart)
    // The grace time passes with no result.
    await Bun.sleep(150)
    run.send(...turn.slice(3), success)
    await run.logged("result", 2)
    run.end()
    const outcome = await run.outcome
    expect(outcome.status).toBe("finished")
    expect(run.stored("steer.read")).toHaveLength(1)
  })

  // Bug: the run ends at the cut when a stamp of the next model call, not a
  // "started" frame, is the first sign that the CLI read the steer.
  test("a stamp that reads the steer after the cut starts the next turn", async () => {
    const run = sendNowRun()
    run.send(...init, ...turnStart)
    const { id } = run.handle.steer("Use the map.")
    run.send(frame(id, "queued"))
    expect(await run.handle.sendNow?.(id)).toBe("sending")
    run.send(aborted("aborted_streaming"))
    await run.logged("steer.now")
    const [start, ...rest] = turn
    run.send({ ...start, user_message_uuids: [id] } as SDKMessage)
    await run.logged("steer.read")
    await Bun.sleep(30)
    expect(run.inputClosed()).toBe(false)
    run.send(...rest, success)
    run.end()
    const outcome = await run.outcome
    expect(outcome.status).toBe("finished")
    expect(outcome.result?.subtype).toBe("success")
  })
})

// The cut table of spec 5.3. Bug: Send now at the end of a turn cuts a
// message of the owner, or runs a tool two times.
describe("Send now on a turn that started with steers", () => {
  // The first turn ends by itself with two steers in the queue, and they
  // start the next turn. The owner then sends a third one now.
  async function cutSteerTurn(
    reason: "aborted_streaming" | "aborted_tools",
    firstMessage?: SteerMessage,
    firstText = "Use the map.",
  ) {
    const run = sendNowRun()
    run.send(...init, ...turnStart)
    const first = run.handle.steer(firstText, firstMessage).id
    const second = run.handle.steer("And the key.").id
    run.send(frame(first, "queued"), frame(second, "queued"))
    run.send(...turn.slice(3), resultWithQueue(2))
    run.send(frame(first, "started"), frame(second, "started"), ...turnStart)
    await run.logged("steer.read", 2)
    const now = run.handle.steer("Stop that.").id
    run.send(frame(now, "queued"))
    await run.pushes(4)
    expect(await run.handle.sendNow?.(now)).toBe("sending")
    run.send(aborted(reason))
    await run.logged("steer.now")
    return { run, first, second, now }
  }

  test("after a cut of model text, the runner pushes those steers again once, in order, and a late frame of the cut turn does not drop them", async () => {
    const { run, first, second, now } = await cutSteerTurn("aborted_streaming")
    expect(run.stored("steer.now")[0]).toMatchObject({
      id: now,
      cut: "steer",
      resent: [first, second],
      held: [],
    })
    const pushed = await run.pushes(6)
    expect(pushed.slice(4).map(textOf)).toEqual([
      "Use the map.",
      "And the key.",
    ])
    const [again, againSecond] = pushed.slice(4).map((message) => message.uuid)
    expect(pushed[4]?.priority).toBe("next")
    expect(again).not.toBe(first)
    // The CLI cancels the user messages of the cut turn.
    run.send(frame(first, "cancelled"), frame(second, "cancelled"))
    run.send(
      frame(now, "started"),
      frame(again ?? "", "started"),
      frame(againSecond ?? "", "started"),
      ...turn,
      success,
    )
    await run.logged("steer.read", 5)
    run.end()
    const outcome = await run.outcome
    expect(outcome.status).toBe("finished")
    expect(outcome.undeliveredSteers).toEqual([])
    expect(run.stored("steer.drop")).toEqual([])
    // The prompt, three steers and the two again. No more.
    expect(run.pushed).toHaveLength(6)
  })

  // Bug: a steer that Send now pushes again loses the `Attached:` lines of
  // its files, so the model no longer knows where they are.
  test("a steer pushed again keeps the Attached: lines of its files and sends no image again", async () => {
    const lines = ["Attached: /work/attachments/notes.txt"]
    const { run } = await cutSteerTurn("aborted_streaming", {
      id: crypto.randomUUID(),
      refs: [],
      images: [
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", data: "aGk=" },
        },
      ],
      lines,
    })
    const pushed = await run.pushes(6)
    expect(pushed[1]?.message.content).toHaveLength(2)
    expect(pushed[4]?.message.content).toEqual([
      {
        type: "text",
        text: "Use the map.\n\nAttached: /work/attachments/notes.txt",
      },
    ])
    // A Send now after a restart reads the lines from the log.
    expect(run.stored("steer")[0]).toMatchObject({ lines })
  })

  // Bug: a steer with images only that Send now pushes again sends an empty
  // text block, and the model API refuses it.
  test("a steer with images only pushed again sends its image blocks", async () => {
    const image = {
      type: "image" as const,
      source: {
        type: "base64" as const,
        media_type: "image/png" as const,
        data: "aGk=",
      },
    }
    const { run } = await cutSteerTurn(
      "aborted_streaming",
      { id: crypto.randomUUID(), refs: [], images: [image], lines: [] },
      "",
    )
    const pushed = await run.pushes(6)
    expect(pushed[4]?.message.content).toEqual([image])
  })

  test("after a cut during a tool call, the runner holds those steers, and a Send now of a held steer pushes it again with no interrupt", async () => {
    const { run, first, second, now } = await cutSteerTurn("aborted_tools")
    expect(run.stored("steer.now")[0]).toMatchObject({
      id: now,
      cut: "steer",
      resent: [],
      held: [first, second],
    })
    // The cut turn holds them, so a remove is too late.
    expect(await run.handle.removeSteer(first)).toBe("read")
    // Send again: one push, no interrupt and no steer.now.
    expect(await run.handle.sendNow?.(first)).toBe("sending")
    const pushed = await run.pushes(5)
    expect(textOf(pushed[4])).toBe("Use the map.")
    expect(run.interrupts()).toBe(1)
    // Queued again, so a second Send now on it interrupts the turn in
    // flight, and one more while that waits is refused.
    run.send(frame(pushed[4]?.uuid ?? "", "queued"), ...turnStart)
    expect(await run.handle.sendNow?.(first)).toBe("sending")
    expect(run.interrupts()).toBe(2)
    expect(await run.handle.sendNow?.(now)).toBe("in_flight")
    run.send(aborted("aborted_streaming"))
    await run.logged("steer.now", 2)
    run.send(frame(now, "started"), frame(pushed[4]?.uuid ?? "", "started"))
    await run.logged("steer.read", 4)
    expect(await run.handle.sendNow?.(first)).toBe("read")
    run.send(...turn, success)
    run.end()
    const outcome = await run.outcome
    expect(outcome.status).toBe("finished")
    // The held steer that nobody sent again is in the session history.
    expect(outcome.undeliveredSteers).toEqual([])
    expect(run.pushed.map(textOf)).toEqual([
      "Read the note groceries.",
      "Use the map.",
      "And the key.",
      "Stop that.",
      "Use the map.",
    ])
  })

  test("a steer that the CLI took into a later call of the turn is not pushed again", async () => {
    const run = sendNowRun()
    // The model replied once in this turn before the steer came in.
    run.send(...init, ...turn.slice(0, -1))
    const read = run.handle.steer("Use the map.").id
    run.send(frame(read, "queued"), frame(read, "started"), ...turnStart)
    await run.logged("steer.read")
    const now = run.handle.steer("Stop that.").id
    run.send(frame(now, "queued"))
    expect(await run.handle.sendNow?.(now)).toBe("sending")
    run.send(aborted("aborted_streaming"))
    await run.logged("steer.now")
    expect(run.stored("steer.now")[0]).toMatchObject({
      cut: "text",
      resent: [],
    })
    run.send(frame(now, "started"), ...turn, success)
    run.end()
    expect((await run.outcome).status).toBe("finished")
    expect(run.pushed.map(textOf)).toEqual([
      "Read the note groceries.",
      "Use the map.",
      "Stop that.",
    ])
  })

  // Bug: the run ends with no answer to the Send now message, when the CLI
  // takes it into a call of the turn just before the interrupt lands.
  test("the steer of the Send now that the cut call read goes to the queue again", async () => {
    const run = sendNowRun()
    run.send(...init, ...turn.slice(0, -1))
    const now = run.handle.steer("Stop that.").id
    run.send(frame(now, "queued"))
    expect(await run.handle.sendNow?.(now)).toBe("sending")
    run.send(frame(now, "started"), ...turnStart, aborted("aborted_streaming"))
    await run.logged("steer.now")
    expect(run.stored("steer.now")[0]).toMatchObject({
      cut: "steer",
      resent: [now],
    })
    const pushed = await run.pushes(3)
    expect(textOf(pushed[2])).toBe("Stop that.")
    run.send(frame(pushed[2]?.uuid ?? "", "started"), ...turn, success)
    run.end()
    expect((await run.outcome).status).toBe("finished")
  })

  test("a steer that the owner removes while a Send now waits is never pushed again", async () => {
    const run = sendNowRun()
    run.send(...init, ...turnStart)
    const removed = run.handle.steer("Use the map.").id
    const now = run.handle.steer("Stop that.").id
    run.send(frame(removed, "queued"), frame(now, "queued"))
    expect(await run.handle.sendNow?.(now)).toBe("sending")
    expect(await run.handle.removeSteer(removed)).toBe("removed")
    run.send(aborted("aborted_streaming"))
    await run.logged("steer.now")
    expect(await run.handle.sendNow?.(removed)).toBe("removed")
    run.send(frame(now, "started"), ...turn, success)
    run.end()
    const outcome = await run.outcome
    expect(outcome.status).toBe("finished")
    expect(run.pushed.map(textOf)).toEqual([
      "Read the note groceries.",
      "Use the map.",
      "Stop that.",
    ])
  })

  test("a turn that ends by itself with nothing queued ends the run and the Send now", async () => {
    const run = sendNowRun({ graceMs: 50 })
    run.send(...init, ...turnStart)
    const { id } = run.handle.steer("Use the map.")
    run.send(frame(id, "queued"))
    expect(await run.handle.sendNow?.(id)).toBe("sending")
    // The CLI wrote its last result before the steer reached its queue.
    run.send(...turn.slice(3), success)
    const outcome = await run.outcome
    expect(outcome.status).toBe("finished")
    expect(outcome.result?.subtype).toBe("success")
    expect(run.stored("steer.now")).toEqual([])
  })

  // The owner's pick of 2026-12-05: a Send now that leaves nothing to run
  // ends the run with the result of the turn before the cut.
  test("a cut that leaves nothing to run ends the run with the result before the cut", async () => {
    const { run, now } = await cutSteerTurnWithRemove()
    expect(run.stored("steer.now")[0]).toMatchObject({ id: now, cut: "steer" })
    await until("the input to close", () => (run.inputClosed() ? true : null))
    run.end()
    const outcome = await run.outcome
    expect(outcome.status).toBe("finished")
    expect(outcome.result?.subtype).toBe("success")
    expect(outcome.undeliveredSteers).toEqual([])
  })

  async function cutSteerTurnWithRemove() {
    const run = sendNowRun()
    run.send(...init, ...turnStart)
    const first = run.handle.steer("Use the map.").id
    run.send(frame(first, "queued"), ...turn.slice(3), resultWithQueue(1))
    run.send(frame(first, "started"), ...turnStart)
    await run.logged("steer.read")
    const now = run.handle.steer("Stop that.").id
    run.send(frame(now, "queued"))
    expect(await run.handle.sendNow?.(now)).toBe("sending")
    expect(await run.handle.removeSteer(now)).toBe("removed")
    run.send(aborted("aborted_tools"))
    await run.logged("steer.now")
    return { run, first, now }
  }

  // Bug: Send again on a held steer answers 404 after a defer or a restart
  // started the stream again, or sends it again with no file paths.
  test("a held steer of an earlier stream goes to the queue again", async () => {
    const run = sendNowRun()
    run.send(...init, ...turnStart)
    const id = "00000000-0000-4000-8000-0000000000aa"
    expect(await run.handle.sendNow?.(id)).toBe("not_found")
    const held = {
      text: "Use the map.",
      lines: ["Attached: /work/attachments/notes.txt"],
      images: [],
    }
    expect(await run.handle.sendNow?.(id, held)).toBe("sending")
    const pushed = await run.pushes(2)
    expect(textOf(pushed[1])).toBe(
      "Use the map.\n\nAttached: /work/attachments/notes.txt",
    )
    expect(pushed[1]?.priority).toBe("next")
    expect(run.interrupts()).toBe(0)
    run.send(frame(pushed[1]?.uuid ?? "", "started"), ...turn.slice(3), success)
    await run.logged("steer.read")
    run.end()
    expect((await run.outcome).status).toBe("finished")
  })
})
