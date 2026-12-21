import { expect, test } from "bun:test"

import { logSchema, threadSummarySchema } from "./thread"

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

const summary = {
  id: "5b0c3e9a-1f2d-4c6b-8a7e-9d0f1e2a3b4c",
  runner: "mac-1",
  state: "idle",
  needsYou: false,
  place: { repository: "example/app", branch: "main" },
  provider: "claude",
  model: "claude-sonnet-5-5",
  firstAt: 1_000,
  lastAt: 2_000,
  seq: 4,
  archived: false,
}

// Bug: a summary from an older runner with no pullRequests fails to parse,
// so the thread drops out of the list of a newer app (rule 7).
test("a summary from an older runner still parses without pullRequests", () => {
  expect(threadSummarySchema.safeParse(summary).success).toBe(true)
  const pr = {
    number: 421,
    title: "Fix the start list",
    state: "open",
    checks: [
      { name: "test", state: "running", startedAt: 1_500, endedAt: null },
    ],
    fixer: null,
    tries: 0,
    triesLimit: 3,
  }
  const parsed: unknown = threadSummarySchema.parse({
    ...summary,
    pullRequests: [pr],
  }).pullRequests
  expect(parsed).toEqual([pr])
})

// Bug: a new pull request value from a newer runner hides the whole thread.
test("a summary keeps the thread when a newer runner sends unfamiliar pull request values", () => {
  const parsed = threadSummarySchema.parse({
    ...summary,
    pullRequests: [
      {
        number: 421,
        title: "Fix the start list",
        state: "draft",
        checks: [
          { name: "test", state: "queued", startedAt: null, endedAt: null },
        ],
        fixer: "runner",
        tries: 0,
        triesLimit: 3,
        mergeWhenGreenBy: "mac",
        merge: "behind",
        review: "commented",
        head: "abc",
      },
    ],
  })
  expect(parsed.id).toBe(summary.id)
  expect(parsed.pullRequests).toMatchObject([
    {
      number: 421,
      state: "unknown",
      checks: [{ name: "test", state: "unknown" }],
      fixer: "unknown",
      mergeWhenGreenBy: undefined,
      merge: undefined,
      review: undefined,
      head: "abc",
    },
  ])
})
