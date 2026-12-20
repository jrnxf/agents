// The tests of the thread host and the runner core (runner issue 06). Each
// test runs the core on the fake driver, in a store folder of its own. A
// crash is `stop()` of the core: it writes nothing more, and a new core
// starts on the same folder. No test waits on real time: each one waits on
// a state.
import { firstGap } from "@jrnxf/agents/chat/protocol"
import { Database } from "bun:sqlite"
import { afterEach, describe, expect, test } from "bun:test"
import { spawn, type ChildProcess } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { isClaudeData, makeClaudeDriver } from "../drivers/claude/driver"
import { fakeQuery, load } from "../drivers/claude/fake-query"
import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
  type FakeTurn,
} from "../drivers/fake"
import { RESTART_SUBTYPE } from "../restart/rule"
import { openStore, STORE_FILE, type Store } from "../store/store"
import { HOST_REFUSAL, makeThreadHost } from "../thread/host"
import { systemProcesses, type ProcessTable } from "../thread/process"
import { HostStopped, startRunner, type Runner } from "./core"

import type {
  Command,
  Entry,
  ResultEvent,
  SendHow,
} from "@jrnxf/agents/chat/protocol"

import type { ApprovalAsk, Driver, DriverSink } from "../queue/types"
import type { MakeDriver } from "../thread/host"
import type { ListFrame } from "./list"

const done: ResultEvent = {
  ...stoppedResult,
  status: "success",
  subtype: "success",
}

type Script = (request: {
  turn: string
  kind: "start" | "resume"
  text: string
}) => FakeTurn

/** A turn that starts a session, saves it and stands still. */
const holdTurn: Script = ({ kind }) => ({
  steps: [
    ...(kind === "start"
      ? [
          {
            kind: "event" as const,
            event: {
              type: "run.start" as const,
              model: "m",
              tools: [],
              sessionId: "sess-1",
              resumed: false,
            },
          },
          { kind: "saved" as const, data: { sessionId: "sess-1" } },
        ]
      : []),
    { kind: "hold" as const },
  ],
  result: done,
})

/** A fake process table: each pid in `alive` runs, with its start time. */
function fakeProcesses() {
  const alive = new Map<number, number>()
  const ended: number[] = []
  const table: ProcessTable = {
    async startedAt(pid) {
      return alive.get(pid) ?? null
    },
    async bootedAt() {
      return 0
    },
    async end(kept) {
      ended.push(kept.group)
      alive.delete(kept.group)
    },
  }
  return { alive, ended, table }
}

const folders: string[] = []
const runners: Runner[] = []
const children: ChildProcess[] = []

afterEach(() => {
  for (const runner of runners.splice(0)) runner.stop()
  for (const child of children.splice(0)) child.kill("SIGKILL")
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true })
})

type Harness = {
  folder: string
  thread: string
  drivers: FakeDriver[]
  turns: number[]
  /** The script of each new turn. A test can change it. */
  script: Script
  processes: ProcessTable
  /** Wraps each driver that the core makes. */
  wrap: (fake: FakeDriver) => Driver
  /** Makes each driver in place of the fake, when set. */
  make: MakeDriver | null
  resumeCutTurn: boolean
  runner: Runner
  /** Starts a core on the folder, after a crash of the one before. */
  start(): Runner
}

function harness(options: Partial<Pick<Harness, "processes">> = {}): Harness {
  const folder = mkdtempSync(join(tmpdir(), "runner-core-"))
  folders.push(folder)
  const h: Harness = {
    folder,
    thread: crypto.randomUUID(),
    drivers: [],
    turns: [],
    script: holdTurn,
    processes: options.processes ?? fakeProcesses().table,
    wrap: (fake) => fake,
    make: null,
    resumeCutTurn: true,
    runner: undefined as unknown as Runner,
    start() {
      h.runner.stop()
      const makeDriver: MakeDriver = (input) => {
        if (h.make !== null) return h.make(input)
        const { sink } = input
        const fake = makeFakeDriver({ sink, script: (r) => h.script(r) })
        h.drivers.push(fake)
        return h.wrap(fake)
      }
      const runner = startRunner({
        folder,
        makeDriver,
        processes: h.processes,
        keepAwake: { setTurns: (n) => h.turns.push(n), stop() {} },
        resumeCutTurn: () => h.resumeCutTurn,
      })
      runners.push(runner)
      h.runner = runner
      return runner
    },
  }
  h.runner = { stop() {} } as Runner
  return h
}

function driver(h: Harness): FakeDriver {
  const last = h.drivers.at(-1)
  if (last === undefined) throw new Error("The core made no driver.")
  return last
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 3_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

function create(
  h: Pick<Harness, "thread">,
  text: string,
): Extract<Command, { type: "thread.create" }> {
  return {
    id: crypto.randomUUID(),
    thread: h.thread,
    type: "thread.create",
    runner: "mac-1",
    place: {},
    provider: "fake",
    model: "m",
    permissionMode: "ask",
    message: { id: crypto.randomUUID(), text },
  }
}

function send(
  h: Pick<Harness, "thread">,
  text: string,
  how: SendHow = "auto",
): Command {
  return {
    id: crypto.randomUUID(),
    thread: h.thread,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text },
    how,
  }
}

/** The log of the thread, read from the store after a crash of the core. */
function storedLog(h: Harness): Entry[] {
  h.runner.stop()
  const store = openStore({ folder: h.folder })
  try {
    return store.log(h.thread)?.entries ?? []
  } finally {
    store.close()
  }
}

/** Waits for the first entry of the thread that matches, in the log or live. */
async function entryOf(h: Harness, match: (entry: Entry) => boolean) {
  const follow = h.runner.follow(h.thread, null)
  if (follow === null) throw new Error("The core holds no such thread.")
  for await (const frame of follow.frames) {
    if (frame.type === "entry" && match(frame.entry)) return frame.entry
  }
  throw new Error("The stream ended with no such entry.")
}

function texts(entries: Entry[], type: string): string[] {
  return entries
    .filter((e) => e.event.type === type)
    .map((e) => String(e.event.text))
}

/**
 * Waits until the lane of the thread has done each job before this call: a
 * command goes into the lane behind them.
 */
async function settle(h: Harness) {
  await h.runner.command({
    id: crypto.randomUUID(),
    thread: h.thread,
    type: "thread.update",
    title: "settled",
  })
}

/**
 * Makes each later write of a receipt fail. The store holds its file locked,
 * so the trigger goes in while the core is stopped.
 */
function breakReceipts(h: Harness) {
  h.runner.stop()
  const side = new Database(join(h.folder, STORE_FILE))
  side.exec(
    "CREATE TRIGGER crash BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'crash'); END",
  )
  side.close()
}

/** Wraps a fake driver, with a hook before each resume. */
function beforeResume(fake: FakeDriver, hook: () => void): Driver {
  return {
    modes: fake.modes,
    start: (turn, message) => fake.start(turn, message),
    steer: (turn, message) => fake.steer(turn, message),
    stop: (turn) => fake.stop(turn),
    resume(turn, data, note) {
      hook()
      return fake.resume(turn, data, note)
    },
  }
}

const ask: ApprovalAsk = {
  step: null,
  toolName: "Bash",
  toolUseId: "tool-1",
  input: {},
  reason: null,
  question: "Run the tests?",
  effect: "Runs a command.",
  fields: [],
  body: null,
  calls: 1,
}

/** A thread whose first turn stands still with a saved session. */
async function cutTurn(h: Harness) {
  const runner = h.start()
  await runner.command(create(h, "a"))
  await driver(h).held()
  await settle(h)
}

describe("the thread host", () => {
  test("a run of commands leaves the entries in order with no gap", async () => {
    const h = harness()
    const runner = h.start()
    await runner.command(create(h, "a"))
    await driver(h).held()
    await runner.command(send(h, "s", "steer"))
    await runner.command(send(h, "b"))
    await runner.command(send(h, "c"))
    expect(runner.state(h.thread)?.queued.map((q) => q.text)).toEqual([
      "b",
      "c",
    ])
    const first = runner.state(h.thread)
    const cut = h.drivers[0]?.requests.find((r) => r.kind === "start")
    if (cut === undefined || first === null) throw new Error("No first turn.")
    await runner.command({
      id: crypto.randomUUID(),
      thread: h.thread,
      type: "turn.cancel",
      turn: cut.turn,
    })
    // The cancel starts "b". Its turn and the one of "c" end on their own.
    for (const text of ["b", "c"]) {
      await waitFor(
        () =>
          driver(h).requests.some(
            (r) => r.kind === "start" && r.message.text === text,
          ),
        `"${text}" starts`,
      )
      await driver(h).held()
      driver(h).release()
    }
    await waitFor(
      () => runner.state(h.thread)?.state === "idle",
      "the turns end",
    )

    const log = storedLog(h)
    expect(firstGap(log)).toBeNull()
    expect(texts(log, "user.message")).toEqual(["a", "b", "c"])
    expect(texts(log, "steer")).toEqual(["s"])
    // Each turn has one result, as its last entry.
    const turns = new Set(
      log.flatMap((e) => (e.turn === undefined ? [] : [e.turn])),
    )
    expect(turns.size).toBe(3)
    for (const turn of turns) {
      const own = log.filter((e) => e.turn === turn)
      expect(own.filter((e) => e.event.type === "result")).toHaveLength(1)
      expect(own.at(-1)?.event.type).toBe("result")
    }
    expect(h.turns).toContain(1)
    expect(h.turns.at(-1)).toBe(0)
  })

  // Bug: Claude Code exits at the end of the turn, and the background
  // shells of its Bash tool still run (runner issue 06, the measure). The
  // end of the turn ended the group only when its leader still ran.
  test("a background shell outlives its turn", async () => {
    const fake = fakeProcesses()
    const h = harness({ processes: fake.table })
    h.script = (request) => {
      const turn = holdTurn(request)
      return { ...turn, steps: [{ kind: "process", pid: 4242 }, ...turn.steps] }
    }
    fake.alive.set(4242, 1_000)
    const runner = h.start()
    await runner.command(create(h, "a"))
    await driver(h).held()
    await settle(h)

    // Claude Code exits. A shell that it started still runs in a group of
    // its own.
    fake.alive.delete(4242)
    driver(h).release()
    await waitFor(() => runner.state(h.thread)?.state === "idle", "the end")
    expect(fake.ended).toEqual([4242])
  })

  // Bug: a `process` call that comes after its turn ended was kept for no
  // turn, so nothing ended that agent process until the next start.
  test("a late agent process ends at once", async () => {
    const fake = fakeProcesses()
    const h = harness({ processes: fake.table })
    const sinks: DriverSink[] = []
    h.make = ({ sink }) => {
      sinks.push(sink)
      const made = makeFakeDriver({ sink, script: (r) => h.script(r) })
      h.drivers.push(made)
      return made
    }
    const runner = h.start()
    await runner.command(create(h, "a"))
    await driver(h).held()
    driver(h).release()
    await waitFor(() => runner.state(h.thread)?.state === "idle", "the end")

    fake.alive.set(4242, 1_000)
    sinks[0]?.process(4242)
    await waitFor(() => fake.ended.includes(4242), "the end of the process")
  })

  test("a queued draft with attachments jams the thread", async () => {
    const h = harness()
    const runner = h.start()
    await runner.command(create(h, "a"))
    await driver(h).held()
    const command: Command = {
      id: crypto.randomUUID(),
      thread: h.thread,
      type: "message.send",
      draft: {
        id: crypto.randomUUID(),
        text: "b",
        attachments: [{ id: "f1", name: "a.png", kind: "image", bytes: 10 }],
      },
      how: "auto",
    }
    expect(await runner.command(command)).toMatchObject({
      state: "refused",
      reason: { code: HOST_REFUSAL.attachments },
    })
    driver(h).release()
    await waitFor(() => runner.state(h.thread)?.state === "idle", "a ends")
    await runner.command(send(h, "c"))
    const started = driver(h).requests.flatMap((r) =>
      r.kind === "start" ? [r.message.text] : [],
    )
    expect(started).toEqual(["a", "c"])
  })

  test("a driver event of a cancelled turn lands after its run.cancel", async () => {
    const h = harness()
    // The turn writes an event at each task. The stop takes a few tasks to
    // reach the agent, as a real stop does.
    h.script = () => ({
      steps: Array.from({ length: 200 }, (_, step) => ({
        kind: "event" as const,
        event: { type: "step.start" as const, step, kind: "text" as const },
      })),
      result: done,
    })
    h.wrap = (fake) => ({
      modes: fake.modes,
      start: (turn, message) => fake.start(turn, message),
      resume: (turn, data, note) => fake.resume(turn, data, note),
      steer: (turn, message) => fake.steer(turn, message),
      async stop(turn) {
        for (let i = 0; i < 5; i++) {
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
        await fake.stop(turn)
      },
    })
    const runner = h.start()
    await runner.command(create(h, "a"))
    const start = driver(h).requests[0]
    if (start === undefined) throw new Error("No turn.")
    await runner.command({
      id: crypto.randomUUID(),
      thread: h.thread,
      type: "turn.cancel",
      turn: start.turn,
    })
    await entryOf(h, (e) => e.turn === start.turn && e.event.type === "result")

    const own = storedLog(h).filter((e) => e.turn === start.turn)
    const cancel = own.findIndex((e) => e.event.type === "run.cancel")
    expect(cancel).toBeGreaterThan(0)
    expect(own.slice(cancel + 1).map((e) => e.event.type)).toEqual(["result"])
  })

  test("a job that throws after staging leaks its entries into the next commit", async () => {
    const folder = mkdtempSync(join(tmpdir(), "runner-host-"))
    folders.push(folder)
    const store = openStore({ folder })
    const thread = crypto.randomUUID()
    // Once armed, the append of a `user.message` throws: the end of the turn
    // has staged its result, and the start of the queued message throws.
    let armed = false
    const failing: Store = {
      ...store,
      lane(id) {
        const lane = store.lane(id)
        return new Proxy(lane, {
          get(target, key, receiver) {
            if (key !== "append" || !armed) {
              return Reflect.get(target, key, receiver)
            }
            return (turn: string | undefined, event: { type: string }) => {
              if (event.type === "user.message") throw new Error("crash")
              return target.append(turn, event)
            }
          },
        })
      },
    }
    const drivers: FakeDriver[] = []
    const host = makeThreadHost({
      store: failing,
      thread,
      processes: fakeProcesses().table,
      makeDriver({ sink }) {
        const fake = makeFakeDriver({ sink, script: holdTurn })
        drivers.push(fake)
        return fake
      },
    })
    try {
      await host.create(create({ thread }, "a"))
      const first = drivers[0]
      if (first === undefined) throw new Error("No driver.")
      await first.held()
      await host.command(send({ thread }, "b"))
      armed = true
      first.release()
      await waitFor(
        () =>
          first.requests.some(
            (r) => r.kind === "start" && r.message.text === "b",
          ),
        `"b" starts`,
      )
      // A later commit, behind the job that threw.
      await host
        .command({
          id: crypto.randomUUID(),
          thread,
          type: "thread.update",
          title: "later",
        })
        .catch(() => undefined)

      const cut = first.requests[0]?.turn
      const ends = (store.log(thread)?.entries ?? []).filter(
        (e) => e.turn === cut && e.event.type === "result",
      )
      expect(ends).toEqual([])
      expect(host.closed).toBe(true)
    } finally {
      await host.close()
      store.close()
    }
  })
})

describe("the runner core", () => {
  test("a queued message is lost when the runner restarts", async () => {
    const h = harness()
    h.resumeCutTurn = false
    await cutTurn(h)
    await h.runner.command(send(h, "b"))

    const runner = h.start()
    await runner.ready
    // The cut turn waits for the owner, and "b" still waits in the queue.
    expect(runner.state(h.thread)?.queued.map((q) => q.text)).toEqual(["b"])
    await runner.command(send(h, "c"))
    const started = driver(h).requests.filter((r) => r.kind === "start")
    expect(started.map((r) => r.message.text)).toEqual(["b"])
    expect(runner.state(h.thread)?.queued.map((q) => q.text)).toEqual(["c"])
  })

  test("a command retried after a restart runs a second time", async () => {
    const h = harness()
    h.resumeCutTurn = false
    await cutTurn(h)
    const command = send(h, "b")
    const receipt = await h.runner.command(command)

    const runner = h.start()
    await runner.ready
    expect(await runner.command(command)).toEqual(receipt)
    expect(runner.state(h.thread)?.queued.map((q) => q.text)).toEqual(["b"])
    expect(texts(storedLog(h), "user.message")).toEqual(["a"])
  })

  test("a turn starts before the restart rule decides", async () => {
    const fake = fakeProcesses()
    const h = harness({ processes: fake.table })
    h.script = (request) => {
      const turn = holdTurn(request)
      return { ...turn, steps: [{ kind: "process", pid: 4242 }, ...turn.steps] }
    }
    fake.alive.set(4242, 1_000)
    await cutTurn(h)

    // The check of the leftover process stands still until the test lets it go.
    let letGo = () => {}
    const gate = new Promise<void>((resolve) => {
      letGo = resolve
    })
    const startedAt = fake.table.startedAt
    h.processes = {
      ...fake.table,
      async startedAt(pid) {
        await gate
        return startedAt(pid)
      },
    }
    const runner = h.start()
    const sent = runner.command(send(h, "b"))
    for (let i = 0; i < 5; i++)
      await new Promise((resolve) => setTimeout(resolve, 0))
    letGo()
    await runner.ready
    await sent
    expect(driver(h).requests.map((r) => r.kind)).toEqual(["resume"])
    expect(runner.state(h.thread)?.queued.map((q) => q.text)).toEqual(["b"])
  })

  test("a message sent during a resumed turn starts a second turn", async () => {
    const h = harness()
    await cutTurn(h)

    const runner = h.start()
    await runner.ready
    await driver(h).held()
    await runner.command(send(h, "b"))
    expect(driver(h).requests.map((r) => r.kind)).toEqual(["resume"])
    expect(runner.state(h.thread)?.queued.map((q) => q.text)).toEqual(["b"])
    expect(runner.state(h.thread)?.state).toBe("running")
  })

  test("a crash between the result and the queue end leaves the thread stuck", async () => {
    const h = harness()
    await cutTurn(h)
    await h.runner.command(send(h, "b"))
    // The start of "b" never comes back: the runner dies inside the end of
    // the first turn.
    const first = driver(h)
    const start = first.start.bind(first)
    let hung = false
    first.start = async (turn, message) => {
      if (message.text !== "b") return start(turn, message)
      hung = true
      return new Promise<void>(() => {})
    }
    first.release()
    await waitFor(() => hung, `the start of "b" hangs`)

    const runner = h.start()
    await runner.ready
    // The cut turn resumes. When it ends, "b" starts.
    await driver(h).held()
    driver(h).release()
    await waitFor(
      () =>
        driver(h).requests.some(
          (r) => r.kind === "start" && r.message.text === "b",
        ),
      `"b" starts`,
    )
  })

  test("a resume after a crash runs two agents on one session", async () => {
    const child = spawn("sleep", ["60"], { detached: true, stdio: "ignore" })
    children.push(child)
    const pid = child.pid
    if (pid === undefined) throw new Error("No sleep.")
    const h = harness({ processes: systemProcesses })
    h.script = (request) => {
      const turn = holdTurn(request)
      return request.kind === "start"
        ? { ...turn, steps: [{ kind: "process", pid }, ...turn.steps] }
        : turn
    }
    await cutTurn(h)

    const seen: { aliveAtResume?: boolean } = {}
    h.wrap = (fake) => ({
      modes: fake.modes,
      start: (turn, message) => fake.start(turn, message),
      steer: (turn, message) => fake.steer(turn, message),
      stop: (turn) => fake.stop(turn),
      async resume(turn, data, note) {
        seen.aliveAtResume = await runs(pid)
        return fake.resume(turn, data, note)
      },
    })
    const runner = h.start()
    await runner.ready
    expect(driver(h).requests.map((r) => r.kind)).toEqual(["resume"])
    expect(seen.aliveAtResume).toBe(false)
  })

  test("a leftover process group id that a new process reuses gets killed", async () => {
    const child = spawn("sleep", ["60"], { detached: true, stdio: "ignore" })
    children.push(child)
    const pid = child.pid
    if (pid === undefined) throw new Error("No sleep.")
    const h = harness({ processes: systemProcesses })
    await cutTurn(h)
    h.runner.stop()
    // The table keeps a process of an older start with the same id.
    const startedAt = await systemProcesses.startedAt(pid)
    if (startedAt === null) throw new Error("No start time.")
    const store = openStore({ folder: h.folder })
    store.lane(h.thread).commit({
      driver: { process: { group: pid, startedAt: startedAt - 60_000 } },
    })
    store.close()

    const runner = h.start()
    await runner.ready
    expect(driver(h).requests.map((r) => r.kind)).toEqual(["resume"])
    expect(await runs(pid)).toBe(true)
  })

  test("a failed commit leaves two agents on one session", async () => {
    const h = harness()
    await cutTurn(h)
    breakReceipts(h)
    // At each resume: the last request of the driver before it. A stop
    // takes a few tasks to reach the agent, as a real stop does.
    const beforeEach: (string | undefined)[] = []
    h.wrap = (fake) => ({
      ...beforeResume(fake, () => {
        beforeEach.push(h.drivers.at(-2)?.requests.at(-1)?.kind)
      }),
      async stop(turn) {
        for (let i = 0; i < 5; i++) {
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
        await fake.stop(turn)
      },
    })
    const runner = h.start()
    await runner.ready
    await driver(h).held()
    await expect(runner.command(send(h, "b"))).rejects.toThrow("crash")
    await waitFor(
      () => beforeEach.length === 2,
      "the thread starts again from the store",
    )
    expect(beforeEach).toEqual(["stop", "stop"])
  })

  test("a failed commit during a resume spawn runs two agents on one session", async () => {
    const h = harness()
    // The cut turn saves a session that the Claude driver can resume.
    h.script = (request) => {
      const turn = holdTurn(request)
      const steps = turn.steps.map((step) =>
        step.kind === "saved"
          ? { ...step, data: { sessionId: "sess-1", nextStep: 1 } }
          : step,
      )
      return { ...turn, steps }
    }
    await cutTurn(h)
    breakReceipts(h)
    // Each Claude Code stands still, and takes a few tasks to stop after an
    // interrupt, as a real one does.
    const sdk = fakeQuery(
      [1, 2].map(() => ({ messages: load("text"), holdAt: 0, stopTasks: 5 })),
    )
    h.make = ({ sink, data }) =>
      makeClaudeDriver({
        sink,
        cwd: h.folder,
        options: () => ({}),
        query: sdk.query,
        ...(data !== null && isClaudeData(data) ? { data } : {}),
      })
    const runner = h.start()
    await runner.ready
    await sdk.held()
    // The commit of "b" fails while the resumed Claude Code runs.
    await expect(runner.command(send(h, "b"))).rejects.toThrow("crash")
    await waitFor(
      () => sdk.calls.length === 2,
      "the thread starts again from the store",
    )
    expect(sdk.most).toBe(1)
  })

  test("a refused resume says the turn goes on", async () => {
    const h = harness()
    await cutTurn(h)
    const cut = driver(h).requests[0]?.turn
    h.wrap = (fake) => ({
      modes: fake.modes,
      start: (turn, message) => fake.start(turn, message),
      steer: (turn, message) => fake.steer(turn, message),
      stop: (turn) => fake.stop(turn),
      resume: () => Promise.reject(new Error("No such session.")),
    })
    const runner = h.start()
    await runner.ready
    expect(runner.state(h.thread)?.state).toBe("idle")

    const own = storedLog(h).filter((e) => e.turn === cut)
    expect(own.at(-1)?.event).toMatchObject({
      type: "result",
      subtype: RESTART_SUBTYPE.noSession,
    })
  })

  test("a failed delete resumes the turn of a thread the owner deletes", async () => {
    const h = harness()
    await cutTurn(h)
    breakReceipts(h)
    const runner = h.start()
    await runner.ready
    await driver(h).held()
    // The list shows the failure of the delete, and never a `gone`.
    const list = runner.followThreads(null)
    const frames: ListFrame[] = []
    void (async () => {
      for await (const frame of list.frames) frames.push(frame)
    })()
    await waitFor(
      () => frames.some((f) => f.type === "live"),
      "the list is live",
    )
    const command: Command = {
      id: crypto.randomUUID(),
      thread: h.thread,
      type: "thread.delete",
    }
    await expect(runner.command(command)).rejects.toThrow("crash")
    await waitFor(
      () => runner.state(h.thread) !== null,
      "the thread opens again from the store",
    )
    await runner.ready
    expect(h.drivers.flatMap((d) => d.requests.map((r) => r.kind))).toEqual([
      "start",
      "stop",
      "resume",
      "stop",
    ])
    const after = frames.slice(frames.findIndex((f) => f.type === "live") + 1)
    expect(after.some((f) => f.type === "gone")).toBe(false)
    expect(
      after.some((f) => f.type === "thread" && f.summary.state === "failed"),
    ).toBe(true)
    list.close()
  })

  test("a failed restart check lets a new turn start", async () => {
    const fake = fakeProcesses()
    const h = harness({ processes: fake.table })
    h.script = (request) => {
      const turn = holdTurn(request)
      return { ...turn, steps: [{ kind: "process", pid: 4242 }, ...turn.steps] }
    }
    fake.alive.set(4242, 1_000)
    await cutTurn(h)
    // The group of the cut turn cannot be ended.
    h.processes = {
      ...fake.table,
      async end(kept) {
        throw new Error(`The group ${kept.group} still runs.`)
      },
    }
    const runner = h.start()
    await runner.ready
    await expect(runner.command(send(h, "b"))).rejects.toThrow(HostStopped)
    expect(driver(h).requests).toEqual([])
  })

  test("the start sweep removes the shell records that a reopened thread reads", async () => {
    // The id of a Claude Code that exited: a child that ran and ended.
    const exited = Bun.spawnSync(["true"]).pid
    const fake = fakeProcesses()
    const h = harness({ processes: fake.table })
    h.script = (request) => {
      const turn = holdTurn(request)
      return request.kind === "resume"
        ? { ...turn, steps: [{ kind: "process", pid: exited }, ...turn.steps] }
        : turn
    }
    await cutTurn(h)
    breakReceipts(h)
    fake.alive.set(exited, 1_000)
    // The resumed Claude Code recorded one shell.
    const shells = join(h.folder, "shells")
    const record = join(shells, String(exited))
    mkdirSync(shells, { mode: 0o700 })
    mkdirSync(record, { mode: 0o700 })
    writeFileSync(join(record, "4343"), "Sun Dec 20 10:00:00 2026\n")

    // The sweep of the start waits until the host failed.
    let open: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const seen: boolean[] = []
    let ends = 0
    h.processes = {
      ...fake.table,
      async bootedAt() {
        await gate
        return 0
      },
      async end(kept) {
        ends += 1
        // The stop of the failed host cannot end the shells.
        if (ends === 1) throw new Error(`The group ${kept.group} still runs.`)
        // The restart rule of the host that opens again reads the record.
        await runner.ready
        seen.push(existsSync(record))
        fake.alive.delete(kept.group)
      },
    }
    const runner = h.start()
    await driver(h).held()
    // The commit of "b" fails in the start window, so the thread opens again.
    await expect(runner.command(send(h, "b"))).rejects.toThrow("crash")
    open()
    await waitFor(() => seen.length === 1, "the restart rule reads the record")
    expect(seen).toEqual([true])
  })

  test("a wait after a restart leaves its approval pending", async () => {
    const h = harness()
    h.script = (request) => {
      const turn = holdTurn(request)
      const steps = turn.steps.filter((step) => step.kind !== "hold")
      return { ...turn, steps: [...steps, { kind: "approval", request: ask }] }
    }
    const runner = h.start()
    await runner.command(create(h, "a"))
    const asked = await entryOf(h, (e) => e.event.type === "approval")

    await h.start().ready
    const own = storedLog(h).filter((e) => e.turn === asked.turn)
    expect(own.slice(-2).map((e) => e.event)).toMatchObject([
      { type: "approval.update", id: asked.event.id, state: "cancelled" },
      { type: "result", subtype: RESTART_SUBTYPE.approval },
    ])
  })

  test("a thread.delete retried after a restart is refused as unknown", async () => {
    const h = harness()
    const runner = h.start()
    await runner.command(create(h, "a"))
    await driver(h).held()
    const command: Command = {
      id: crypto.randomUUID(),
      thread: h.thread,
      type: "thread.delete",
    }
    const receipt = await runner.command(command)
    expect(receipt.state).toBe("accepted")
    expect(driver(h).requests.map((r) => r.kind)).toEqual(["start", "stop"])

    const again = h.start()
    await again.ready
    expect(await again.command(command)).toEqual(receipt)
  })

  test("a crash inside a resume does not count toward the limit", async () => {
    const h = harness()
    await cutTurn(h)
    let resuming = false
    h.wrap = (fake) => ({
      modes: fake.modes,
      start: (turn, message) => fake.start(turn, message),
      steer: (turn, message) => fake.steer(turn, message),
      stop: (turn) => fake.stop(turn),
      resume() {
        resuming = true
        return new Promise<void>(() => {})
      },
    })
    const runner = h.start()
    await waitFor(() => resuming, "the resume starts")
    runner.stop()

    const store = openStore({ folder: h.folder })
    try {
      expect(store.threads().map((t) => t.recoveries)).toEqual([1])
    } finally {
      store.close()
    }
  })
})

/** The process runs and is not a zombie. */
async function runs(pid: number): Promise<boolean> {
  const ps = Bun.spawn(["ps", "-o", "stat=", "-p", String(pid)], {
    stdout: "pipe",
    stderr: "ignore",
  })
  const stat = (await new Response(ps.stdout).text()).trim()
  await ps.exited
  return stat !== "" && !stat.startsWith("Z")
}
