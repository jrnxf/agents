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
  raiseSeen,
  takeSeen,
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
      line.toRunner({
        type: "welcome",
        version: PROTOCOL_VERSION,
        hub: "hub-1",
      })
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

// --- The seen mark (spec 5.16, and 5.24 item 4) --------------------------------
//
// Bug: the owner reads a thread on the phone while the line of the Mac is
// down, and the Mac shows it as new for good. Or a late `seen` frame moves a
// mark back, and a read thread shows as new again. Or the copy of the hub
// lags the log, and the hub cuts a mark of the runner down to its copy.
//
// Each side limits only a write of its own devices, by its own last entry
// (`raiseSeen`). A mark from the other side of the line was limited there
// already, so a side takes it as it is (`takeSeen`). A side sends `seen`
// when its own devices raise its mark. After a connect, the `index` carries
// `seenSeq`, and the hub sends `seen` when its mark is larger. Frames cross
// as JSON text and each side checks them with its schema. The runner side
// of the socket is hub copy issues 03 to 05.

/** The last `seq` of the log of the thread on the runner. */
const SEEN_LAST = 40

/** The mark of one side, and the last `seq` that this side holds. */
type SeenSide = { mark: number; last: number }

class SeenLine {
  open = true
  up: string[] = []
  down: string[] = []

  toHub(frame: RunnerFrame): void {
    if (this.open) this.up.push(JSON.stringify(frame))
  }

  toRunner(frame: HubFrame): void {
    if (this.open) this.down.push(JSON.stringify(frame))
  }

  drop(): void {
    this.open = false
    this.up = []
    this.down = []
  }
}

/**
 * A device of one side raises the mark of that side, limited by the last
 * entry that this side holds. The mark that the device asked for, after
 * that limit, is the mark that both sides must reach.
 */
function seeOn(
  side: SeenSide,
  seq: number,
  send: (frame: { type: "seen"; thread: string; seq: number }) => void,
): number {
  const next = raiseSeen(side.mark, seq, side.last)
  if (next !== side.mark) {
    side.mark = next
    send({ type: "seen", thread, seq: next })
  }
  return Math.min(seq, side.last)
}

function connectSeen(runner: SeenSide): SeenLine {
  const line = new SeenLine()
  line.toHub({
    type: "index",
    threads: [
      {
        thread,
        log: "log-1",
        seq: runner.last,
        summary: { ...summary(runner.last), seenSeq: runner.mark },
      },
    ],
  })
  return line
}

function hubSees(hub: SeenSide, line: SeenLine, frame: RunnerFrame): void {
  if (frame.type === "seen") {
    hub.mark = takeSeen(hub.mark, frame.seq)
    return
  }
  if (frame.type !== "index") return
  for (const item of frame.threads) {
    const theirs = item.summary.seenSeq ?? 0
    hub.mark = takeSeen(hub.mark, theirs)
    if (hub.mark > theirs)
      line.toRunner({ type: "seen", thread, seq: hub.mark })
  }
}

function runnerSees(runner: SeenSide, frame: HubFrame): void {
  if (frame.type === "seen") runner.mark = takeSeen(runner.mark, frame.seq)
}

/** A small seeded random source, so a failure names its seed. */
function randomOf(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

/**
 * Gives one frame on the way, picked at random from either queue, so the
 * frames come in any order. A frame may come a second time.
 */
function deliverOne(
  line: SeenLine,
  runner: SeenSide,
  hub: SeenSide,
  random: () => number,
): boolean {
  const queues = [line.up, line.down].filter((queue) => queue.length > 0)
  const queue = queues[Math.floor(random() * queues.length)]
  if (queue === undefined) return false
  const [text] = queue.splice(Math.floor(random() * queue.length), 1)
  if (text === undefined) return false
  if (random() < 0.2) queue.push(text)
  if (queue === line.up) {
    hubSees(hub, line, runnerFrameSchema.parse(JSON.parse(text)))
  } else {
    runnerSees(runner, hubFrameSchema.parse(JSON.parse(text)))
  }
  return true
}

function deliverAll(
  line: SeenLine,
  runner: SeenSide,
  hub: SeenSide,
  random: () => number,
): void {
  while (deliverOne(line, runner, hub, random));
}

test("a seen mark from the phone is lost when the line drops", () => {
  // The phone reads to 30 on the hub while the line is down. The Mac reads
  // to 20 and sends a frame that is lost. The connect brings both to 30.
  const runner: SeenSide = { mark: 0, last: SEEN_LAST }
  const hub: SeenSide = { mark: 0, last: SEEN_LAST }
  let line = connectSeen(runner)
  const once = randomOf(1)
  deliverAll(line, runner, hub, once)
  line.drop()
  seeOn(hub, 30, (frame) => line.toRunner(frame))
  seeOn(runner, 20, (frame) => line.toHub(frame))
  line = connectSeen(runner)
  deliverAll(line, runner, hub, once)
  expect([runner.mark, hub.mark]).toEqual([30, 30])

  // The copy of the hub lags: it holds entries to 25. The Mac reads to 38.
  // The hub keeps 38, though its copy ends at 25.
  const lagging: SeenSide = { mark: 0, last: 25 }
  const mac: SeenSide = { mark: 0, last: SEEN_LAST }
  line = connectSeen(mac)
  seeOn(mac, 38, (frame) => line.toHub(frame))
  deliverAll(line, mac, lagging, once)
  expect([mac.mark, lagging.mark]).toEqual([38, 38])

  // Each side raises its mark many times, with drops, repeats, any order
  // and a copy of the hub that lags and then catches up. Both sides end
  // with the larger mark, and a mark never goes back.
  for (let seed = 1; seed <= 300; seed++) {
    const random = randomOf(seed)
    const runner: SeenSide = { mark: 0, last: SEEN_LAST }
    const phone: SeenSide = {
      mark: 0,
      last: Math.floor(random() * (SEEN_LAST + 1)),
    }
    let wire = connectSeen(runner)
    let highest = 0
    for (let step = 0; step < 40; step++) {
      const before = [runner.mark, phone.mark]
      const roll = random()
      // A mark past the log of a side is lowered to its last entry.
      const seq = Math.floor(random() * (SEEN_LAST + 10))
      if (roll < 0.2) {
        const wanted = seeOn(runner, seq, (frame) => wire.toHub(frame))
        highest = Math.max(highest, wanted)
      } else if (roll < 0.4) {
        const wanted = seeOn(phone, seq, (frame) => wire.toRunner(frame))
        highest = Math.max(highest, wanted)
      } else if (roll < 0.45) {
        // The copy of the hub catches up by some entries.
        phone.last = Math.min(SEEN_LAST, phone.last + 5)
      } else if (roll < 0.55) {
        wire.drop()
      } else if (roll < 0.65 && !wire.open) {
        wire = connectSeen(runner)
      } else {
        deliverOne(wire, runner, phone, random)
      }
      expect(runner.mark).toBeGreaterThanOrEqual(before[0] ?? 0)
      expect(phone.mark).toBeGreaterThanOrEqual(before[1] ?? 0)
    }
    if (!wire.open) wire = connectSeen(runner)
    deliverAll(wire, runner, phone, random)
    expect({ seed, runner: runner.mark, phone: phone.mark }).toEqual({
      seed,
      runner: highest,
      phone: highest,
    })
  }
})
