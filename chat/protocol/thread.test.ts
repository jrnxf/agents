import { expect, test } from "bun:test"

import { logSchema } from "./thread"

const entry = (seq: number) => ({
  seq,
  at: 1_000 + seq,
  event: { type: "user.message", text: "hi" },
})

// Bug: a copy takes a log with a missing entry as whole, so a reader that
// continues from its cursor never gets that entry (rules 4 and 5).
test("a log with a gap in its numbers passes as whole", () => {
  const whole = { id: "log-1", entries: [entry(1), entry(2), entry(3)] }
  const gap = { id: "log-1", entries: [entry(1), entry(3)] }
  const late = { id: "log-1", entries: [entry(2), entry(3)] }

  expect(logSchema.safeParse(whole).success).toBe(true)
  expect(logSchema.safeParse(gap).error?.issues).toMatchObject([
    { path: ["entries", 1, "seq"] },
  ])
  expect(logSchema.safeParse(late).error?.issues).toMatchObject([
    { path: ["entries", 0, "seq"] },
  ])
})
