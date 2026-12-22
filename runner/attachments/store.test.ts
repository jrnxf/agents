// The tests of the attachment store (runner issue 09). Each test runs in a
// data folder of its own.
import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult } from "../drivers/fake"
import { openStore } from "../store/store"
import { ATTACHMENTS_FOLDER, makeAttachmentStore } from "./store"

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-attachments-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

const HOUR = 60 * 60 * 1000

// Hub copy issue 10 stores a device file with the hash that the hub named.
test("a device file with the wrong hash is stored", async () => {
  const folder = tempFolder()
  const store = openStore({ folder })
  cleanups.push(() => store.close())
  const files = makeAttachmentStore({ folder, rows: store.attachments })
  const bytes = new TextEncoder().encode("the device file")
  const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex")

  await expect(
    files.put(bytes, "a.txt", { expect: "0".repeat(64) }),
  ).rejects.toMatchObject({ code: "hash_mismatch" })
  expect(readdirSync(join(folder, ATTACHMENTS_FOLDER))).toEqual([])
  expect(store.attachments.get(hash)).toBeNull()

  expect(await files.put(bytes, "a.txt", { expect: hash })).toMatchObject({
    id: hash,
  })
})

test("the sweep removes a file that a thread still names", async () => {
  const folder = tempFolder()
  let now = 1_000_000
  const runner: Runner = startRunner({
    folder,
    makeDriver: ({ sink }) =>
      makeFakeDriver({
        sink,
        script: () => ({ steps: [], result: stoppedResult }),
      }),
    keepAwake: { setTurns() {}, stop() {} },
    now: () => now,
  })
  cleanups.push(() => runner.stop())
  const files = runner.attachments
  const sent = await files.put(new Uint8Array([1]), "sent.txt")
  const owed = await files.put(new Uint8Array([2]), "owed.txt")
  const unsent = await files.put(new Uint8Array([3]), "unsent.txt")
  const thread = crypto.randomUUID()
  expect(
    await runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "thread.create",
      runner: runner.id,
      place: {},
      provider: "fake",
      model: "",
      permissionMode: "default",
      message: {
        id: crypto.randomUUID(),
        text: "See this.",
        attachments: [sent],
      },
    }),
  ).toMatchObject({ state: "accepted" })
  files.hold("hub", owed.id)
  const stored = (id: string) =>
    existsSync(join(folder, ATTACHMENTS_FOLDER, id))

  // Under 24h, each one stays.
  now += 23 * HOUR
  await files.sweep(now)
  expect([sent, owed, unsent].map((file) => stored(file.id))).toEqual([
    true,
    true,
    true,
  ])

  now += 2 * HOUR
  await files.sweep(now)
  expect(stored(sent.id)).toBe(true)
  expect(stored(owed.id)).toBe(true)
  expect(stored(unsent.id)).toBe(false)
  expect(await files.open(unsent.id)).toBeNull()

  // A delete of the thread lets its file go. The hub still holds its own.
  expect(
    await runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "thread.delete",
    }),
  ).toMatchObject({ state: "accepted" })
  await files.sweep(now)
  expect(stored(sent.id)).toBe(false)
  expect(stored(owed.id)).toBe(true)
  files.release("hub", owed.id)
  await files.sweep(now)
  expect(stored(owed.id)).toBe(false)
})
