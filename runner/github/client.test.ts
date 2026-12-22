// The tests of the GitHub client (thread-tools issue 04). Each one runs the
// real client on a program in a temp folder.
import { afterEach, expect, jest, test } from "bun:test"
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { watch } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { scheduler } from "node:timers/promises"

import { GithubError, makeGithubClient } from "./client"

const folders: string[] = []
const leftovers: number[] = []

afterEach(() => {
  jest.useRealTimers()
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
    `#!/bin/sh
trap '' TERM
sleep 30 &
echo "$$ $!" > "$PIDS"
: > "$PIDS.ready"
wait`,
  )
  chmodSync(gh, 0o755)
  const file = join(folder, "pids")
  const limitMs = 1_000
  const client = makeGithubClient({ gh, limitMs, env: { PIDS: file } })

  // Start the real process group, but only advance the deadline once the
  // shell has written both pids. Starting the script can outlast the limit.
  // Under 48 concurrent starts the fixture alone can take nearly 5s.
  const events = watch(folder, { signal: AbortSignal.timeout(8_000) })
  jest.useFakeTimers()
  const outcome = client.read({ owner: "acme", name: "widgets" }, 1).then(
    () => "answered",
    (error: unknown) => (error instanceof GithubError ? error.kind : "other"),
  )
  for await (const event of events) {
    if (event.filename === "pids.ready") break
  }
  const pids = readFileSync(file, "utf8").trim().split(" ").map(Number)
  expect(pids).toHaveLength(2)
  leftovers.push(...pids)
  jest.advanceTimersByTime(limitMs)
  expect(await outcome).toBe("timeout")
  jest.useRealTimers()

  // SIGKILL returns before the OS reaps the group. Wait for both entries
  // to disappear, including any zombies.
  const deadline = performance.now() + 1_000
  while (pids.some(stateOf) && performance.now() < deadline) {
    await scheduler.yield()
  }
  expect(pids.map(stateOf)).toEqual(["", ""])
}, 10_000)
