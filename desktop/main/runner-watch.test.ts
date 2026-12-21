import { expect, test } from "bun:test"

import { RESTART_GRACE_MS, runnerWatch, START_GRACE_MS } from "./runner-watch"

// The reason decides between skeleton rows, kept rows and the "not running"
// banner (spec 5.5). A crash must keep the rows for the whole restart grace,
// and a runner that never started must not hold the skeleton for good.
test("a socket that does not answer is starting, then not running", () => {
  let now = 0
  const watch = runnerWatch(() => now)
  expect(watch.reason()).toBe("starting")
  now = START_GRACE_MS
  expect(watch.reason()).toBe("not-running")

  // It answers, then drops: a restart, until the grace ends.
  watch.answered()
  now += 60_000
  expect(watch.reason()).toBe("starting")
  now += RESTART_GRACE_MS - 1
  expect(watch.reason()).toBe("starting")
  now += 1
  expect(watch.reason()).toBe("not-running")

  // An answer starts the grace again.
  watch.answered()
  expect(watch.reason()).toBe("starting")
})
