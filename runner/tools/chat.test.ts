// chat.show on a real runner core and a real tool server, with the fake
// driver (runner spec 5.10, issue 11). Each test speaks HTTP to the `chat`
// path as Claude Code does, with the id of the call in `_meta`.
import { afterEach, expect, mock, test } from "bun:test"
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import * as fsPromises from "node:fs/promises"
import * as os from "node:os"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"

import { FILES_FOLDER, THREADS_FOLDER } from "../attachments/copies"
import { attachmentLimits, MIB } from "../attachments/limits"
import { ATTACHMENTS_FOLDER } from "../attachments/store"
import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult, type FakeDriver } from "../drivers/fake"
import { makeTokenRegistry } from "../mcp/registry"
import { startToolServer, type ToolServer } from "../mcp/server"
import { NO_FOLDER, NOT_A_FILE, OUTSIDE } from "./chat"
import { threadTools, toolInstructions } from "./index"

import type { ChatShowEvent, Command } from "@jrnxf/agents/chat/protocol"

import type { ProcessTable } from "../thread/process"

const processes: ProcessTable = {
  startedAt: async () => null,
  bootedAt: async () => 0,
  end: async () => {},
}

const HOUR = 60 * 60 * 1000

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function tempFolder(prefix: string): string {
  const folder = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

type Setup = {
  /** The data folder of the runner. */
  data: string
  runner: Runner
  server: ToolServer
  clock: { t: number }
  tokens: Map<string, string>
  drivers: Map<string, FakeDriver>
}

function setup(): Setup {
  const data = tempFolder("chat-show-data-")
  const clock = { t: 1_767_225_600_000 }
  const registry = makeTokenRegistry()
  const server = startToolServer({
    registry,
    tools: threadTools,
    instructions: toolInstructions,
    log() {},
  })
  const tokens = new Map<string, string>()
  const drivers = new Map<string, FakeDriver>()
  const runner = startRunner({
    folder: data,
    processes,
    now: () => clock.t,
    sweepMs: 0,
    keepAwake: { setTurns() {}, stop() {} },
    onDeleted: (thread) => registry.revoke(thread),
    makeDriver({ thread, sink }) {
      tokens.set(thread, server.access(thread).token)
      const fake = makeFakeDriver({
        sink,
        script: () => ({
          steps: [{ kind: "hold" }],
          result: { ...stoppedResult, status: "success", subtype: "success" },
        }),
      })
      drivers.set(thread, fake)
      return fake
    },
  })
  server.bind(runner)
  cleanups.push(async () => {
    await server.stop()
    await runner.stop()
  })
  return { data, runner, server, clock, tokens, drivers }
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 3_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

/** A thread of the owner in `folder`, whose first turn stands still. */
async function threadIn(s: Setup, folder: string): Promise<string> {
  const thread = crypto.randomUUID()
  const command: Command = {
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: s.runner.id,
    place: { folder },
    provider: "fake",
    model: "",
    permissionMode: "plan",
    message: { id: crypto.randomUUID(), text: "Show me the page." },
  }
  expect((await s.runner.command(command)).state).toBe("accepted")
  await waitFor(() => s.runner.caller(thread) !== null, "the turn runs")
  return thread
}

function post(s: Setup, thread: string, body: unknown) {
  return fetch(`${s.server.url}/mcp/chat`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${s.tokens.get(thread) ?? ""}`,
    },
    body: JSON.stringify(body),
  })
}

/** Calls `show` as `thread`. Gives the text of the answer and its kind. */
async function show(
  s: Setup,
  thread: string,
  args: Record<string, unknown>,
  toolUseId = `toolu_${crypto.randomUUID()}`,
): Promise<{ error: string | null; value: unknown }> {
  const response = await post(s, thread, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "show",
      arguments: args,
      _meta: { "claudecode/toolUseId": toolUseId },
    },
  })
  expect(response.status).toBe(200)
  const { result } = (await response.json()) as {
    result: { isError?: boolean; content?: { text: string }[] }
  }
  const text = result.content?.[0]?.text ?? ""
  return result.isError === true
    ? { error: text, value: null }
    : { error: null, value: JSON.parse(text) as unknown }
}

function shown(s: Setup, thread: string): ChatShowEvent[] {
  return (s.runner.log(thread) ?? []).flatMap((entry) =>
    entry.event.type === "chat.show" ? [entry.event as ChatShowEvent] : [],
  )
}

function hashOf(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex")
}

test("the agent shows a file from outside its folder through a link", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  const away = tempFolder("chat-show-away-")
  const page = "<!doctype html><title>Notes</title><p>The plan.</p>"
  writeFileSync(join(place, "notes.html"), page)
  const secret = "the private key"
  writeFileSync(join(away, "id_ed25519"), secret)
  symlinkSync(join(away, "id_ed25519"), join(place, "key"))
  symlinkSync(away, join(place, "keys"))
  const thread = await threadIn(s, place)

  const toolUseId = "toolu_show_1"
  expect(
    await show(
      s,
      thread,
      { path: "notes.html", caption: "The plan" },
      toolUseId,
    ),
  ).toEqual({ error: null, value: "Shown to the owner: notes.html" })
  const [event, ...more] = shown(s, thread)
  expect(more).toEqual([])
  expect(event).toEqual({
    type: "chat.show",
    toolUseId,
    file: {
      id: hashOf(page),
      name: "notes.html",
      kind: "file",
      bytes: page.length,
    },
    caption: "The plan",
  })
  // `GET /v1/attachments/:id` reads this.
  const opened = await s.runner.attachments.open(hashOf(page))
  expect(await opened?.file.text()).toBe(page)

  // A link to a file, a link to a folder, `../` and an absolute path.
  for (const path of [
    "key",
    "keys/id_ed25519",
    `../${away.split("/").at(-1) ?? ""}/id_ed25519`,
    join(away, "id_ed25519"),
  ]) {
    expect(await show(s, thread, { path })).toEqual({
      error: OUTSIDE,
      value: null,
    })
  }
  expect(shown(s, thread)).toHaveLength(1)
  expect(await s.runner.attachments.open(hashOf(secret))).toBeNull()
  expect(existsSync(join(s.data, ATTACHMENTS_FOLDER, hashOf(secret)))).toBe(
    false,
  )

  // The gate of a live turn: after the turn, the call gets no tool.
  s.drivers.get(thread)?.release()
  await waitFor(() => s.runner.caller(thread) === null, "the turn ends")
  const after = await post(s, thread, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "show", arguments: { path: "notes.html" } },
  })
  expect(after.status).toBe(401)
  expect(shown(s, thread)).toHaveLength(1)
})

// A hard link names a file of another folder with no link to follow, and the
// open of a FIFO would wait for a writer forever.
test("the agent shows a hard link or a FIFO of its folder", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  const away = tempFolder("chat-show-away-")
  const secret = "the private key"
  writeFileSync(join(away, "id_ed25519"), secret)
  linkSync(join(away, "id_ed25519"), join(place, "key"))
  expect(Bun.spawnSync(["mkfifo", join(place, "pipe")]).exitCode).toBe(0)
  mkdirSync(join(place, "folder"))
  writeFileSync(join(place, "empty.txt"), "")
  symlinkSync(join(place, "loop"), join(place, "loop"))
  const thread = await threadIn(s, place)

  expect((await show(s, thread, { path: "key" })).error).toContain("hard link")
  for (const path of ["pipe", "folder", "."]) {
    expect((await show(s, thread, { path })).error).toBe(NOT_A_FILE)
  }
  expect((await show(s, thread, { path: "empty.txt" })).error).toBe(
    "empty.txt is empty, so it has nothing to show.",
  )
  expect((await show(s, thread, { path: "loop" })).error).toContain(
    "loop of links",
  )
  expect(shown(s, thread)).toEqual([])
  expect(await s.runner.attachments.open(hashOf(secret))).toBeNull()
})

// Bug: `O_NOFOLLOW` checks only the last part of a path. A folder of the
// path swapped for a link after the check made the open read a file
// outside. Here each `realpath` of the path sees the real folder, and each
// other call sees the link, as a race that the agent wins each time.
test("the agent swaps a folder for a link during show, and the owner's private key is stored", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  const away = tempFolder("chat-show-away-")
  const secret = "the private key"
  writeFileSync(join(away, "id_ed25519"), secret)
  const dir = join(place, "out")
  mkdirSync(dir)
  writeFileSync(join(dir, "id_ed25519"), "a file of the thread")
  const thread = await threadIn(s, place)

  const real = { ...fsPromises }
  const swap = (link: boolean) => {
    if (link) {
      renameSync(dir, `${dir}.real`)
      symlinkSync(away, dir)
    } else {
      unlinkSync(dir)
      renameSync(`${dir}.real`, dir)
    }
  }
  swap(true)
  mock.module("node:fs/promises", () => ({
    ...real,
    async realpath(path: string) {
      if (!path.includes(`${sep}out${sep}`)) return real.realpath(path)
      swap(false)
      try {
        return await real.realpath(path)
      } finally {
        swap(true)
      }
    },
  }))
  try {
    expect(await show(s, thread, { path: "out/id_ed25519" })).toEqual({
      error: OUTSIDE,
      value: null,
    })
  } finally {
    mock.module("node:fs/promises", () => real)
  }
  expect(shown(s, thread)).toEqual([])
  expect(await s.runner.attachments.open(hashOf(secret))).toBeNull()
})

// Runner spec 5.9: the agent can write in `threads/<thread>/files`. A link
// there must not make its target a folder of the thread.
test("a link in place of the files folder does not widen the roots", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  const away = tempFolder("chat-show-away-")
  writeFileSync(join(away, "id_ed25519"), "the private key")
  const thread = await threadIn(s, place)
  const files = join(s.data, THREADS_FOLDER, thread, FILES_FOLDER)
  mkdirSync(files, { recursive: true })
  writeFileSync(join(files, "copy.txt"), "a copy")

  expect(await show(s, thread, { path: join(files, "copy.txt") })).toEqual({
    error: null,
    value: "Shown to the owner: copy.txt",
  })

  rmSync(files, { recursive: true })
  symlinkSync(away, files)
  expect(await show(s, thread, { path: join(files, "id_ed25519") })).toEqual({
    error: OUTSIDE,
    value: null,
  })
  expect(shown(s, thread)).toHaveLength(1)
})

// Bug: the total was read before each put, so shows at the same time each
// passed it. Three files of 34 MiB pass 100 MiB, so one must be refused.
test("parallel shows store more than the total of a thread", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  const size = 34 * MIB
  expect(3 * size).toBeGreaterThan(attachmentLimits.chatFileBytes)
  for (const n of [1, 2, 3]) {
    writeFileSync(join(place, `part-${n}.bin`), Buffer.alloc(size, n))
  }
  const thread = await threadIn(s, place)

  const answers = await Promise.all(
    [1, 2, 3].map((n) => show(s, thread, { path: `part-${n}.bin` })),
  )
  const refused = answers.flatMap((answer) =>
    answer.error === null ? [] : [answer.error],
  )
  expect(refused).toHaveLength(1)
  expect(refused[0]).toContain("100 MiB in all")
  const total = shown(s, thread).reduce((sum, e) => sum + e.file.bytes, 0)
  expect(total).toBe(2 * size)
})

// Bug: only `/` and the home folder itself were refused, so a place at
// `/Users` (or `/private` on macOS) showed any file of the Mac.
test("a place that holds the home folder shows a file of the owner", async () => {
  const s = setup()
  const parent = tempFolder("chat-show-parent-")
  const home = join(parent, "owner")
  mkdirSync(home)
  writeFileSync(join(parent, "hosts"), "a file of the Mac")
  const realOs = { ...os }
  mock.module("node:os", () => ({ ...realOs, homedir: () => home }))
  try {
    const thread = await threadIn(s, parent)
    expect(await show(s, thread, { path: "hosts" })).toEqual({
      error: NO_FOLDER,
      value: null,
    })
    expect(shown(s, thread)).toEqual([])
  } finally {
    mock.module("node:os", () => realOs)
  }
})

test("a shown file is removed by the sweep while the thread still names it", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  writeFileSync(join(place, "chart.svg"), "<svg/>")
  const thread = await threadIn(s, place)
  expect((await show(s, thread, { path: "chart.svg" })).error).toBeNull()
  const id = hashOf("<svg/>")
  const stored = () => existsSync(join(s.data, ATTACHMENTS_FOLDER, id))

  s.clock.t += 25 * HOUR
  await s.runner.attachments.sweep(s.clock.t)
  expect(stored()).toBe(true)

  // A delete of the thread lets the file go.
  expect(
    await s.runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "thread.delete",
    }),
  ).toMatchObject({ state: "accepted" })
  await s.runner.attachments.sweep(s.clock.t)
  expect(stored()).toBe(false)
})
