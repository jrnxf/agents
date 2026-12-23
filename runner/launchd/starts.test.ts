// The count of the runner's failed starts (runner issue 27): the loop of a
// start that fails each time must end, a stable run must not count, and a
// record that an agent planted must not hang a start.
import { afterEach, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { LOG_FILE } from "./log"
import { admitStart, START_LIMIT, START_WINDOW_MS, STARTS_FILE } from "./starts"

const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function logFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-starts-"))
  folders.push(folder)
  return folder
}

test("a runner that fails at each start stops after the limit, and a stable run clears the count", async () => {
  const folder = logFolder()
  // The log of the last failed start, which the stop must keep.
  writeFileSync(join(folder, LOG_FILE), "the cause\n")
  const throttle = 10_000
  let now = 1_000_000
  // Each start fails before it serves, as launchd starts it 10s apart.
  for (let start = 0; start < START_LIMIT; start += 1) {
    expect(admitStart(folder, { now })).not.toBeNull()
    now += throttle
  }
  expect(admitStart(folder, { now })).toBeNull()
  // Still inside the window: the next start stops too.
  expect(admitStart(folder, { now: now + throttle })).toBeNull()
  const log = readFileSync(join(folder, LOG_FILE), "utf8")
  expect(log.startsWith("the cause\n")).toBe(true)
  expect(log).toContain("The runner does not start")

  // At the next login the window has passed. Its stable time is over, as
  // `now` is long past.
  now += START_WINDOW_MS
  const started = admitStart(folder, { now })
  expect(started).not.toBeNull()
  started?.stable()
  const record = join(folder, STARTS_FILE)
  const deadline = Date.now() + 3_000
  while (existsSync(record) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  expect(existsSync(record)).toBe(false)
})

test("a FIFO at the record does not hang the start", () => {
  const folder = logFolder()
  expect(spawnSync("mkfifo", [join(folder, STARTS_FILE)]).status).toBe(0)
  // A read that waits for a writer never returns here.
  expect(admitStart(folder, { now: 1_000_000 })).not.toBeNull()
})
