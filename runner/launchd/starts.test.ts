// The count of the runner's failed starts (runner issue 27): the loop of a
// start that fails each time must end, and a stable run must not count.
import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { admitStart, START_LIMIT, START_WINDOW_MS, STARTS_FILE } from "./starts"

const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("a runner that fails at each start stops after the limit, and a stable run clears the count", async () => {
  const folder = mkdtempSync(join(tmpdir(), "runner-starts-"))
  folders.push(folder)
  const throttle = 10_000
  let now = 1_000_000
  // Each start fails before the stable time, as launchd starts it 10s apart.
  const quiet = { stableMs: 60_000 }
  for (let start = 0; start < START_LIMIT; start += 1) {
    expect(admitStart(folder, { now, ...quiet })).toBe(true)
    now += throttle
  }
  expect(admitStart(folder, { now, ...quiet })).toBe(false)
  // Still inside the window: the next start stops too.
  expect(admitStart(folder, { now: now + throttle, ...quiet })).toBe(false)

  // At the next login the window has passed.
  now += START_WINDOW_MS
  expect(admitStart(folder, { now, stableMs: 1 })).toBe(true)
  const record = join(folder, STARTS_FILE)
  const deadline = Date.now() + 3_000
  while (existsSync(record) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  expect(existsSync(record)).toBe(false)
})
