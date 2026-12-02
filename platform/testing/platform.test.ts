import { afterAll, beforeAll, expect, test } from "bun:test"
import { z } from "zod"

import { defineAgent, defineTool, manual, schedule } from "../define"
import { startTestPlatform } from "./platform"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "./postgres"

let postgres: TestPostgres

beforeAll(async () => {
  postgres = await startPostgres()
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await postgres.stop()
})

const dated = defineAgent({
  id: "dated",
  description: "Writes the day of its run",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [
    schedule({ cron: "0 7 * * *", timeZone: "Etc/UTC", catchUp: "1h" }),
    manual({}),
  ],
  tools: [],
  policy: {},
  budget: { usdPerMonth: 1, atBudget: "queue" },
  limits: { maxTurns: 2 },
  title: ({ now }) => `Day ${now.toISOString().slice(0, 10)}`,
  prompt: ({ now }) => `Today is ${now.toISOString().slice(0, 10)}.`,
})

// Bug: two slots that a test fires at once, and a start by hand beside them,
// all see the time of the last slot, so a test of a dated prompt passes or
// fails by chance.
test("each run sees the time of its own slot, and a start by hand the real time", async () => {
  const prompts = new Map<string, string>()
  const platform = await startTestPlatform({
    postgres,
    agents: [dated],
    model: ({ run, prompt }) => {
      prompts.set(run.id, prompt)
      return "done"
    },
  })
  try {
    const today = new Date().toISOString().slice(0, 10)
    const [first, second, byHand] = await Promise.all([
      platform.runSlot(dated.id, "2026-11-30T07:00:00Z"),
      platform.runSlot(dated.id, "2026-12-01T07:00:00Z"),
      platform.start(dated.id),
    ])
    const seen = [first.run, second.run, byHand].map((run) => [
      run?.title,
      prompts.get(run?.id ?? ""),
    ])
    expect(seen).toEqual([
      ["Day 2026-11-30", "Today is 2026-11-30."],
      ["Day 2026-12-01", "Today is 2026-12-01."],
      [`Day ${today}`, `Today is ${today}.`],
    ])
  } finally {
    await platform.close()
  }
})

// Bug: a test passes while the script gives an answer that the result schema
// of the agent rejects, and the same answer fails the run in production.
test("an answer that the result schema rejects fails the run", async () => {
  const counted = defineAgent({
    id: "counted",
    description: "Counts things",
    model: "claude-haiku-5-5",
    pool: "api",
    triggers: [manual({})],
    tools: [],
    policy: {},
    budget: { usdPerMonth: 1, atBudget: "queue" },
    limits: { maxTurns: 2 },
    title: () => "Count",
    prompt: () => "Count.",
    result: z.object({ sentence: z.string().regex(/^Counted \d+$/) }),
  })
  const platform = await startTestPlatform({
    postgres,
    agents: [counted],
    model: () => ({ sentence: "Counted some" }),
  })
  try {
    const run = await platform.start(counted.id)
    expect(run).toMatchObject({ state: "failed", failureKind: "result" })
    expect(run.failureMessage).toContain("error_max_structured_output_retries")
  } finally {
    await platform.close()
  }
})

// Bug: a test passes while the script gives a field that the result schema
// does not name, as zod drops it, but the CLI gets a JSON Schema that has
// additionalProperties false and fails the same answer in production.
test("an answer with a field that the result schema does not name fails the run", async () => {
  const tallied = defineAgent({
    id: "tallied",
    description: "Tallies things",
    model: "claude-haiku-5-5",
    pool: "api",
    triggers: [manual({})],
    tools: [],
    policy: {},
    budget: { usdPerMonth: 1, atBudget: "queue" },
    limits: { maxTurns: 2 },
    title: () => "Tally",
    prompt: () => "Tally.",
    result: z.object({ sentence: z.string() }),
  })
  const platform = await startTestPlatform({
    postgres,
    agents: [tallied],
    model: () => ({ sentence: "Tallied 2", count: 2 }),
  })
  try {
    const run = await platform.start(tallied.id)
    expect(run).toMatchObject({ state: "failed", failureKind: "result" })
    expect(run.failureMessage).toContain("additional properties")
  } finally {
    await platform.close()
  }
})

// Bug: a script that never ends holds close(), so the whole test file hangs
// until its hook timeout, and a script that goes on calls tools after the stop.
test("close stops a run whose script never ends, and its later calls throw", async () => {
  const probe = defineTool({
    name: "probe.read",
    description: "Reads nothing.",
    effect: "read",
    input: z.object({}),
    handler: () => "read",
  })
  const stuck = defineAgent({
    id: "stuck",
    description: "Waits",
    model: "claude-haiku-5-5",
    pool: "api",
    triggers: [manual({})],
    tools: [probe],
    policy: { "probe.read": "auto" },
    budget: { usdPerMonth: 1, atBudget: "queue" },
    limits: { maxTurns: 2 },
    title: () => "Wait",
    prompt: () => "Wait.",
  })
  let entered = () => {}
  const inScript = new Promise<void>((resolve) => (entered = resolve))
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  let report: (value: { call: Promise<unknown> }) => void = () => {}
  const later = new Promise<{ call: Promise<unknown> }>(
    (resolve) => (report = resolve)
  )
  const platform = await startTestPlatform({
    postgres,
    agents: [stuck],
    model: async ({ call }) => {
      entered()
      await gate
      const pending = call("probe.read", {})
      report({ call: pending })
      return JSON.stringify(await pending)
    },
  })
  void platform.start(stuck.id).catch(() => null)
  await inScript
  await platform.close()
  release()
  await expect((await later).call).rejects.toThrow("interrupted")
})
