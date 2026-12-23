// The key file of the runner receipts (more drivers issue 11).
import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { RECEIPT_KEY_FILE, receiptKey } from "./receipt-key"

let root: string
let folder: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "receipt-key-"))
  folder = join(root, "data")
  mkdirSync(folder)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

// Bug: a link planted at the key path made the runner take another file as
// its key, and change that file to mode 0600.
test("a link at the key path is refused, and its target keeps its mode", () => {
  const target = join(root, "other")
  writeFileSync(target, Buffer.alloc(32, 1))
  chmodSync(target, 0o644)
  symlinkSync(target, join(folder, RECEIPT_KEY_FILE))

  expect(() => receiptKey(folder)).toThrow()
  expect(statSync(target).mode & 0o777).toBe(0o644)
})

// Bug: a hard link at the key path made the runner take another file of
// the owner as its key, and change that file to mode 0600.
test("a hard link at the key path is refused, and its target keeps its mode", () => {
  const target = join(root, "other")
  writeFileSync(target, Buffer.alloc(32, 1))
  chmodSync(target, 0o644)
  linkSync(target, join(folder, RECEIPT_KEY_FILE))

  expect(() => receiptKey(folder)).toThrow()
  expect(statSync(target).mode & 0o777).toBe(0o644)
})

// Bug: a crash between the link and the removal of the temp file left a
// second link to the live key, and no later start removed it.
test("a temp file of a crashed key write is removed at the next start", () => {
  const key = receiptKey(folder)
  linkSync(join(folder, RECEIPT_KEY_FILE), join(folder, "receipt.key.4242.tmp"))

  expect(receiptKey(folder)).toEqual(key)
  expect(readdirSync(folder)).toEqual([RECEIPT_KEY_FILE])
})
