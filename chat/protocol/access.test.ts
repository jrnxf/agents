import { expect, test } from "bun:test"

import {
  deviceRenameSchema,
  deviceRowSchema,
  runnerAccessRowSchema,
  runnerHubPairSchema,
} from "./access"

// A secret that a hub puts in a row of the access list by mistake must stay
// out of the state of the app. The parse is a second wall only: the real
// guard is what the hub sends (sign-in issue 04 and later).
const secrets = {
  credential: "agd_c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0LXNlY3JldA",
  digest: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  code: "K7M29QXAP4TB",
}

test("a device list row passes a credential field through to the app", () => {
  const row = {
    id: "0b9f5c1e-8c0e-4f43-9a51-3f1f1d6c2a10",
    name: "Safari on iPhone",
    client: "browser",
    createdAt: 1_766_400_000_000,
    lastUsedAt: null,
    lastAddress: "192.0.2.10",
    expired: false,
    current: true,
  }
  expect(deviceRowSchema.parse({ ...row, ...secrets })).toEqual(row)
})

test("a runner access row passes a credential field through to the app", () => {
  const row = {
    runner: "runner-1",
    name: "tiller on Example Mac",
    pairedAt: 1_766_400_000_000,
    lastUsedAt: 1_766_400_060_000,
    lastAddress: "192.0.2.11",
    expired: false,
    lineOpen: true,
  }
  expect(runnerAccessRowSchema.parse({ ...row, ...secrets })).toEqual(row)
})

// http carries the credential in the clear, so only a host that names this
// computer may use it: 127.0.0.0/8 or [::1]. `localhost` can name both, so
// another process on [::1] could take the port of a hub on 127.0.0.1.
test("a runner pairs with a hub URL that is not https", () => {
  const code = "K7M29QXAP4TB"
  for (const url of [
    "https://hub.example.com",
    "http://127.0.0.1:3000",
    "http://127.10.20.30",
    "http://[::1]:3000",
  ]) {
    expect(runnerHubPairSchema.safeParse({ url, code }).success).toBe(true)
  }
  for (const url of [
    "http://hub.example.com",
    "http://127.0.0.1.example.com",
    "http://localhost.example.com",
    "http://localhost@evil.example",
    "http://127.0.0.1@evil.example",
    "http://localhost.",
    "http://128.0.0.1",
    "http://[::ffff:127.0.0.1]",
    "javascript:alert(1)",
    "ftp://127.0.0.1",
    "https://user:secret@hub.example.com",
    "http://localhost:3000",
    "http://LOCALHOST:3000",
    "not a url",
    "",
  ]) {
    expect(runnerHubPairSchema.safeParse({ url, code }).success).toBe(false)
  }
})

test("a device renames itself with an escape sequence", () => {
  for (const name of [
    "Safari on iPhone",
    "iPad \u{1F468}\u200D\u{1F469}\u200D\u{1F467}",
  ]) {
    expect(deviceRenameSchema.safeParse({ name }).success).toBe(true)
  }
  for (const name of [
    "Mac\u001b[1A\u001b[2K",
    "Mac\rPixel",
    "Mac\u0007",
    "Mac\u202Eenohp",
    "\u200B",
    "Mac\u2028Pixel",
  ]) {
    expect(deviceRenameSchema.safeParse({ name }).success).toBe(false)
  }
})
