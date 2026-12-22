// The tests of the size limit of an entry (protocol issue 08, spec 5.15):
// the cut, the file of its whole string, and the refusal of a long message.
import {
  cutsOf,
  ENTRY_MAX_BYTES,
  eventBytes,
  REFUSAL,
  type Command,
  type Entry,
  type ResultEvent,
  type StoredEventBody,
} from "@jrnxf/agents/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ATTACHMENTS_FOLDER } from "../attachments/store"
import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult } from "../drivers/fake"
import { cutEvent } from "./cut"

const KIB = 1024
const HOUR = 60 * 60 * 1000

const done: ResultEvent = {
  ...stoppedResult,
  status: "success",
  subtype: "success",
}

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/** A runner whose fake driver plays `events` in each turn, then ends it. */
function runnerWith(events: StoredEventBody[]) {
  const folder = mkdtempSync(join(tmpdir(), "runner-cut-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const clock = { now: 1_000_000 }
  const runner: Runner = startRunner({
    folder,
    makeDriver: ({ sink }) =>
      makeFakeDriver({
        sink,
        script: () => ({
          steps: events.map((event) => ({ kind: "event", event })),
          result: done,
        }),
      }),
    keepAwake: { setTurns() {}, stop() {} },
    now: () => clock.now,
  })
  cleanups.push(() => runner.stop())
  return { folder, clock, runner }
}

function create(thread: string, text: string): Command {
  return {
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: "mac-1",
    place: {},
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text },
  }
}

/** The entries of the thread up to the first one of the type `last`. */
async function entriesUntil(
  runner: Runner,
  thread: string,
  last = "result",
): Promise<Entry[]> {
  const follow = runner.follow(thread, null)
  if (follow === null) throw new Error("The runner holds no such thread.")
  const entries: Entry[] = []
  for await (const frame of follow.frames) {
    if (frame.type !== "entry") continue
    entries.push(frame.entry)
    if (frame.entry.event.type === last) break
  }
  follow.close()
  return entries
}

/** A text of `bytes` UTF-8 bytes, with a start and an end that differ. */
function longText(bytes: number): string {
  const lines: string[] = []
  for (let n = 0; lines.join("\n").length < bytes; n += 1) {
    lines.push(`line ${n} of the output`)
  }
  return lines.join("\n").slice(0, bytes)
}

/** A string with no lone surrogate: no cut fell inside a character. */
function wellFormed(text: string): boolean {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
    text,
  )
}

// Bug: the middle of a long output is gone from the log, and no file holds
// it, so the owner can never read the whole output.
test("a long tool output loses its middle for good", async () => {
  const output = longText(300 * KIB)
  const { folder, runner } = runnerWith([
    {
      type: "tool.result",
      step: 1,
      toolUseId: "toolu_1",
      isError: false,
      output,
    },
  ])
  const thread = crypto.randomUUID()
  await runner.ready
  expect(await runner.command(create(thread, "Run it."))).toMatchObject({
    state: "accepted",
  })
  const entries = await entriesUntil(runner, thread)
  const entry = entries.find((one) => one.event.type === "tool.result")
  if (entry === undefined) throw new Error("No tool.result entry.")

  expect(eventBytes(entry.event)).toBeLessThanOrEqual(ENTRY_MAX_BYTES)
  const text = String(entry.event.output)
  expect(text.startsWith(output.slice(0, 1000))).toBe(true)
  expect(text.endsWith(output.slice(-1000))).toBe(true)
  expect(text).toMatch(/\n\[… \d+ KB cut …\]\n/)
  const [cut, ...more] = cutsOf(entry.event)
  expect(more).toEqual([])
  expect(cut).toMatchObject({ path: ["output"], bytes: output.length })
  if (cut?.file == null) throw new Error("The cut has no file.")
  const file = await runner.attachments.open(cut.file)
  expect(await file?.file.text()).toBe(output)
  expect(file?.row.name).toBe("tool.result-output.txt")
  expect(existsSync(join(folder, ATTACHMENTS_FOLDER, cut.file))).toBe(true)
})

// Bug: the first cut keeps 56 KiB of the first string, and the event, with
// a second long string, stays over the limit.
test("an event with two long strings stays over the limit", () => {
  const first = longText(60 * KIB)
  const second = `${longText(60 * KIB)}!`
  const event = {
    type: "tool.input",
    step: 1,
    toolName: "Write",
    toolUseId: "toolu_1",
    input: {
      file_path: "/home/user/a.txt",
      content: second,
      old: first,
      // A third string over 1 KiB, which the two cuts leave whole.
      note: longText(2 * KIB),
    },
  }

  const { event: fitted, parts } = cutEvent(event)

  expect(eventBytes(fitted)).toBeLessThanOrEqual(ENTRY_MAX_BYTES)
  expect(cutsOf(fitted)).toEqual([
    { path: ["input", "content"], bytes: second.length, file: null },
    { path: ["input", "old"], bytes: first.length, file: null },
  ])
  expect(parts.map((part) => part.whole)).toEqual([second, first])
})

// Bug: a cut falls inside a character: the entry holds a lone surrogate,
// or the JSON of the entry does not parse.
test("a cut splits a character in two", () => {
  // A start and an end of 0 to 9 bytes move each cut to another place in
  // a character.
  for (let shift = 0; shift < 10; shift += 1) {
    const pad = "a".repeat(shift)
    const emoji = `${pad}${"😀".repeat(20 * KIB)}${pad}`
    const mixed = `${pad}${"é中😀".repeat(7 * KIB)}${pad}`
    const event = {
      type: "tool.input",
      step: 1,
      toolName: "Write",
      toolUseId: "toolu_1",
      input: { emoji, mixed },
    }

    const { event: fitted } = cutEvent(event)

    const parsed = JSON.parse(JSON.stringify(fitted)) as typeof event
    expect(eventBytes(parsed)).toBeLessThanOrEqual(ENTRY_MAX_BYTES)
    expect(cutsOf(parsed)).toHaveLength(2)
    expect(wellFormed(parsed.input.emoji)).toBe(true)
    expect(wellFormed(parsed.input.mixed)).toBe(true)
  }
})

// Bug: no row holds the file of a cut entry, so the sweep removes it after
// 24h; or a delete keeps it for good.
test("the sweep removes the file of a cut entry", async () => {
  const { folder, clock, runner } = runnerWith([
    {
      type: "step.end",
      step: 1,
      kind: "text",
      status: "done",
      durationMs: 1,
      text: longText(100 * KIB),
    },
  ])
  const thread = crypto.randomUUID()
  await runner.ready
  await runner.command(create(thread, "Write it."))
  const entries = await entriesUntil(runner, thread)
  const file = entries.flatMap((entry) => cutsOf(entry.event))[0]?.file
  if (file == null) throw new Error("No cut file.")
  const stored = () => existsSync(join(folder, ATTACHMENTS_FOLDER, file))

  clock.now += 25 * HOUR
  await runner.attachments.sweep(clock.now)
  expect(stored()).toBe(true)

  await runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "thread.delete",
  })
  await runner.attachments.sweep(clock.now)
  expect(stored()).toBe(false)
})

// Bug: a message of the owner over the limit goes into the log, and the
// runner cuts the words of the owner.
test("a long message of the owner is cut", async () => {
  const { runner } = runnerWith([])
  const thread = crypto.randomUUID()
  await runner.ready
  const long = "x".repeat(70 * KIB)
  const refused = {
    state: "refused",
    reason: { code: REFUSAL.messageTooLarge },
  }

  expect(await runner.command(create(thread, long))).toMatchObject(refused)
  expect(runner.threads().some((one) => one.id === thread)).toBe(false)

  await runner.command(create(thread, "Start."))
  await entriesUntil(runner, thread)
  expect(
    await runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "message.send",
      draft: { id: crypto.randomUUID(), text: long },
      how: "auto",
    }),
  ).toMatchObject(refused)
  // A later command writes the next entry: no entry of the refused one is
  // before it.
  await runner.command({
    id: crypto.randomUUID(),
    thread,
    type: "thread.update",
    title: "Later",
  })
  const entries = await entriesUntil(runner, thread, "thread.update")
  expect(
    entries.filter((entry) => entry.event.type === "user.message"),
  ).toHaveLength(1)
})
