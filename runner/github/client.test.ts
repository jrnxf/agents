// The tests of the GitHub client (thread-tools issue 04). Each one runs the
// real client on a program in a temp folder.
import { afterEach, expect, test } from "bun:test"
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { GithubError, makeGithubClient } from "./client"

const folders: string[] = []
const leftovers: number[] = []

afterEach(() => {
  for (const pid of leftovers.splice(0)) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // Gone.
    }
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function stateOf(pid: number): string {
  const ps = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)])
  return ps.stdout.toString().trim()
}

test("a gh call whose child holds its output ends at the time limit and leaves no process", async () => {
  // A `gh` and its child both ignore SIGTERM, and the child keeps the output
  // pipe open. A kill of `gh` alone leaves the read of the output waiting for
  // the child, so the call holds a slot of the watch for good. Only a kill
  // of the group ends both.
  const folder = mkdtempSync(join(tmpdir(), "runner-github-"))
  folders.push(folder)
  const gh = join(folder, "gh")
  writeFileSync(
    gh,
    `#!/bin/sh\ntrap '' TERM\necho $$ > "$(dirname "$0")/pids"\n(trap '' TERM; sleep 30) &\necho $! >> "$(dirname "$0")/pids"\nwait\n`,
  )
  chmodSync(gh, 0o755)
  // The limit leaves time for `sh` to start and write the pids, even on a
  // busy machine. At 300ms the kill came first in about one run of two.
  const client = makeGithubClient({ gh, limitMs: 1_000 })

  const started = Date.now()
  const outcome = await Promise.race([
    client.read({ owner: "acme", name: "widgets" }, 1).then(
      () => "answered",
      (error: unknown) => (error instanceof GithubError ? error.kind : "other"),
    ),
    Bun.sleep(5_000).then(() => "still waiting"),
  ])
  const pids = readFileSync(join(folder, "pids"), "utf8")
    .trim()
    .split("\n")
    .map(Number)
  leftovers.push(...pids)
  expect(outcome).toBe("timeout")
  expect(Date.now() - started).toBeLessThan(3_000)
  await Bun.sleep(300)
  // No zombie and no live process of the group is left.
  expect(pids.map(stateOf)).toEqual(pids.map(() => ""))
})
