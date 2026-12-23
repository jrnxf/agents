// The files of the runner on the hub (hub copy issue 10). The bugs: a file
// that the hub has not got yet leaves the queue on a restart, so the phone
// never sees it. The runner keeps bytes from the hub that do not have the
// hash of their id.

import { type Entry, REFUSAL } from "@jrnxf/agents/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeAttachmentStore } from "../attachments/store"
import { openStore } from "../store/store"
import {
  createFileSender,
  fetchCommandFiles,
  HUB_OWNER,
  HubFilesUnavailable,
} from "./files"

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function openFiles() {
  const folder = mkdtempSync(join(tmpdir(), "runner-hub-files-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const store = openStore({ folder })
  cleanups.push(() => store.close())
  return makeAttachmentStore({ folder, rows: store.attachments })
}

const hub = { url: "https://hub.example.com", credential: "agr_secret" }
const bytesOf = (text: string) => new TextEncoder().encode(text)

function entryNaming(seq: number, id: string, bytes: number): Entry {
  return {
    seq,
    at: seq,
    event: {
      type: "user.message",
      text: "Read this.",
      attachments: [{ id, name: "a.txt", kind: "file", bytes }],
    },
  }
}

test("a file that the hub did not get goes again after a restart", async () => {
  const files = openFiles()
  const first = await files.put(bytesOf("the first file"), "a.txt")
  const second = await files.put(bytesOf("the second file"), "b.txt")

  // The first put never ends: the runner stops with it in flight.
  const puts: string[] = []
  const started = Promise.withResolvers<void>()
  const sender = createFileSender({
    store: files,
    hub: () => hub,
    log: () => {},
    fetch: (url, init) => {
      puts.push(url)
      started.resolve()
      return new Promise((_, fail) => {
        init?.signal?.addEventListener("abort", () => fail(new Error("abort")))
      })
    },
  })
  sender.acked([entryNaming(1, first.id, first.bytes)])
  sender.acked([entryNaming(2, second.id, second.bytes)])
  // The acks return while the first put waits.
  await started.promise
  expect(puts).toEqual([`${hub.url}/v1/runner/files/${first.id}`])
  await sender.stop()
  expect(files.held(HUB_OWNER).toSorted()).toEqual(
    [first.id, second.id].toSorted(),
  )

  // A new runner sends both, with the credential in the header alone, and
  // lets go of each one that the hub took.
  const sent: { url: string; auth: string | null; body: string }[] = []
  const restarted = createFileSender({
    store: files,
    hub: () => hub,
    log: () => {},
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers)
      sent.push({
        url,
        auth: headers.get("authorization"),
        body: await new Response(init?.body).text(),
      })
      return new Response("{}", { status: 201 })
    },
  })
  restarted.resume()
  await restarted.idle()
  expect(sent.map((put) => put.url.split("/").at(-1)).toSorted()).toEqual(
    [first.id, second.id].toSorted(),
  )
  expect(sent.map((put) => put.auth)).toEqual([
    `Bearer ${hub.credential}`,
    `Bearer ${hub.credential}`,
  ])
  expect(sent.map((put) => put.body).toSorted()).toEqual([
    "the first file",
    "the second file",
  ])
  expect(files.held(HUB_OWNER)).toEqual([])
})

test("the runner keeps no bytes from the hub that do not fit their id", async () => {
  const files = openFiles()
  const id = new Bun.CryptoHasher("sha256")
    .update("the device file")
    .digest("hex")
  const command = {
    type: "thread.send",
    attachments: [{ id, name: "a.txt", kind: "file", bytes: 15 }],
  }
  const answer = (response: Response) => ({
    store: files,
    hub,
    fetch: async () => response,
  })

  const wrong = await fetchCommandFiles(
    command,
    answer(new Response("other bytes!!!!", { status: 200 })),
  )
  expect(wrong).toMatchObject({
    kind: "refused",
    reason: { code: REFUSAL.attachmentUnknown },
  })
  expect(await files.open(id)).toBeNull()

  // A hub that did not answer is no refusal: the command waits.
  await expect(
    fetchCommandFiles(command, answer(new Response("", { status: 503 }))),
  ).rejects.toBeInstanceOf(HubFilesUnavailable)

  expect(
    await fetchCommandFiles(
      command,
      answer(new Response("the device file", { status: 200 })),
    ),
  ).toEqual({ kind: "ready" })
  expect(await files.open(id)).not.toBeNull()
})

test("a file that a proxy refuses waits behind the others, for a few tries", async () => {
  const files = openFiles()
  const big = await files.put(bytesOf("the large file"), "a.txt")
  const small = await files.put(bytesOf("the small file"), "b.txt")
  const tries: string[] = []
  const logs: string[] = []
  const sender = createFileSender({
    store: files,
    hub: () => hub,
    log: (line) => logs.push(line),
    retry: { firstMs: 1, maxMs: 1 },
    proxyRefusals: 3,
    fetch: async (url) => {
      const id = url.split("/").at(-1) ?? ""
      tries.push(id === big.id ? "big" : "small")
      // The empty 413 of a proxy cap, with no code of the hub.
      return id === small.id
        ? new Response("{}", { status: 201 })
        : new Response("", { status: 413 })
    },
  })
  cleanups.push(() => sender.stop())
  sender.acked([
    entryNaming(1, big.id, big.bytes),
    entryNaming(2, small.id, small.bytes),
  ])
  await sender.idle()
  // The refused file holds back no other file. After its last try it lets
  // go of its hold, with one line in the log.
  expect(tries).toEqual(["big", "small", "big", "big"])
  expect(files.held(HUB_OWNER)).toEqual([])
  expect(logs.filter((line) => line.includes(big.id))).toHaveLength(1)
})
