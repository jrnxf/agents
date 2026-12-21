// The tests of the GitHub client (thread-tools issue 04). Each one runs the
// real client on a program in a temp folder.
import { afterEach, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { GithubError, makeGithubClient } from "./client"

const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("a gh call whose child holds its output ends at the time limit", async () => {
  // A `gh` whose own child keeps the output pipe open: a kill of `gh` alone
  // leaves the read of the output waiting for the child, and the call holds
  // a slot of the watch for good.
  const folder = mkdtempSync(join(tmpdir(), "runner-github-"))
  folders.push(folder)
  const gh = join(folder, "gh")
  writeFileSync(gh, "#!/bin/sh\nsleep 30\n")
  chmodSync(gh, 0o755)
  const client = makeGithubClient({ gh, limitMs: 300 })

  const started = Date.now()
  const outcome = await Promise.race([
    client.read({ owner: "acme", name: "widgets" }, 1).then(
      () => "answered",
      (error: unknown) => (error instanceof GithubError ? error.kind : "other"),
    ),
    Bun.sleep(3_000).then(() => "still waiting"),
  ])
  expect(outcome).toBe("timeout")
  expect(Date.now() - started).toBeLessThan(2_000)
})
