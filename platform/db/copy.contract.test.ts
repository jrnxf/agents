// The contract of the copy (thread protocol spec 5.7 and 9, item 3): a
// runner and the hub each keep their side of the line with the pure rules of
// `copy.ts` and `mailbox.ts` of chat/protocol, and the copy of the hub ends
// equal to the log of the runner. No socket: each frame crosses as JSON text
// and the side that gets it checks it with its schema, so the rules hold over
// any transport.
//
// The hub side runs on two targets: the pure rules alone, with no Postgres,
// and the copy store and the mailbox store of the hub on a real Postgres
// (hub copy spec 5.6), in their own describe.
// The test lives here, not in chat/protocol, because chat/ cannot import
// platform/.
//
// Bug: the line of a Mac drops in the middle of a turn, while a command from
// the phone is on its way, and the hub then shows a thread with entries
// missing, or with the message from the phone lost.
import {
  type Command,
  decide,
  type Entry,
  followEntries,
  followIndex,
  type HubFrame,
  hubFrameSchema,
  type IndexThread,
  type KeptCommand,
  lastSeq,
  type LineEntries,
  type Log,
  logSchema,
  type Mailbox,
  type MailboxEvent,
  moveMailbox,
  nextBatch,
  PROTOCOL_VERSION,
  type RunnerFrame,
  runnerFrameSchema,
  type ThreadSummary,
  waitingFor,
} from "@jrnxf/agents/chat/protocol"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { copyEntries, copyIndex, readCopy } from "./copy"
import { moveMailboxRows, readMailbox } from "./mailbox"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"

const thread = "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b"
const mac = "mac"

const summary = (seq: number): ThreadSummary => ({
  id: thread,
  runner: mac,
  state: "idle",
  needsYou: false,
  place: {},
  provider: "claude",
  model: "model",
  firstAt: seq === 0 ? null : 1000,
  lastAt: seq === 0 ? null : 1000 + seq,
  seq,
  archived: false,
})

// --- The runner side ----------------------------------------------------------

type RunnerSide = {
  log: Log
  /**
   * The last `seq` that the runner sent on this line. It does not know what
   * arrived. Null when the line opens, until the hub names the `seq` of its
   * copy with `want` or `ack`.
   */
  sent: number | null
  kept: Map<string, KeptCommand>
  clock: number
}

function write(
  runner: RunnerSide,
  turn: string | undefined,
  events: Entry["event"][],
): void {
  for (const event of events) {
    const entry: Entry = {
      seq: lastSeq(runner.log) + 1,
      at: runner.clock++,
      ...(turn === undefined ? {} : { turn }),
      event,
    }
    runner.log = { ...runner.log, entries: [...runner.log.entries, entry] }
  }
}

// The runner sends each entry after `sent`, in batches, while its line is
// open and it knows `sent`. A turn never waits for the hub.
function push(runner: RunnerSide, line: Line): void {
  if (!line.open) return
  for (;;) {
    if (runner.sent === null) return
    const batch = nextBatch(thread, runner.log, runner.sent)
    if (batch === null) return
    line.toHub(batch)
    runner.sent = batch.entries.at(-1)?.seq ?? runner.sent
  }
}

function runnerGets(runner: RunnerSide, line: Line, frame: HubFrame): void {
  switch (frame.type) {
    case "welcome":
      line.toHub({
        type: "index",
        threads: [
          {
            thread,
            log: runner.log.id,
            seq: lastSeq(runner.log),
            summary: summary(lastSeq(runner.log)),
          },
        ],
      })
      return
    case "want":
      runner.sent = frame.seq
      push(runner, line)
      return
    case "ack":
      if (runner.sent !== null || frame.log !== runner.log.id) return
      runner.sent = frame.seq
      push(runner, line)
      return
    case "command": {
      const receipt = take(runner, frame.command)
      line.toHub({ type: "receipt", thread, receipt })
      push(runner, line)
      return
    }
    default:
      return
  }
}

// Turn 3 runs the message from the phone. The runner writes the first
// `thirdLive` events when it takes the command, and the rest later.
const third = turnBody(3, 2, 10)
const thirdLive = 5

// The runner takes a message from the phone: a new turn with it.
function take(runner: RunnerSide, command: Command) {
  const view = { turn: null, approvals: new Map() }
  const decided = decide(runner.kept, view, command)
  if (decided !== null && decided.kind !== "new") return decided.receipt
  if (command.type !== "message.send") throw new Error(command.type)
  write(runner, "turn-3", [
    {
      type: "user.message",
      text: command.draft.text,
      draftId: command.draft.id,
      command: command.id,
    },
    ...third.slice(0, thirdLive),
  ])
  const receipt = {
    command: command.id,
    state: "accepted" as const,
    seq: lastSeq(runner.log),
  }
  runner.kept.set(command.id, { command, receipt })
  return receipt
}

// --- The hub side -------------------------------------------------------------

/**
 * The store of the hub. Each method stores what a frame or an event changes
 * and gives the frames to send down the line. A refusal throws: the runner
 * of this test owns its thread and keeps the limits.
 */
type HubStore = {
  index: (runner: string, item: IndexThread) => Promise<readonly HubFrame[]>
  entries: (runner: string, frame: LineEntries) => Promise<readonly HubFrame[]>
  mailbox: (event: MailboxEvent) => Promise<void>
  waiting: (runner: string) => Promise<Command[]>
  copy: () => Promise<Log | null>
  held: () => Promise<Mailbox>
}

// The pure rules alone, with the copy and the mailbox in memory.
function pureStore(): HubStore {
  let copy: Log | null = null
  let box: Mailbox = []
  const line = (runner: string) => ({ runner, owner: mac })
  const follow = (move: ReturnType<typeof followIndex>) => {
    if (move.kind === "refused") throw new Error(move.reason.message)
    copy = move.copy
    return move.reply
  }
  return {
    index: async (runner, item) =>
      follow(followIndex(copy, item, line(runner))),
    entries: async (runner, frame) =>
      follow(followEntries(copy, frame, line(runner))),
    mailbox: async (event) => {
      const move = moveMailbox(box, event)
      if (move.kind === "refused") throw new Error(move.reason.message)
      box = move.mailbox
    },
    waiting: async (runner) => waitingFor(box, runner),
    copy: async () => copy,
    held: async () => box,
  }
}

// The copy store and the mailbox store of the hub on Postgres.
function dbStore(db: Db): HubStore {
  const replyOf = (result: Awaited<ReturnType<typeof copyIndex>>) => {
    if (result.kind === "refused") throw new Error(result.reason.message)
    return result.reply
  }
  return {
    index: async (runner, item) => replyOf(await copyIndex(db, runner, item)),
    entries: async (runner, frame) =>
      replyOf(await copyEntries(db, runner, frame)),
    mailbox: async (event) => {
      const result = await moveMailboxRows(db, event)
      if (result.kind === "refused") throw new Error(result.reason.message)
    },
    waiting: async (runner) =>
      waitingFor(await readMailbox(db, runner), runner),
    copy: async () => readCopy(db, thread),
    held: async () => readMailbox(db, mac),
  }
}

type HubSide = {
  store: HubStore
  /** The runner of the line, from its `hello`. */
  runner: string | null
}

async function hubGets(
  hub: HubSide,
  line: Line,
  frame: RunnerFrame,
): Promise<void> {
  const runner = hub.runner ?? ""
  switch (frame.type) {
    case "hello":
      hub.runner = frame.runner
      line.toRunner({ type: "welcome", version: PROTOCOL_VERSION })
      for (const command of await hub.store.waiting(frame.runner)) {
        await hub.store.mailbox({ type: "send", command: command.id })
        line.toRunner({ type: "command", command })
      }
      return
    case "index":
      for (const item of frame.threads) {
        for (const reply of await hub.store.index(runner, item)) {
          line.toRunner(reply)
        }
      }
      return
    case "entries":
      for (const reply of await hub.store.entries(runner, frame)) {
        line.toRunner(reply)
      }
      return
    case "receipt":
      await hub.store.mailbox({ type: "receipt", receipt: frame.receipt })
      return
    default:
      return
  }
}

// --- The line -----------------------------------------------------------------

// Two queues of JSON text. A drop loses each frame on the way. `crossed`
// counts the times that each entry went up a line, over all the lines.
class Line {
  open = true
  private up: string[] = []
  private down: string[] = []

  constructor(private crossed: Map<number, number>) {}

  toHub(frame: RunnerFrame): void {
    if (!this.open) return
    this.up.push(JSON.stringify(frame))
    if (frame.type !== "entries") return
    for (const { seq } of frame.entries) {
      this.crossed.set(seq, (this.crossed.get(seq) ?? 0) + 1)
    }
  }

  toRunner(frame: HubFrame): void {
    if (this.open) this.down.push(JSON.stringify(frame))
  }

  drop(): void {
    this.open = false
    this.up = []
    this.down = []
  }

  /** Gives each frame on the way down to the runner, and none up. */
  runDown(runner: RunnerSide): void {
    for (let down = this.down.shift(); down !== undefined;) {
      runnerGets(runner, this, hubFrameSchema.parse(JSON.parse(down)))
      down = this.down.shift()
    }
  }

  /** Gives each frame to its side, one at a time, until none is left. */
  async run(runner: RunnerSide, hub: HubSide): Promise<void> {
    for (;;) {
      const up = this.up.shift()
      if (up !== undefined) {
        await hubGets(hub, this, runnerFrameSchema.parse(JSON.parse(up)))
        continue
      }
      const down = this.down.shift()
      if (down === undefined) return
      runnerGets(runner, this, hubFrameSchema.parse(JSON.parse(down)))
    }
  }
}

// The runner does not know what the last line carried, so `sent` is unknown
// until the hub names the `seq` of its copy.
function connect(runner: RunnerSide, crossed: Map<number, number>): Line {
  runner.sent = null
  const line = new Line(crossed)
  line.toHub({
    type: "hello",
    version: PROTOCOL_VERSION,
    runner: mac,
    name: "Mac",
  })
  return line
}

// --- The events of a turn -----------------------------------------------------

// A turn of `steps` tool steps, each with `size` characters of output.
function turnBody(turn: number, steps: number, size: number): Entry["event"][] {
  const events: Entry["event"][] = [
    {
      type: "run.start",
      model: "model",
      tools: ["Bash"],
      sessionId: `session-${turn}`,
      resumed: turn > 1,
    },
  ]
  for (let step = 1; step <= steps; step++) {
    const toolUseId = `tool-${turn}-${step}`
    events.push(
      { type: "step.start", step, kind: "tool", toolName: "Bash", toolUseId },
      {
        type: "tool.input",
        step,
        toolName: "Bash",
        toolUseId,
        input: { command: "ls" },
      },
      {
        type: "tool.result",
        step,
        toolUseId,
        isError: false,
        output: "x".repeat(size),
      },
      { type: "step.end", step, kind: "tool", status: "done", durationMs: 0 },
    )
  }
  events.push({
    type: "result",
    status: "success",
    subtype: "success",
    stopReason: "end_turn",
    terminalReason: null,
    totalCostUsd: null,
    costIsEstimate: true,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    text: "done",
    structuredOutput: null,
    errors: [],
  })
  return events
}

async function copyThroughADrop(store: HubStore): Promise<void> {
  const runner: RunnerSide = {
    log: { id: "log-1", entries: [] },
    sent: null,
    kept: new Map(),
    clock: 1_000,
  }
  const hub: HubSide = { store, runner: null }
  const crossed = new Map<number, number>()

  // Turn 1, written before the line opens: more entries than one batch
  // holds, so the hub takes it in several.
  write(runner, undefined, [
    {
      type: "thread.start",
      runner: mac,
      place: { folder: "/home/user/project" },
      provider: "claude",
      model: "model",
      permissionMode: "default",
    },
  ])
  write(runner, "turn-1", [
    { type: "user.message", text: "first" },
    ...turnBody(1, 150, 10),
  ])
  let line = connect(runner, crossed)
  await line.run(runner, hub)
  expect(await store.copy()).toEqual(runner.log)

  // Turn 2 runs live, with outputs so large that a batch is cut by its
  // bytes. Its batches are on the way. A message from the phone waits on
  // the hub, and the hub sends it.
  write(runner, "turn-2", [
    { type: "user.message", text: "second" },
    ...turnBody(2, 4, 400_000),
  ])
  push(runner, line)
  const fromPhone: Command = {
    id: "0b7e9f2a-1c3d-4e5f-9a8b-7c6d5e4f3a2b",
    thread,
    type: "message.send",
    draft: { id: "draft-third", text: "third" },
    how: "auto",
  }
  await store.mailbox({
    type: "store",
    command: fromPhone,
    runner: mac,
    at: 5_000,
  })
  await store.mailbox({ type: "send", command: fromPhone.id })
  line.toRunner({ type: "command", command: fromPhone })

  // The runner takes the command and runs turn 3. The line drops with the
  // batches of turns 2 and 3 and the receipt on the way.
  line.runDown(runner)
  const before = lastSeq(await store.copy())
  line.drop()
  await store.mailbox({ type: "drop", runner: mac })
  expect(lastSeq(await store.copy())).toBe(before)

  // Turn 3 goes on while the line is closed.
  write(runner, "turn-3", third.slice(thirdLive))

  // The runner connects again. The command comes again, and the runner
  // sends the receipt that it kept, with no second turn.
  line = connect(runner, crossed)
  await line.run(runner, hub)

  expect(
    runner.log.entries.filter((e) => e.event.type === "result"),
  ).toHaveLength(3)
  expect(new Set(runner.log.entries.map((e) => e.turn))).toEqual(
    new Set([undefined, "turn-1", "turn-2", "turn-3"]),
  )
  const copy = await store.copy()
  expect(copy).toEqual(runner.log)
  expect(logSchema.safeParse(copy).success).toBe(true)
  expect(
    copy?.entries.filter(
      (e) =>
        e.event.type === "user.message" && e.event.command === fromPhone.id,
    ),
  ).toHaveLength(1)
  expect(await store.held()).toEqual([])
  // An entry crosses once, and once more when a drop lost it.
  expect(Math.max(...crossed.values())).toBeLessThanOrEqual(2)
}

test("a copy follows a log of three turns through a drop and a command from the mailbox", async () => {
  await copyThroughADrop(pureStore())
})

describe("on Postgres", () => {
  let postgres: TestPostgres
  let db: Db

  beforeAll(async () => {
    postgres = await startPostgres()
    await migrate(postgres.url)
    db = createDb(postgres.url)
    // The line server (hub copy issue 03) writes this row at `hello`.
    await db.query(
      "INSERT INTO hub_runners (id, name, version) VALUES ($1, 'Mac', $2)",
      [mac, PROTOCOL_VERSION],
    )
  }, POSTGRES_START_TIMEOUT_MS)

  afterAll(async () => {
    await db?.close()
    await postgres?.stop()
  })

  test("the copy store follows a log of three turns through a drop and a command from the mailbox", async () => {
    await copyThroughADrop(dbStore(db))
  })
})
