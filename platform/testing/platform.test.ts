import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test"
import { z } from "zod"

import { defineAgent, defineTool, manual, schedule } from "../define"
import { startTestPlatform, type TestPlatform } from "./platform"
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
    // A fixed wall clock, so a run near midnight cannot see two dates.
    setSystemTime(new Date("2026-12-02T12:00:00Z"))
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
      ["Day 2026-12-02", "Today is 2026-12-02."],
    ])
  } finally {
    try {
      await platform.close()
    } finally {
      setSystemTime()
    }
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

// Bug: a test fails an answer that only a zod refine rejects, but the CLI
// gets the JSON Schema, which has no refine, so it takes the answer. The CLI
// also gives the text of the model beside it (or the answer as JSON text when
// the model wrote none), and production shows the first line of that text
// when zod rejects the answer.
test("an answer that only a zod refine rejects ends the run as in production", async () => {
  const refined = defineAgent({
    id: "refined",
    description: "Ends with a period",
    model: "claude-haiku-5-5",
    pool: "api",
    triggers: [manual({})],
    tools: [],
    policy: {},
    budget: { usdPerMonth: 1, atBudget: "queue" },
    limits: { maxTurns: 2 },
    title: () => "Period",
    prompt: () => "Period.",
    result: z.object({
      sentence: z.string().refine((s) => s.endsWith("."), "Add a period."),
    }),
  })
  let said = 0
  const platform = await startTestPlatform({
    postgres,
    agents: [refined],
    model: ({ say }) => {
      if (said++ === 1) say("\nNo period here\nMore text")
      return { sentence: "No period" }
    },
  })
  try {
    // Without text, the CLI gives the answer as JSON text.
    const bare = await platform.start(refined.id)
    expect(bare).toMatchObject({
      state: "succeeded",
      resultSentence: '{"sentence":"No period"}',
    })
    // With text, production shows its first line that is not blank.
    const spoken = await platform.start(refined.id)
    expect(spoken).toMatchObject({
      state: "succeeded",
      resultSentence: "No period here",
    })
  } finally {
    await platform.close()
  }
})

// Bug: the result check of the test platform differs from the one of the CLI,
// so a test fails an answer that production takes, or passes one that it
// rejects. A float step, a $id that two schemas share, and an $async schema.
test("an answer passes or fails the result check as it does in the CLI", async () => {
  const priced = (
    id: string,
    result: z.ZodType<{ sentence: string; price: number }>,
  ) =>
    defineAgent({
      id,
      description: "Prices things",
      model: "claude-haiku-5-5",
      pool: "api",
      triggers: [manual({})],
      tools: [],
      policy: {},
      budget: { usdPerMonth: 1, atBudget: "queue" },
      limits: { maxTurns: 2 },
      title: () => "Price",
      prompt: () => "Price.",
      result,
    })
  const price = z.object({ sentence: z.string(), price: z.number() })
  const stepped = price.extend({ price: z.number().multipleOf(0.07) })
  const agents = [
    priced("stepped", stepped.meta({ $id: "Price" })),
    priced("shared", price.meta({ $id: "Price" })),
    priced("async", price.meta({ $async: true })),
  ]
  const platform = await startTestPlatform({
    postgres,
    agents,
    model: () => ({ sentence: "Priced", price: 0.21 }),
  })
  try {
    const runs = await Promise.all(
      agents.map((agent) => platform.start(agent.id)),
    )
    expect(runs.map((run) => run.state)).toEqual([
      "succeeded",
      "succeeded",
      "failed",
    ])
    expect(runs[2]?.failureMessage).toContain("$async")
  } finally {
    await platform.close()
  }
})

// Bug: a script that starts a run of its own and waits for it hangs the test,
// and when such scripts hold every slot, their runs wait for ever.
test("a script can start a run and wait for it, and fails at once with no free slot", async () => {
  const waiter = (id: string) =>
    defineAgent({
      id,
      description: "Starts a run",
      model: "claude-haiku-5-5",
      pool: "api",
      triggers: [manual({})],
      tools: [],
      policy: {},
      budget: { usdPerMonth: 1, atBudget: "queue" },
      limits: { maxTurns: 2 },
      title: () => "Start",
      prompt: () => "Start.",
    })
  const [parent, child] = [waiter("parent"), waiter("child")]
  // The platform runs 4 runs at once. With crowd at 4, each parent waits
  // until all 4 hold a slot, and then starts its child.
  let crowd = 0
  let entered = 0
  let crowded = () => {}
  const full = new Promise<void>((resolve) => (crowded = resolve))
  const platform: TestPlatform = await startTestPlatform({
    postgres,
    agents: [parent, child],
    model: async ({ agent }) => {
      if (agent.id === child.id) return "Child done"
      if (crowd > 0) {
        entered += 1
        if (entered === crowd) crowded()
        await full
      }
      return (await platform.start(child.id)).state
    },
  })
  try {
    const alone = await platform.start(parent.id)
    expect(alone).toMatchObject({
      state: "succeeded",
      resultSentence: "succeeded",
    })
    crowd = 4
    const crowdRuns = await Promise.all(
      Array.from({ length: crowd }, () => platform.start(parent.id)),
    )
    for (const run of crowdRuns) {
      expect(run.state).toBe("failed")
      expect(run.failureMessage).toContain("No run slot is free")
    }
  } finally {
    await platform.close()
  }
})

// Bug: scripts that start runs at the same moment all pass the check of a
// free slot, so they queue more runs than slots are free, where a script can
// wait for ever. And a script that starts two runs one after the other is
// told that no slot is free, as the first run still held its slot when its
// start returned.
test("starts from scripts take the free slots one by one, and a run that ended frees its slot for the next start", async () => {
  const agent = (id: string) =>
    defineAgent({
      id,
      description: "Starts runs",
      model: "claude-haiku-5-5",
      pool: "api",
      triggers: [manual({})],
      tools: [],
      policy: {},
      budget: { usdPerMonth: 1, atBudget: "queue" },
      limits: { maxTurns: 2 },
      title: () => "Start",
      prompt: () => "Start.",
    })
  const [parent, serial, child, holder] = [
    agent("parent"),
    agent("serial"),
    agent("child"),
    agent("holder"),
  ]
  // Three parents hold three of the 4 slots, then each starts a child at
  // the same moment: one child gets the free slot.
  let entered = 0
  let allIn = () => {}
  const full = new Promise<void>((resolve) => (allIn = resolve))
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  const platform: TestPlatform = await startTestPlatform({
    postgres,
    agents: [parent, serial, child, holder],
    model: async ({ agent }) => {
      if (agent.id === child.id) return "Child done"
      if (agent.id === holder.id) {
        await gate
        return "Held"
      }
      if (agent.id === serial.id) {
        const first = await platform.start(child.id)
        const second = await platform.start(child.id)
        return `${first.state} ${second.state}`
      }
      entered += 1
      if (entered === 3) allIn()
      await full
      try {
        return (await platform.start(child.id)).state
      } catch (error) {
        return String(error)
      }
    },
  })
  try {
    // Two holders and the serial parent leave one slot for its children.
    const holders = [platform.start(holder.id), platform.start(holder.id)]
    const run = await platform.start(serial.id)
    release()
    await Promise.all(holders)
    expect(run).toMatchObject({
      state: "succeeded",
      resultSentence: "succeeded succeeded",
    })
    const parents = await Promise.all(
      Array.from({ length: 3 }, () => platform.start(parent.id)),
    )
    const sentences = parents.map((run) => run.resultSentence ?? "").toSorted()
    expect(sentences).toHaveLength(3)
    expect(sentences.filter((s) => s === "succeeded")).toHaveLength(1)
    expect(
      sentences.filter((s) => s.includes("No run slot is free")),
    ).toHaveLength(2)
  } finally {
    release()
    await platform.close()
  }
})

// Bug: while a script fires a slot, the trigger claims the slot in the
// database first. A start by the test in that time takes the last free
// slot, so the run of the slot stays queued, and scripts that wait for it
// wait for ever.
test("a start cannot take the slot of a run that a script fires", async () => {
  const agent = (
    id: string,
    triggers: Parameters<typeof defineAgent>[0]["triggers"],
  ) =>
    defineAgent({
      id,
      description: "Waits for the slot run",
      model: "claude-haiku-5-5",
      pool: "api",
      triggers,
      tools: [],
      policy: {},
      budget: { usdPerMonth: 1, atBudget: "queue" },
      limits: { maxTurns: 2 },
      title: () => "Wait",
      prompt: () => "Wait.",
    })
  const holder = agent("holder", [manual({})])
  const caller = agent("caller", [manual({})])
  const slotted = agent("slotted", [
    schedule({ cron: "0 7 * * *", timeZone: "Etc/UTC", catchUp: "1h" }),
  ])
  let slotDone = () => {}
  const slotEnded = new Promise<void>((resolve) => (slotDone = resolve))
  let fired = () => {}
  const firing = new Promise<void>((resolve) => (fired = resolve))
  const platform: TestPlatform = await startTestPlatform({
    postgres,
    agents: [holder, caller, slotted],
    model: async ({ agent }) => {
      if (agent.id === slotted.id) {
        slotDone()
        return "Slot done"
      }
      if (agent.id === caller.id) {
        const slot = platform.runSlot(slotted.id, "2026-12-02T07:00:00Z")
        fired()
        return (await slot).run?.state ?? "no run"
      }
      await slotEnded
      return "Held"
    },
  })
  try {
    setSystemTime(new Date("2026-12-02T07:00:30Z"))
    // Two holders and the caller hold 3 of the 4 slots. The test starts a
    // third holder while the caller fires the slot.
    const first = [
      platform.start(holder.id),
      platform.start(holder.id),
      platform.start(caller.id),
    ]
    await firing
    const all = Promise.all([...first, platform.start(holder.id)])
    const stalled = new Promise<"stalled">((resolve) =>
      setTimeout(() => resolve("stalled"), 3000),
    )
    const runs = await Promise.race([all, stalled])
    expect(runs).not.toBe("stalled")
    if (runs === "stalled") return
    expect(runs.map((run) => run.resultSentence)).toEqual([
      "Held",
      "Held",
      "succeeded",
      "Held",
    ])
  } finally {
    try {
      await platform.close()
    } finally {
      setSystemTime()
    }
  }
})

// Bug: a slot with a date that does not parse throws after it took a run
// slot, and keeps it. After three such calls, a lone script that starts a
// run is told that no slot is free.
test("a slot with a bad date throws and takes no run slot", async () => {
  const waiter = (id: string) =>
    defineAgent({
      id,
      description: "Starts a run",
      model: "claude-haiku-5-5",
      pool: "api",
      triggers: [manual({})],
      tools: [],
      policy: {},
      budget: { usdPerMonth: 1, atBudget: "queue" },
      limits: { maxTurns: 2 },
      title: () => "Start",
      prompt: () => "Start.",
    })
  const [parent, child] = [waiter("parent"), waiter("child")]
  const platform: TestPlatform = await startTestPlatform({
    postgres,
    agents: [parent, child, dated],
    model: async ({ agent }) => {
      if (agent.id === child.id) return "Child done"
      return (await platform.start(child.id)).state
    },
  })
  try {
    for (let i = 0; i < 3; i += 1) {
      await expect(platform.runSlot(dated.id, "not a date")).rejects.toThrow(
        'The slot time "not a date" is not a valid date.',
      )
    }
    const run = await platform.start(parent.id)
    expect(run).toMatchObject({
      state: "succeeded",
      resultSentence: "succeeded",
    })
  } finally {
    await platform.close()
  }
})

// Bug: a script catches the failure of a tool that returns no errors and
// gives an answer, so the test passes, while production fails the run at
// that call.
test("a tool failure fails the run, also when the script catches it", async () => {
  const broken = defineTool({
    name: "probe.break",
    description: "Breaks.",
    effect: "read",
    input: z.object({}),
    handler: () => {
      throw new Error("The probe broke.")
    },
  })
  const breaker = defineAgent({
    id: "breaker",
    description: "Calls a tool that breaks",
    model: "claude-haiku-5-5",
    pool: "api",
    triggers: [manual({})],
    tools: [broken],
    policy: { "probe.break": "auto" },
    budget: { usdPerMonth: 1, atBudget: "queue" },
    limits: { maxTurns: 2 },
    title: () => "Break",
    prompt: () => "Break.",
  })
  const platform = await startTestPlatform({
    postgres,
    agents: [breaker],
    model: async ({ call }) => {
      try {
        await call("probe.break", {})
      } catch {
        // The script goes on, as a model could.
      }
      return "All good"
    },
  })
  try {
    const run = await platform.start(breaker.id)
    expect(run).toMatchObject({ state: "failed", failureKind: "tool" })
    expect(run.failureMessage).toContain("The probe broke.")
  } finally {
    await platform.close()
  }
})

// Bug: a script that never ends holds close(), so the whole test file hangs
// until its hook timeout, and a script that goes on calls tools after the stop.
// Bug: a start that is live or queued at close never settles, so a test that
// awaits it hangs.
test("close stops runs whose script never ends, settles their starts, and their later calls throw", async () => {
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
  // The platform runs 4 runs at once, so the fifth start stays queued.
  let entered = 0
  let allLive = () => {}
  const live = new Promise<void>((resolve) => (allLive = resolve))
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  let report: (value: { call: Promise<unknown> }) => void = () => {}
  const later = new Promise<{ call: Promise<unknown> }>(
    (resolve) => (report = resolve),
  )
  const platform = await startTestPlatform({
    postgres,
    agents: [stuck],
    model: async ({ call }) => {
      entered += 1
      if (entered === 4) allLive()
      await gate
      const pending = call("probe.read", {})
      report({ call: pending })
      return JSON.stringify(await pending)
    },
  })
  const starts = Array.from({ length: 5 }, () => platform.start(stuck.id))
  const settled = starts.map(() => false)
  for (const [index, start] of starts.entries()) {
    const mark = () => (settled[index] = true)
    start.then(mark, mark)
  }
  try {
    await live
    await platform.close()
    expect(settled).toEqual([true, true, true, true, true])
    for (const start of starts) {
      await expect(start).rejects.toThrow("closed before run")
    }
  } finally {
    release()
  }
  await expect((await later).call).rejects.toThrow("interrupted")
})
