import { expect, test } from "bun:test"

import { deviceRowSchema, runnerAccessRowSchema } from "./access"

// A hub that leaks a secret into a row of the access list must not get it
// to a screen, where a script that agent HTML injects could read it.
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
    name: "Agents on Example Mac",
    pairedAt: 1_766_400_000_000,
    lastUsedAt: 1_766_400_060_000,
    lastAddress: "192.0.2.11",
    expired: false,
    lineOpen: true,
  }
  expect(runnerAccessRowSchema.parse({ ...row, ...secrets })).toEqual(row)
})
