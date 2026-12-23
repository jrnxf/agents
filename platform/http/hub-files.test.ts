// The two file paths of a runner, end to end: real runner credentials, a real
// Postgres and a real folder of files (hub copy spec 5.10, issue 10). The
// bugs: a runner reads a file that only a command of another runner names.
// The hub keeps bytes that do not have the hash of their path. The sweep
// deletes a file that an entry or a waiting command still names.

import { PROTOCOL_VERSION, type Entry } from "@jrnxf/agents/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { copyEntries, copyGone, copyIndex } from "../db/copy"
import { deleteUnnamedHubFile, getHubFile } from "../db/hub-files"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  createHubFileStore,
  HUB_FILE_UNNAMED_MS,
  HUB_FILES_FOLDER,
  type HubFileStore,
} from "../hub/files"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { loadRegistry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn, type SignedIn } from "@/tests/support/sign-in"

import type { ApiError } from "./api-types"

let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer
let store: HubFileStore
let dataDir: string
let base: string
let device: SignedIn
let macA: SignedIn
let macB: SignedIn

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  dataDir = await mkdtemp(join(tmpdir(), "hub-files-test-"))
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://agents.example.com",
  })
  const registry = await loadRegistry(
    join(import.meta.dir, "../../tests/fixtures/agents"),
  )
  executor = createExecutor({
    db,
    registry,
    runner: createFakeRunner({ recordings: "text" }),
    liveRunLimit: config.liveRunLimit,
  })
  store = createHubFileStore({
    db,
    dataDir,
    minFreeDiskGb: 1,
    readDisk: async () => ({ freeBytes: 100 * 1024 ** 3, totalBytes: 0 }),
  })
  server = startServer({
    config,
    deps: { registry, db, executor, hubFiles: store },
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
  for (const runner of ["mac-a", "mac-b"]) {
    await db.query(
      "INSERT INTO hub_runners (id, name, version) VALUES ($1, 'Mac', $2)",
      [runner, PROTOCOL_VERSION],
    )
  }
  device = await signIn(db)
  macA = await signIn(db, { runner: "mac-a" })
  macB = await signIn(db, { runner: "mac-b" })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
  if (dataDir !== undefined) await rm(dataDir, { recursive: true, force: true })
})

const hashOf = (bytes: Uint8Array | string) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex")

const bytesOf = (text: string) => new TextEncoder().encode(text)

/** A body of one chunk. */
const streamOf = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytesOf(text))
      controller.close()
    },
  })

const pathOf = (sha256: string) => `/v1/runner/files/${sha256}`

function put(as: SignedIn, sha256: string, body: Uint8Array | string) {
  return fetch(new URL(pathOf(sha256), base), {
    method: "PUT",
    headers: {
      authorization: as.authorization,
      "content-type": "application/octet-stream",
    },
    body,
  })
}

function get(as: SignedIn, sha256: string) {
  return fetch(new URL(pathOf(sha256), base), {
    headers: { authorization: as.authorization },
  })
}

async function codeOf(response: Response): Promise<string | undefined> {
  const text = await response.text()
  try {
    return (JSON.parse(text) as ApiError).error.code
  } catch {
    return undefined
  }
}

const refOf = (sha256: string, bytes: number) => ({
  id: sha256,
  name: "notes.txt",
  kind: "file" as const,
  bytes,
})

/** A copy of a thread of `runner` whose one message names the files. */
async function threadNaming(
  runner: string,
  files: { sha256: string; bytes: number }[],
): Promise<string> {
  const thread = crypto.randomUUID()
  const entries: Entry[] = [
    {
      seq: 1,
      at: 1_000,
      turn: "turn-1",
      event: {
        type: "user.message",
        text: "Read these.",
        attachments: files.map((file) => refOf(file.sha256, file.bytes)),
      },
    },
  ]
  await copyIndex(db, runner, {
    thread,
    log: `log-${thread}`,
    seq: 1,
    summary: {
      id: thread,
      runner,
      state: "idle",
      needsYou: false,
      place: {},
      provider: "claude",
      model: "model",
      firstAt: null,
      lastAt: null,
      seq: 1,
      archived: false,
    },
  })
  await copyEntries(db, runner, {
    type: "entries",
    thread,
    log: `log-${thread}`,
    entries,
  })
  return thread
}

/** A command in the mailbox of `runner` that names the file. */
async function commandNaming(
  runner: string,
  file: { sha256: string; bytes: number },
  state: "waiting" | "sent" | "refused" = "waiting",
): Promise<string> {
  const id = crypto.randomUUID()
  await db.query(
    `INSERT INTO mailbox_commands (id, thread_id, runner_id, command, state, reason, at)
     VALUES ($1, $2, $3, $4, $5, $6, 1)`,
    [
      id,
      crypto.randomUUID(),
      runner,
      JSON.stringify({
        type: "thread.send",
        text: "Read this.",
        attachments: [refOf(file.sha256, file.bytes)],
      }),
      state,
      state === "refused"
        ? JSON.stringify({ code: "x", message: "Refused." })
        : null,
    ],
  )
  return id
}

test("a runner reads only a file that a command of its own names", async () => {
  const bytes = "the notes of mac-b"
  const sha256 = hashOf(bytes)
  await threadNaming("mac-a", [{ sha256, bytes: bytes.length }])
  expect((await put(macA, sha256, bytes)).status).toBe(201)

  // The hub holds the file, but no command names it yet: the same 404 as an
  // id that the hub never saw.
  for (const as of [macA, macB]) {
    const response = await get(as, sha256)
    expect([response.status, await codeOf(response)]).toEqual([
      404,
      "not_found",
    ])
  }
  const unknown = await get(macB, hashOf("never put"))
  expect([unknown.status, await codeOf(unknown)]).toEqual([404, "not_found"])

  // A command of mac-b names it: mac-b reads it, and mac-a still does not.
  await commandNaming("mac-b", { sha256, bytes: bytes.length })
  const read = await get(macB, sha256)
  expect(read.status).toBe(200)
  expect(read.headers.get("content-type")).toBe("application/octet-stream")
  expect(await read.text()).toBe(bytes)
  expect((await get(macA, sha256)).status).toBe(404)

  // A refused command waits for no file.
  const other = "refused notes"
  const otherSha = hashOf(other)
  await threadNaming("mac-b", [{ sha256: otherSha, bytes: other.length }])
  expect((await put(macB, otherSha, other)).status).toBe(201)
  await commandNaming(
    "mac-b",
    { sha256: otherSha, bytes: other.length },
    "refused",
  )
  expect((await get(macB, otherSha)).status).toBe(404)

  // A device credential reaches neither path.
  for (const response of [
    await get(device, sha256),
    await put(device, sha256, bytes),
  ]) {
    expect([response.status, await codeOf(response)]).toEqual([
      403,
      "credential_kind",
    ])
  }
})

test("the hub keeps only bytes that have the hash and the size of their path", async () => {
  const bytes = "the right bytes"
  const sha256 = hashOf(bytes)
  const image = new Uint8Array(11 * 1024 * 1024)
  image.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const imageSha = hashOf(image)
  // Over the 26 MiB cap of the upload of a host run, under the 50 MiB limit.
  const large = new Uint8Array(30 * 1024 * 1024).fill(7)
  const largeSha = hashOf(large)
  await threadNaming("mac-a", [
    { sha256, bytes: bytes.length },
    { sha256: imageSha, bytes: image.byteLength },
    { sha256: largeSha, bytes: large.byteLength },
  ])

  // A file that no entry of this runner names.
  const unnamed = await put(macB, sha256, bytes)
  expect([unnamed.status, await codeOf(unnamed)]).toEqual([409, "file_unnamed"])
  // Other bytes under the id.
  const wrong = await put(macA, sha256, "other bytes")
  expect([wrong.status, await codeOf(wrong)]).toEqual([400, "hash_mismatch"])
  // An image over 10 MiB, with its own hash.
  const big = await put(macA, imageSha, image)
  expect([big.status, await codeOf(big)]).toEqual([413, "payload_too_large"])
  for (const id of [sha256, imageSha]) {
    expect(await getHubFile(db, id)).toBeNull()
  }
  // A body shorter than its Content-Length.
  await expect(
    store.put({ sha256, length: bytes.length + 1, body: streamOf(bytes) }),
  ).rejects.toMatchObject({ code: "bad_request" })
  const folder = join(dataDir, HUB_FILES_FOLDER)
  expect(await readdir(folder)).not.toContain(sha256)
  expect(await readdir(join(folder, "tmp"))).toEqual([])

  // The right bytes, then the same bytes again: no second write. A held
  // file still takes only its own bytes, so the answer to other bytes does
  // not say that the hub holds the file.
  expect((await put(macA, sha256, bytes)).status).toBe(201)
  expect((await put(macA, sha256, bytes)).status).toBe(200)
  const held = await put(macA, sha256, "other bytes")
  expect([held.status, await codeOf(held)]).toEqual([400, "hash_mismatch"])
  expect(await getHubFile(db, sha256)).toMatchObject({
    sha256,
    bytes: bytes.length,
  })
  expect((await put(macA, largeSha, large)).status).toBe(201)
})

test("the sweep deletes only an old file that nothing names", async () => {
  const files = ["entry", "waiting", "sent", "gone", "new"].map((label) => {
    const bytes = `the file of the ${label} case`
    return { label, bytes, sha256: hashOf(bytes) }
  })
  const [entry, waiting, sent, gone, fresh] = files
  if (!entry || !waiting || !sent || !gone || !fresh) throw new Error("files")
  await threadNaming("mac-a", [
    { sha256: entry.sha256, bytes: entry.bytes.length },
  ])
  const dropped = await threadNaming(
    "mac-a",
    [waiting, sent, gone, fresh].map((file) => ({
      sha256: file.sha256,
      bytes: file.bytes.length,
    })),
  )
  for (const file of files) {
    expect((await put(macA, file.sha256, file.bytes)).status).toBe(201)
  }
  // The thread goes: its entries no longer name its files. Two commands
  // still do.
  await copyGone(db, "mac-a", dropped)
  await commandNaming("mac-b", { sha256: waiting.sha256, bytes: 1 })
  await commandNaming("mac-b", { sha256: sent.sha256, bytes: 1 }, "sent")

  const later = new Date(Date.now() + HUB_FILE_UNNAMED_MS + 60_000)
  // A put a moment before the sweep keeps the file 24h more.
  await db.query("UPDATE hub_files SET last_put_at = $1 WHERE sha256 = $2", [
    new Date(later.getTime() - 60_000),
    fresh.sha256,
  ])
  expect(await store.sweep(later)).toEqual({ files: 1, strays: 0 })

  const folder = join(dataDir, HUB_FILES_FOLDER)
  const left = await readdir(folder)
  for (const file of [entry, waiting, sent, fresh]) {
    expect([file.label, left.includes(file.sha256)]).toEqual([file.label, true])
    expect(await store.open(file.sha256)).not.toBeNull()
  }
  expect(left).not.toContain(gone.sha256)
  expect(await getHubFile(db, gone.sha256)).toBeNull()
  // The delete checks again in its own statement: an entry or a command
  // that came after the read of the sweep keeps the file.
  for (const file of [entry, waiting]) {
    expect(await deleteUnnamedHubFile(db, file.sha256, later)).toBe(false)
  }
  // The entries of a gone copy name nothing: the runner cannot put it again.
  const late = await put(macA, gone.sha256, gone.bytes)
  expect([late.status, await codeOf(late)]).toEqual([409, "file_unnamed"])

  // A put whose body trickles holds no lock: the sweep and another put of
  // the same id end meanwhile.
  const trickle = Promise.withResolvers<void>()
  const slow = store.put({
    sha256: gone.sha256,
    length: gone.bytes.length,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytesOf(gone.bytes.slice(0, 3)))
        void trickle.promise.then(() => controller.error(new Error("gone")))
      },
    }),
  })
  expect(await store.sweep(later)).toEqual({ files: 0, strays: 0 })
  expect(
    (
      await store.put({
        sha256: gone.sha256,
        length: gone.bytes.length,
        body: streamOf(gone.bytes),
      })
    ).written,
  ).toBe(true)
  trickle.resolve()
  await expect(slow).rejects.toThrow("gone")

  // A put of a held file reads its body with no lock, so the sweep can take
  // the file meanwhile. The put then answers 503, never "held", and a new
  // put writes the file again.
  const reading = Promise.withResolvers<void>()
  const feed = Promise.withResolvers<void>()
  const racing = store.put({
    sha256: gone.sha256,
    length: gone.bytes.length,
    body: new ReadableStream(
      {
        async pull(controller) {
          reading.resolve()
          await feed.promise
          controller.enqueue(bytesOf(gone.bytes))
          controller.close()
        },
      },
      { highWaterMark: 0 },
    ),
  })
  await reading.promise
  expect(await store.sweep(later)).toEqual({ files: 1, strays: 0 })
  feed.resolve()
  await expect(racing).rejects.toMatchObject({
    status: 503,
    code: "unavailable",
  })
  expect(
    (
      await store.put({
        sha256: gone.sha256,
        length: gone.bytes.length,
        body: streamOf(gone.bytes),
      })
    ).written,
  ).toBe(true)
})

test("a put keeps the free disk, with the puts in flight counted", async () => {
  const floor = 1024 ** 3
  let free = 100 * floor
  const tight = createHubFileStore({
    db,
    dataDir: await mkdtemp(join(dataDir, "tight-")),
    minFreeDiskGb: 1,
    readDisk: async () => ({ freeBytes: free, totalBytes: 0 }),
  })
  const [first, second, kept] = ["first", "second", "kept"].map((label) => {
    const bytes = `the ${label} file of a full disk`
    return { bytes, sha256: hashOf(bytes) }
  })
  if (!first || !second || !kept) throw new Error("files")
  const putOf = (file: { bytes: string; sha256: string }) =>
    tight.put({
      sha256: file.sha256,
      length: file.bytes.length,
      body: streamOf(file.bytes),
    })
  expect((await putOf(kept)).written).toBe(true)

  // Room for one of the two files, not both. The first put waits on its
  // body, so the disk does not show it yet.
  free = floor + first.bytes.length + 1
  const reading = Promise.withResolvers<void>()
  const feed = Promise.withResolvers<void>()
  const waiting = tight.put({
    sha256: first.sha256,
    length: first.bytes.length,
    body: new ReadableStream(
      {
        async pull(controller) {
          reading.resolve()
          await feed.promise
          controller.enqueue(bytesOf(first.bytes))
          controller.close()
        },
      },
      { highWaterMark: 0 },
    ),
  })
  await reading.promise
  await expect(putOf(second)).rejects.toMatchObject({ status: 507 })
  // A held file gets the same answer as an unknown one: the answer does not
  // say what the hub holds.
  await expect(putOf(kept)).rejects.toMatchObject({ status: 507 })
  feed.resolve()
  expect((await waiting).written).toBe(true)
  // The first put ended, so its length no longer counts.
  free = floor + second.bytes.length + 1
  expect((await putOf(second)).written).toBe(true)
})
