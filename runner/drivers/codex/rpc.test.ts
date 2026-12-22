import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { probeCodex } from "../../providers/codex"
import { makeFakeCodex } from "./fake-app-server"
import { startCodex } from "./rpc"

const folders: string[] = []
function folder() {
  const path = mkdtempSync(join(tmpdir(), "fake-codex-"))
  folders.push(path)
  return path
}

afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true })
})

// Bug: an open request hangs after the Codex process exits.
test("Codex exit rejects every outstanding request", async () => {
  const path = makeFakeCodex(folder(), [
    { method: "first" },
    { method: "second", exit: true },
  ])
  const rpc = startCodex(path)
  try {
    const answers = await Promise.allSettled([
      rpc.request("first"),
      rpc.request("second"),
    ])
    expect(answers.map((answer) => answer.status)).toEqual([
      "rejected",
      "rejected",
    ])
    await expect(rpc.request("later")).rejects.toThrow()
  } finally {
    await rpc.close()
  }
})

// Bug: a Codex CLI older than the driver supports shows as ready.
test("an older Codex CLI asks for an update", async () => {
  const path = makeFakeCodex(folder(), [
    { method: "initialize", result: { userAgent: "codex/0.99.0 (macOS)" } },
    { method: "initialized" },
    {
      method: "account/read",
      result: { account: { type: "apiKey" }, requiresOpenaiAuth: true },
    },
    { method: "model/list", result: { data: [], nextCursor: null } },
    {
      method: "account/rateLimits/read",
      result: { rateLimits: { primary: null, secondary: null } },
    },
  ])
  expect((await probeCodex(path)).provider).toMatchObject({
    ready: false,
    reason: "Update Codex CLI to 0.167.1 or later.",
  })
})
