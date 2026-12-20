import { REFUSAL } from "@jrnxf/agents/chat/protocol"
// One test file for both versions of the queue (runner issue 01). No test
// waits on real time: each one waits on a state, and the one test that reads
// the clock sets a test clock.
import { afterEach, describe, expect, test } from "bun:test"
import { ManagedRuntime } from "effect"
import { TestClock } from "effect/testing"

import { makeQueue as makeEffectQueue } from "./effect/queue"
import { makeQueue as makePlainQueue } from "./plain/queue"
import { QUEUE_REFUSAL } from "./types"

import type { Draft, SendHow } from "@jrnxf/agents/chat/protocol"

import type { Driver, QueueCommand, ThreadQueue } from "./types"

type Opened = {
  queue: ThreadQueue
  /** Set the clock of the runner. */
  setTime(ms: number): Promise<void>
  close(): Promise<void>
}

const versions: [string, (driver: Driver) => Promise<Opened>][] = [
  [
    "plain",
    async (driver) => {
      let time = 0
      return {
        queue: makePlainQueue({ driver, now: () => time }),
        setTime: async (ms) => {
          time = ms
        },
        close: async () => {},
      }
    },
  ],
  [
    "effect",
    async (driver) => {
      const runtime = ManagedRuntime.make(TestClock.layer())
      const queue = await runtime.runPromise(makeEffectQueue(driver))
      return {
        queue: {
          take: (command) => runtime.runPromise(queue.take(command)),
          ended: (turn) => runtime.runPromise(queue.ended(turn)),
        },
        setTime: (ms) => runtime.runPromise(TestClock.setTime(ms)),
        close: () => runtime.dispose(),
      }
    },
  ],
]

type Call = { kind: "start" | "steer" | "stop"; turn: string; text?: string }

// A driver that records each request. `hold` keeps the next start open until
// the test lets it go. `fail` makes the next start reject.
function fakeDriver() {
  const calls: Call[] = []
  let held: Promise<void> | null = null
  let failNext = false
  const driver: Driver = {
    start: async (turn, message) => {
      if (failNext) {
        failNext = false
        throw new Error("the agent did not start")
      }
      const wait = held
      held = null
      if (wait) await wait
      calls.push({ kind: "start", turn, text: message.text })
    },
    steer: async (turn, message) => {
      calls.push({ kind: "steer", turn, text: message.text })
    },
    stop: async (turn) => {
      calls.push({ kind: "stop", turn })
    },
  }
  return {
    driver,
    calls,
    started: () => calls.filter((c) => c.kind === "start").map((c) => c.text),
    hold() {
      let release = () => {}
      held = new Promise<void>((resolve) => {
        release = resolve
      })
      return release
    },
    failNextStart() {
      failNext = true
    },
  }
}

const thread = crypto.randomUUID()

function send(text: string, how: SendHow = "auto"): QueueCommand {
  const draft: Draft = { id: crypto.randomUUID(), text }
  return { id: crypto.randomUUID(), thread, type: "message.send", draft, how }
}

function cancel(turn: string): QueueCommand {
  return { id: crypto.randomUUID(), thread, type: "turn.cancel", turn }
}

function remove(queued: string): QueueCommand {
  return { id: crypto.randomUUID(), thread, type: "queue.remove", queued }
}

describe.each(versions)("the %s queue", (_name, open) => {
  const opened: Opened[] = []
  afterEach(async () => {
    await Promise.all(opened.splice(0).map((o) => o.close()))
  })

  async function setup() {
    const fake = fakeDriver()
    const o = await open(fake.driver)
    opened.push(o)
    return { ...fake, ...o }
  }

  test("a message sent while a turn runs is lost when the turn ends", async () => {
    const { queue, started } = await setup()
    const first = await queue.take(send("fix the test"))
    const turn = first.state.turn ?? ""
    const later = send("then run lint")
    const queued = await queue.take(later)
    expect(queued.state.queued.map((q) => q.id)).toEqual([later.id])

    const end = await queue.ended(turn)

    expect(started()).toEqual(["fix the test", "then run lint"])
    expect(end.state).toEqual({ turn: expect.any(String), queued: [] })
    expect(end.state.turn).not.toBe(turn)
    // The page ends the wait of the queued draft by this id.
    expect(end.entries.map((e) => e.event)).toMatchObject([
      { type: "user.message", queuedId: later.id, command: later.id },
    ])
  })

  test("two messages queued during a turn start in the wrong order", async () => {
    const { queue, started, hold } = await setup()
    // The first turn is slow to start, and two more messages come meanwhile.
    const release = hold()
    const first = queue.take(send("one"))
    const second = queue.take(send("two"))
    const third = queue.take(send("three"))
    release()
    const [a, , c] = await Promise.all([first, second, third])
    expect(started()).toEqual(["one"])
    expect(c.state.queued.map((q) => q.text)).toEqual(["two", "three"])

    const b = await queue.ended(a.state.turn ?? "")
    await queue.ended(b.state.turn ?? "")

    expect(started()).toEqual(["one", "two", "three"])
  })

  test("a cancel of a turn that ended cancels the next one", async () => {
    const { queue, calls } = await setup()
    const first = await queue.take(send("one"))
    const old = first.state.turn ?? ""
    await queue.take(send("two"))
    const next = await queue.ended(old)

    const late = await queue.take(cancel(old))

    expect(late.receipt).toMatchObject({
      state: "refused",
      reason: { code: REFUSAL.turnEnded },
    })
    expect(calls.filter((c) => c.kind === "stop")).toEqual([])
    expect(late.state.turn).toBe(next.state.turn)
  })

  test("a retried send starts a second turn", async () => {
    const { queue, started } = await setup()
    const command = send("fix the test")
    const first = await queue.take(command)
    const again = await queue.take(command)
    // A retry after the turn ended, from the mailbox after a drop.
    await queue.ended(first.state.turn ?? "")
    const late = await queue.take(command)

    expect(first.receipt).toEqual({
      command: command.id,
      state: "accepted",
      seq: 1,
    })
    expect([again.receipt, late.receipt]).toEqual([
      first.receipt,
      first.receipt,
    ])
    expect(started()).toEqual(["fix the test"])
  })

  test("a steered message waits for the end of the turn", async () => {
    const { queue, calls } = await setup()
    const first = await queue.take(send("one"))
    const turn = first.state.turn ?? ""

    const steered = await queue.take(send("look at the logs", "steer"))

    expect(calls.at(-1)).toEqual({
      kind: "steer",
      turn,
      text: "look at the logs",
    })
    expect(steered.state).toEqual({ turn, queued: [] })
    expect(steered.entries).toMatchObject([{ turn, event: { type: "steer" } }])
  })

  test("the late end of an interrupted turn ends the turn that replaced it", async () => {
    const { queue, calls } = await setup()
    const first = await queue.take(send("one"))
    const old = first.state.turn ?? ""

    const cut = await queue.take(send("stop, do this", "interrupt"))
    const now = cut.state.turn ?? ""
    const late = await queue.ended(old)

    expect(calls).toEqual([
      { kind: "start", turn: old, text: "one" },
      { kind: "stop", turn: old },
      { kind: "start", turn: now, text: "stop, do this" },
    ])
    expect(cut.entries.map((e) => [e.turn, e.event.type])).toEqual([
      [old, "run.cancel"],
      [now, "user.message"],
    ])
    expect(late.state.turn).toBe(now)
  })

  test("a removed queued message still starts a turn", async () => {
    const { queue, started } = await setup()
    const first = await queue.take(send("one"))
    const later = send("two")
    await queue.take(later)

    const removed = await queue.take(remove(later.id))
    const again = await queue.take(remove(later.id))
    const end = await queue.ended(first.state.turn ?? "")

    expect(removed.receipt.state).toBe("accepted")
    expect(again.receipt).toMatchObject({
      state: "refused",
      reason: { code: QUEUE_REFUSAL.queuedUnknown },
    })
    expect(end.state).toEqual({ turn: null, queued: [] })
    expect(started()).toEqual(["one"])
  })

  test("a cancelled turn leaves the queue stuck", async () => {
    const { queue, started } = await setup()
    const first = await queue.take(send("one"))
    await queue.take(send("two"))

    const cancelled = await queue.take(cancel(first.state.turn ?? ""))

    expect(cancelled.receipt.state).toBe("accepted")
    expect(started()).toEqual(["one", "two"])
    expect(cancelled.state.queued).toEqual([])
  })

  test("a driver that fails once blocks every later command", async () => {
    const { queue, failNextStart, started } = await setup()
    failNextStart()
    const failed = queue.take(send("one"))
    const after = queue.take(send("two"))

    await expect(failed).rejects.toThrow()
    const taken = await after

    // The failed command left no turn, so the next one starts.
    expect(taken.state.turn).not.toBeNull()
    expect(started()).toEqual(["two"])
  })

  test("a command that fails halfway leaves a gap in the log", async () => {
    const { queue, failNextStart } = await setup()
    const first = await queue.take(send("one"))
    // The driver stops the turn, then fails to start the new one.
    failNextStart()
    await expect(
      queue.take(send("stop, do this", "interrupt")),
    ).rejects.toThrow()

    const end = await queue.ended(first.state.turn ?? "")
    await queue.take(send("two"))
    const next = await queue.take(send("three", "steer"))

    expect(end.state.turn).toBeNull()
    expect(next.entries.map((e) => e.seq)).toEqual([3])
  })

  test("an entry has the time of the runner clock", async () => {
    const { queue, setTime } = await setup()
    await setTime(1_700_000_000_000)

    const taken = await queue.take(send("one"))

    expect(taken.entries.map((e) => e.at)).toEqual([1_700_000_000_000])
  })
})
