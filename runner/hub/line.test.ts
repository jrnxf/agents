// The paths of the line client of `line.ts` when the hub refuses a
// `welcome` or `GET /v1/info` names no hub, and when a pairing, a leave or
// a wake comes during a read, a probe or a try. The bugs: a pairing in the
// read of `hub.json` opens a line with the credential of before, a runner
// that left a hub still asks it for its id, a stopped line keeps its wake
// timer, a wake during `GET /v1/info` doubles the next wait, and a read of
// before that finds no hub stops the wake timer of a new pairing.
//
// A fake socket, a fake hub pairing with the rules of `pairing.ts`, and a
// fake clock whose timers fire only when a test moves it.
import { PROTOCOL_VERSION, REFUSAL } from "@jrnxf/agents/chat/protocol"
import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeAttachmentStore } from "../attachments/store"
import { openStore } from "../store/store"
import {
  openHubLine,
  type Connect,
  type LineCore,
  type LineSocketEvents,
} from "./line"

import type { Timers } from "./liveness"
import type { HubPairing, PairedFile } from "./pairing"

type Pending = { at: number; run: () => void; every: number | null }

function fakeClock() {
  let mono = 0
  let wall = Date.UTC(2026, 0, 1)
  let id = 0
  const pending = new Map<number, Pending>()
  const add = (run: () => void, ms: number, every: number | null) => {
    id++
    pending.set(id, { at: mono + ms, run, every })
    return id
  }
  const timers: Timers = {
    now: () => wall,
    setTimeout: (run, ms) => add(run, ms, null),
    clearTimeout: (handle) => pending.delete(handle as number),
    setInterval: (run, ms) => add(run, ms, ms),
    clearInterval: (handle) => pending.delete(handle as number),
    // Full jitter with a random of almost 1: each wait is just under its cap.
    random: () => 1 - 1e-6,
  }
  return {
    timers,
    mono: () => mono,
    /** The timers that the line holds. */
    pending: () => pending.size,
    async advance(ms: number) {
      const end = mono + ms
      while (true) {
        let first: [number, Pending] | null = null
        for (const entry of pending) {
          if (
            entry[1].at <= end &&
            (first === null || entry[1].at < first[1].at)
          ) {
            first = entry
          }
        }
        if (first === null) break
        const [key, timer] = first
        wall += timer.at - mono
        mono = timer.at
        if (timer.every === null) pending.delete(key)
        else timer.at += timer.every
        timer.run()
        await settle()
      }
      wall += end - mono
      mono = end
      await settle()
    },
    /** The Mac sleeps: the wall clock moves, and no timer fires. */
    sleep(ms: number) {
      wall += ms
    },
  }
}

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done))
}

type FakeSocket = {
  on: LineSocketEvents
  at: number
  authorization: string
  closed: number | null
}

const PAIRED: PairedFile = {
  url: "https://hub.example.com",
  hub: { id: "hub-1", name: "Hub" },
  credentialId: "credential-1",
  credential: "agr_test",
  pairedAt: 0,
}

/**
 * A hub pairing with the rules of `pairing.ts`: a read gives the file as it
 * was when the read began, and a refusal of a credential that the file no
 * longer holds changes nothing.
 */
function fakePairing(
  input: { refuseFails?: boolean; info?: string | null } = {},
) {
  /** The hub id that `GET /v1/info` of the URL names. */
  let info = input.info === undefined ? PAIRED.hub.id : input.info
  let paired: PairedFile | null = PAIRED
  let refusedCode: string | null = null
  const refused: string[] = []
  const askedIds: string[] = []
  /** Each read waits for the next gate in the list, while one is left. */
  const gates: Promise<void>[] = []
  /** Each `GET /v1/info` waits for the next gate in this list, in the same way. */
  const infoGates: Promise<void>[] = []
  const pairing: HubPairing = {
    state: async () => {
      if (paired !== null) {
        return {
          state: "paired",
          url: paired.url,
          hub: paired.hub,
          line: false,
        }
      }
      return refusedCode === null
        ? { state: "none" }
        : { state: "refused", url: PAIRED.url, code: refusedCode }
    },
    pair: async () => {
      paired = { ...PAIRED, credential: "agr_new" }
      refusedCode = null
      return pairing.state()
    },
    leave: async () => {
      paired = null
      refusedCode = null
      return { state: "none" }
    },
    line: async () => {
      const file = paired
      await gates.shift()
      return file
    },
    refuse: async (code, credential) => {
      if (paired === null || paired.credential !== credential) {
        return pairing.state()
      }
      refused.push(code)
      // The write and the delete of `hub.json` both failed, and the pairing
      // kept no record of the refusal: the file still holds the credential.
      if (input.refuseFails === true) throw new Error("EPERM: hub.json")
      refusedCode = code
      paired = null
      return pairing.state()
    },
    hubIdAt: async (url) => {
      askedIds.push(url)
      await infoGates.shift()
      return info
    },
  }
  const setInfo = (id: string | null) => {
    info = id
  }
  return { pairing, refused, askedIds, gates, infoGates, setInfo }
}

const core: LineCore = {
  id: "runner-1",
  command: () => Promise.reject(new Error("no command in this test")),
  state: () => null,
  follow: () => null,
  threads: () => [],
  markSeen: () => null,
  watch: () => () => {},
  logAfter: () => null,
}

function startLine(
  input: {
    probe?: () => Promise<number | null>
    gates?: Promise<void>[]
    infoGates?: Promise<void>[]
    refuseFails?: boolean
    info?: string | null
  } = {},
) {
  const clock = fakeClock()
  const sockets: FakeSocket[] = []
  const connect: Connect = (_url, authorization, on) => {
    const socket: FakeSocket = {
      on,
      at: clock.mono(),
      authorization,
      closed: null,
    }
    sockets.push(socket)
    return {
      send: () => {},
      close: (code) => {
        socket.closed = code
      },
      terminate: () => {},
    }
  }
  const fake = fakePairing({
    refuseFails: input.refuseFails,
    info: input.info,
  })
  fake.gates.push(...(input.gates ?? []))
  fake.infoGates.push(...(input.infoGates ?? []))
  const line = openHubLine({
    core,
    pairing: fake.pairing,
    name: "Mac",
    folder: import.meta.dir,
    connect,
    probe: input.probe ?? (async () => null),
    timers: clock.timers,
    log: () => {},
  })
  line.start()
  return { line, clock, sockets, ...fake }
}

function last(sockets: FakeSocket[]): FakeSocket {
  const socket = sockets.at(-1)
  if (socket === undefined) throw new Error("The line opened no socket.")
  return socket
}

async function answer(socket: FakeSocket, frame: Record<string, unknown>) {
  socket.on.open()
  socket.on.message(JSON.stringify(frame))
  await settle()
}

test("a pairing during the read of hub.json opens a line with the credential of before", async () => {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const { line, sockets } = startLine({
    gates: [first.promise, second.promise],
  })
  await settle()
  // The read of the start holds. The owner pairs again, and the line reads
  // the new file.
  await line.pair({ url: PAIRED.url, code: "123456" })
  // The read of before ends first, with the file of before.
  first.resolve()
  await settle()
  second.resolve()
  await settle()
  expect(sockets.map((socket) => socket.authorization)).toEqual([
    "Bearer agr_new",
  ])
  await line.stop()
})

test("a runner that left a hub asks it for its id after a late 401", async () => {
  const probe = Promise.withResolvers<number | null>()
  const { line, sockets, askedIds, refused } = startLine({
    probe: () => probe.promise,
  })
  await settle()
  // The ask of `GET /v1/info` before the first connect.
  const asked = askedIds.length
  // The upgrade fails, and its probe holds open.
  last(sockets).on.close(1006, false)
  await settle()
  await line.leave()
  probe.resolve(401)
  await settle()
  expect(askedIds).toHaveLength(asked)
  expect(refused).toEqual([])
  expect(await line.state()).toEqual({ state: "none" })
  await line.stop()
})

test("a line that a newer line replaced keeps its wake timer", async () => {
  const { line, clock, sockets } = startLine()
  await settle()
  await answer(last(sockets), {
    type: "welcome",
    version: PROTOCOL_VERSION,
    hub: "hub-1",
  })
  last(sockets).on.close(4409, true)
  await settle()
  expect(clock.pending()).toBe(0)
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  expect(sockets).toHaveLength(1)
  await line.stop()
})

test("a line that a welcome stopped connects again after a wake", async () => {
  const cases = [
    // A hub older than the hub id: the pairing and its credential stay.
    {
      frame: { type: "welcome", version: PROTOCOL_VERSION },
      refused: [],
      state: { state: "refused", url: PAIRED.url, code: "version_hub" },
    },
    // A version that this runner does not speak: the pairing stays.
    {
      frame: { type: "welcome", version: 0, hub: "hub-1" },
      refused: [],
      state: { state: "refused", url: PAIRED.url, code: "version_hub" },
    },
    // Another hub: the refusal drops the credential.
    {
      frame: { type: "welcome", version: PROTOCOL_VERSION, hub: "hub-2" },
      refused: ["hub_mismatch"],
      state: { state: "refused", url: PAIRED.url, code: "hub_mismatch" },
    },
    // A hub id of another type is another hub too, and the id comes before
    // the version (sign-in spec 5.8).
    {
      frame: { type: "welcome", version: 0, hub: 42 },
      refused: ["hub_mismatch"],
      state: { state: "refused", url: PAIRED.url, code: "hub_mismatch" },
    },
  ] as const
  for (const each of cases) {
    const { line, clock, sockets, refused, pairing } = startLine()
    await settle()
    await answer(last(sockets), each.frame)
    expect(last(sockets).closed).toBe(1000)
    expect(refused).toEqual([...each.refused])
    expect(await line.state()).toEqual(each.state)
    if (each.refused.length === 0) {
      expect(await pairing.line()).toEqual(PAIRED)
    }
    // The stop holds no timer, so a wake opens nothing.
    expect(clock.pending()).toBe(0)
    clock.sleep(10 * 60_000)
    await clock.advance(5_000)
    await clock.advance(120_000)
    expect(sockets).toHaveLength(1)
    await line.stop()
  }
})

test("a foreign server with a bad version keeps the credential", async () => {
  // Sign-in spec 5.8: the hub id before the version. The server got the
  // credential with the upgrade, so the refusal must drop it.
  const { line, sockets, refused, pairing } = startLine()
  await settle()
  await answer(last(sockets), { type: "welcome", version: 0, hub: "hub-2" })
  expect(last(sockets).closed).toBe(1000)
  expect(refused).toEqual(["hub_mismatch"])
  expect(await pairing.line()).toBeNull()
  expect(await line.state()).toEqual({
    state: "refused",
    url: PAIRED.url,
    code: "hub_mismatch",
  })
  await line.stop()
})

test("a foreign hub id whose refusal hub.json could not keep leaves the line paired", async () => {
  // A hub id of another type is another hub too, whatever the version.
  for (const frame of [
    { type: "welcome", version: PROTOCOL_VERSION, hub: "hub-2" },
    { type: "welcome", version: 0, hub: 42 },
  ]) {
    const { line, clock, sockets, pairing } = startLine({ refuseFails: true })
    await settle()
    await answer(last(sockets), frame)
    expect(last(sockets).closed).toBe(1000)
    // The file still holds the credential, but the line stops all the same.
    expect(await pairing.line()).toEqual(PAIRED)
    expect(await line.state()).toEqual({
      state: "refused",
      url: PAIRED.url,
      code: "hub_mismatch",
    })
    expect(clock.pending()).toBe(0)
    clock.sleep(10 * 60_000)
    await clock.advance(5_000)
    await clock.advance(120_000)
    expect(sockets).toHaveLength(1)
    // A new pairing clears the halt.
    await line.pair({ url: PAIRED.url, code: "123456" })
    await settle()
    expect(sockets.map((socket) => socket.authorization)).toEqual([
      "Bearer agr_test",
      "Bearer agr_new",
    ])
    await line.stop()
  }
})

test("a restart sends the credential that hub.json could not drop to the foreign server again", async () => {
  // A start of the runner: the file still holds the credential after a
  // refusal that it could not record, and the URL names another hub.
  const { line, clock, sockets, refused } = startLine({
    refuseFails: true,
    info: "hub-2",
  })
  await settle()
  expect(sockets).toHaveLength(0)
  expect(refused).toEqual(["hub_mismatch"])
  expect(await line.state()).toEqual({
    state: "refused",
    url: PAIRED.url,
    code: "hub_mismatch",
  })
  expect(clock.pending()).toBe(0)
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  await clock.advance(120_000)
  expect(sockets).toHaveLength(0)
  await line.stop()
})

test("a URL that names no hub gets the credential with each try", async () => {
  // No answer, a redirect, or a server that is not a hub.
  const { line, clock, sockets, askedIds, refused, setInfo } = startLine({
    info: null,
  })
  await settle()
  expect(sockets).toHaveLength(0)
  expect(askedIds).toHaveLength(1)
  // The backoff of the line: 999ms, then 1999ms, with no connect.
  await clock.advance(999)
  expect(askedIds).toHaveLength(2)
  await clock.advance(1_999)
  expect(askedIds).toHaveLength(3)
  expect(sockets).toHaveLength(0)
  expect(refused).toEqual([])
  // The hub answers again: the line connects at the next try.
  setInfo(PAIRED.hub.id)
  await clock.advance(3_999)
  expect(sockets.map((socket) => socket.authorization)).toEqual([
    "Bearer agr_test",
  ])
  await line.stop()
})

test("a 401 from another hub whose refusal hub.json could not keep leaves the line paired", async () => {
  const { line, clock, sockets, askedIds, refused, setInfo } = startLine({
    refuseFails: true,
    probe: async () => 401,
  })
  await settle()
  // `GET /v1/info` named the hub, so the line connected.
  expect(sockets).toHaveLength(1)
  // DNS changed between that request and the upgrade: the other server
  // answers 401, and now names its own id.
  setInfo("hub-2")
  last(sockets).on.close(1006, false)
  await settle()
  expect(refused).toEqual(["hub_mismatch"])
  expect(await line.state()).toEqual({
    state: "refused",
    url: PAIRED.url,
    code: "hub_mismatch",
  })
  expect(clock.pending()).toBe(0)
  const asked = askedIds.length
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  await clock.advance(120_000)
  expect(sockets).toHaveLength(1)
  // No later try asks the URL again.
  expect(askedIds).toHaveLength(asked)
  await line.stop()
})

test("a wake during GET /v1/info asks it again and doubles the next wait", async () => {
  // The bug: no socket is open while the line asks the URL for its id, so a
  // wake in that wait ran a second try beside the first. Both read no id
  // and each moved the backoff, so the next try came after 1999ms, not 999ms.
  let answer = () => {}
  const held = new Promise<void>((done) => {
    answer = done
  })
  const { line, clock, sockets, askedIds } = startLine({
    info: null,
    infoGates: [held],
  })
  await settle()
  expect(askedIds).toHaveLength(1)
  // The Mac sleeps and wakes while the first request waits.
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  answer()
  await settle()
  expect(askedIds).toHaveLength(1)
  // One try: the backoff gives 999ms, so the next request comes then.
  await clock.advance(998)
  expect(askedIds).toHaveLength(1)
  await clock.advance(1)
  expect(askedIds).toHaveLength(2)
  expect(sockets).toHaveLength(0)
  await line.stop()
})

test("a read of before that finds no hub keeps the wake timer of a new pairing", async () => {
  // The bug: a pairing during a read starts a new try beside the read of
  // before. When that read ends with no hub, it stopped the wake timer of
  // the new line, so the line stayed shut after the Mac woke.
  const { line, clock, sockets, gates } = startLine()
  await settle()
  await line.leave()
  await line.stop()
  let release = () => {}
  gates.push(
    new Promise<void>((done) => {
      release = done
    }),
  )
  line.start()
  await settle()
  // The read of the start holds with no hub. The owner pairs, and the new
  // try connects.
  await line.pair({ url: PAIRED.url, code: "123456" })
  await settle()
  await answer(last(sockets), {
    type: "welcome",
    version: PROTOCOL_VERSION,
    hub: PAIRED.hub.id,
  })
  expect(sockets).toHaveLength(2)
  release()
  await settle()
  expect(clock.pending()).toBeGreaterThan(0)
  clock.sleep(10 * 60_000)
  await clock.advance(5_000)
  expect(sockets).toHaveLength(3)
  await line.stop()
})

/**
 * A line with a real attachment store, paired with a local hub whose file
 * route is `files`. Its core refuses a message whose file the Mac does not
 * hold, as the thread host does.
 */
function startFileLine(
  files: (request: Request) => Response | Promise<Response>,
) {
  const hub = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: files })
  const folder = mkdtempSync(join(tmpdir(), "runner-line-files-"))
  const rows = openStore({ folder })
  const attachments = makeAttachmentStore({ folder, rows: rows.attachments })
  const paired: PairedFile = { ...PAIRED, url: hub.url.origin }
  const pairing: HubPairing = {
    ...fakePairing().pairing,
    line: async () => paired,
  }
  const sent: unknown[] = []
  const sockets: FakeSocket[] = []
  const clock = fakeClock()
  const withFiles: LineCore = {
    ...core,
    attachments,
    command: async (command) => {
      const named =
        command.type === "message.send" ? command.draft.attachments : []
      for (const file of named ?? []) {
        if ((await attachments.open(file.id)) === null) {
          return {
            command: command.id,
            state: "refused",
            reason: { code: REFUSAL.attachmentUnknown, message: "none" },
          }
        }
      }
      return { command: command.id, state: "accepted" }
    },
  }
  const line = openHubLine({
    core: withFiles,
    pairing,
    name: "Mac",
    folder,
    connect: (_url, authorization, on) => {
      sockets.push({ on, at: 0, authorization, closed: null })
      return {
        send: (text) => sent.push(JSON.parse(text)),
        close: () => {},
        terminate: () => {},
      }
    },
    probe: async () => null,
    timers: clock.timers,
    log: () => {},
  })
  line.start()
  const welcome = () =>
    answer(last(sockets), {
      type: "welcome",
      version: PROTOCOL_VERSION,
      hub: PAIRED.hub.id,
    })
  /** Sends a `message.send` of `thread` down the line, with these files. */
  const command = (thread: string, files: { id: string; bytes: number }[]) => {
    const id = crypto.randomUUID()
    last(sockets).on.message(
      JSON.stringify({
        type: "command",
        command: {
          id,
          thread,
          type: "message.send",
          how: "auto",
          draft: {
            id: crypto.randomUUID(),
            text: "Look at this.",
            attachments: files.map((file) => ({
              ...file,
              name: "photo.png",
              kind: "image",
            })),
          },
        },
      }),
    )
    return id
  }
  /** The receipt frame of `id`, or null after 1s. */
  const receipt = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      const found = sent.find(
        (frame) =>
          (frame as { type?: unknown }).type === "receipt" &&
          (frame as { receipt: { command: string } }).receipt.command === id,
      )
      if (found !== undefined) return found
      await Bun.sleep(5)
    }
    return null
  }
  const stop = async () => {
    await line.stop()
    rows.close()
    rmSync(folder, { recursive: true, force: true })
    await hub.stop(true)
  }
  return { clock, sockets, welcome, command, receipt, stop }
}

// Bug: the hub keeps the file of a phone message, and the line passed the
// command to the core with no fetch, so the Mac refused each message with
// an image as `attachment_unknown` (hub copy spec 5.10).
test("a message from the phone with an image is refused by the Mac", async () => {
  const image = new TextEncoder().encode("the bytes of a photo")
  const id = new Bun.CryptoHasher("sha256").update(image).digest("hex")
  const asked: (string | null)[] = []
  const files = startFileLine((request) => {
    asked.push(request.headers.get("authorization"))
    return new URL(request.url).pathname === `/v1/runner/files/${id}`
      ? new Response(image)
      : new Response("", { status: 404 })
  })
  try {
    await settle()
    await files.welcome()
    const thread = crypto.randomUUID()
    const command = files.command(thread, [{ id, bytes: image.length }])

    expect(await files.receipt(command)).toEqual({
      type: "receipt",
      thread,
      receipt: { command, state: "accepted" },
    })
    expect(asked).toEqual([`Bearer ${PAIRED.credential}`])
  } finally {
    await files.stop()
  }
})

// Bug: a fetch of a file that the hub never answered held the commands of
// its thread for good, even after its line closed, so no later command of
// the thread ran on the next line.
test("a file that the hub never sends stops its thread after the line closes", async () => {
  const id = "a".repeat(64)
  const asked = Promise.withResolvers<void>()
  const files = startFileLine(() => {
    asked.resolve()
    return new Promise<Response>(() => {})
  })
  try {
    await settle()
    await files.welcome()
    const thread = crypto.randomUUID()
    files.command(thread, [{ id, bytes: 10 }])
    await asked.promise
    files.sockets.at(-1)?.on.close(1006, true)
    await files.clock.advance(60_000)
    await files.welcome()
    const next = files.command(thread, [])

    expect(await files.receipt(next)).toEqual({
      type: "receipt",
      thread,
      receipt: { command: next, state: "accepted" },
    })
  } finally {
    await files.stop()
  }
})
