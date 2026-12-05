import { describe, expect, test } from "bun:test"

import type { ApiRun, ApiTokens } from "@platform/http/api-types"

import { formatCost } from "./view"
import { initialRunView, type RunView, type StreamStep } from "./sse"
import {
  FOLD_CHUNK,
  FOLD_KEEP,
  approvalCards,
  buildTranscript,
  contextTokens,
  effectLines,
  foldTarget,
  foldedCount,
  formatAmount,
  formatStepCost,
  formatStepDuration,
  liveTotals,
  runStateOf,
  stepTokenLabel,
  summarizeGroup,
  type SubagentStep,
  type TranscriptItem,
} from "./transcript"

const zeroTokens: ApiTokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

function step(n: number, over: Partial<StreamStep> = {}): StreamStep {
  return {
    step: n,
    kind: "text",
    status: "done",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    text: "",
    input: null,
    output: null,
    format: null,
    liveOutput: null,
    limitSec: null,
    isError: false,
    startedAt: null,
    durationMs: 1_000,
    tokens: null,
    costUsd: null,
    approval: null,
    reused: false,
    ...over,
  }
}

function tool(n: number, name: string, over: Partial<StreamStep> = {}) {
  return step(n, {
    kind: "tool",
    toolName: name,
    toolUseId: `toolu_${n}`,
    ...over,
  })
}

function steps(count: number): StreamStep[] {
  return Array.from({ length: count }, (_, i) => step(i + 1))
}

function apiRun(over: Partial<ApiRun> = {}): ApiRun {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    agentId: "echo",
    number: 4,
    state: "running",
    trigger: { kind: "manual", detail: null },
    retryOf: null,
    input: "alpha",
    title: "Echo alpha",
    pool: "api",
    resultSentence: null,
    foldLabel: null,
    resultUrl: null,
    workspace: null,
    failedStep: null,
    failureMessage: null,
    failureKind: null,
    failureDetail: null,
    costUsd: 0,
    tokens: zeroTokens,
    createdAt: new Date(2026, 10, 27, 14, 0, 0).toISOString(),
    startedAt: new Date(2026, 10, 27, 14, 0, 1).toISOString(),
    endedAt: null,
    ...over,
  }
}

function view(over: Partial<RunView> = {}): RunView {
  return { ...initialRunView(), state: "running", ...over }
}

// Friday 27 November 2026, 15:00 local time.
const now = new Date(2026, 10, 27, 15, 0, 0).getTime()

function build(
  run: ApiRun,
  runView: RunView,
  unfolded = false
): TranscriptItem[] {
  return buildTranscript({
    run,
    view: runView,
    model: "claude-haiku-5-5",
    folded: unfolded ? 0 : foldTarget(run, runView),
    now,
  })
}

function kinds(items: TranscriptItem[]): string[] {
  return items.map((item) =>
    item.type === "step" ? `step ${item.step.step}` : item.type
  )
}

describe("foldedCount", () => {
  test("a long run folds whole chunks and keeps the newest steps", () => {
    expect(foldedCount(steps(0))).toBe(0)
    expect(foldedCount(steps(FOLD_KEEP + FOLD_CHUNK - 1))).toBe(0)
    expect(foldedCount(steps(FOLD_KEEP + FOLD_CHUNK))).toBe(FOLD_CHUNK)
    // The fold line does not move for each new step, only for each chunk.
    expect(foldedCount(steps(FOLD_KEEP + 2 * FOLD_CHUNK - 1))).toBe(FOLD_CHUNK)
    expect(foldedCount(steps(FOLD_KEEP + 2 * FOLD_CHUNK))).toBe(2 * FOLD_CHUNK)
  })

  test("a step that runs never folds", () => {
    const all = steps(FOLD_KEEP + 2 * FOLD_CHUNK)
    all[2] = step(3, { status: "running", durationMs: null })
    expect(foldedCount(all)).toBe(2)
  })

  test("a call that waits for the answer of the owner never folds", () => {
    const all = steps(FOLD_KEEP + 2 * FOLD_CHUNK)
    // The SDK dropped this call of the turn, so it does not run, but its
    // approval card still needs its answer.
    all[1] = tool(2, "demo.save_note", {
      status: "dropped",
      approval: {
        id: "22222222-2222-4222-8222-222222222222",
        toolName: "demo.save_note",
        toolUseId: "toolu_2",
        input: { title: "trip" },
        state: "pending",
        question: "Save the note?",
        effect: "Writes a note.",
        fields: [],
        body: null,
        reason: null,
        note: null,
        calls: 1,
      },
    })
    expect(foldedCount(all)).toBe(1)
  })
})

function asked(
  n: number,
  state: NonNullable<StreamStep["approval"]>["state"],
  status: StreamStep["status"]
): StreamStep {
  return tool(n, "demo.save_note", {
    status,
    durationMs: status === "running" ? null : 1_000,
    approval: {
      id: `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`,
      toolName: "demo.save_note",
      toolUseId: `toolu_${n}`,
      input: { title: "trip" },
      state,
      question: "Save the note?",
      effect: "Writes a note.",
      fields: [],
      body: null,
      reason: null,
      note: null,
      calls: 1,
    },
  })
}

describe("effectLines", () => {
  test("an effect splits at a sentence or a line break, but not at a dot inside a number", () => {
    expect(
      effectLines("Sends 1 mail to the owner. Nothing else changes.")
    ).toEqual(["Sends 1 mail to the owner.", "Nothing else changes."])
    expect(effectLines("Creates 1 issue\n\n  notifies 2 watchers ")).toEqual([
      "Creates 1 issue",
      "notifies 2 watchers",
    ])
    expect(effectLines(null)).toEqual([])
    expect(effectLines("  ")).toEqual([])
    expect(
      effectLines("Charges $1.50 for v2.1 of the plan. it stays.")
    ).toEqual(["Charges $1.50 for v2.1 of the plan. it stays."])
  })
})

describe("approvalCards", () => {
  test("each call of the turn that waits has a card", () => {
    // The SDK keeps the last deferred call of a turn and drops the others.
    expect(approvalCards(steps(3))).toEqual(new Map())
    const cards = approvalCards([
      step(1),
      asked(2, "pending", "dropped"),
      asked(3, "pending", "running"),
    ])
    expect(cards).toEqual(
      new Map([
        [2, "open"],
        [3, "open"],
      ])
    )
  })

  test("an answered call keeps its card while the run waits for the others", () => {
    const cards = approvalCards([
      asked(1, "approved", "dropped"),
      asked(2, "denied", "dropped"),
      asked(3, "pending", "running"),
    ])
    expect(cards).toEqual(
      new Map([
        [1, "answered"],
        [2, "answered"],
        [3, "open"],
      ])
    )
    // After the last answer no card is left.
    expect(
      approvalCards([
        asked(1, "approved", "dropped"),
        asked(2, "approved", "running"),
      ])
    ).toEqual(new Map())
  })

  test("the calls of an earlier wait have no card", () => {
    const cards = approvalCards([
      // The first wait: the owner answered, and the kept call ran.
      asked(1, "approved", "dropped"),
      asked(2, "approved", "done"),
      step(3),
      // The second wait.
      asked(4, "approved", "dropped"),
      asked(5, "pending", "running"),
    ])
    expect(cards).toEqual(
      new Map([
        [4, "answered"],
        [5, "open"],
      ])
    )
  })

  test("an approval that the end of the run marked has no card", () => {
    expect(
      approvalCards([
        asked(1, "not_used", "dropped"),
        asked(2, "cancelled", "running"),
      ])
    ).toEqual(new Map())
  })
})

describe("summarizeGroup", () => {
  test("the totals and one line for each kind of work", () => {
    const group = summarizeGroup(
      [
        step(2, {
          kind: "thinking",
          durationMs: 500,
          costUsd: 0.001,
          tokens: { ...zeroTokens, inputTokens: 100, outputTokens: 20 },
        }),
        tool(3, "demo.read_note", { durationMs: 200, costUsd: 0.002 }),
        tool(4, "demo.read_note", { durationMs: 300 }),
        tool(5, "demo.save_note", { durationMs: 100 }),
        step(6, {
          durationMs: 2_000,
          tokens: {
            ...zeroTokens,
            inputTokens: 10,
            outputTokens: 5,
            cacheReadTokens: 1_000,
            cacheCreationTokens: 50,
          },
        }),
      ],
      1
    )
    expect(group.first).toBe(2)
    expect(group.last).toBe(6)
    expect(group.durationMs).toBe(3_100)
    expect(group.costUsd).toBeCloseTo(0.003)
    expect(group.tokens).toBe(1_185)
    expect(summarizeGroup([step(1), step(2)], 0).costUsd).toBeNull()
    expect(group.lines).toEqual([
      { kind: "thinking", count: 1, durationMs: 500 },
      { kind: "tool", toolName: "demo.read_note", count: 2, durationMs: 500 },
      { kind: "tool", toolName: "demo.save_note", count: 1, durationMs: 100 },
      { kind: "text", count: 1, durationMs: 2_000 },
      { kind: "steer", count: 1 },
    ])
  })
})

describe("buildTranscript", () => {
  test("the start marker and the task come before the steps", () => {
    const items = build(apiRun(), view({ steps: steps(2) }))
    expect(kinds(items)).toEqual(["marker", "user", "step 1", "step 2"])
    expect(items[0]).toMatchObject({ type: "marker", id: "start" })
    expect(items[1]).toMatchObject({ text: "alpha" })
    // A run with no text input has no task message.
    expect(kinds(build(apiRun({ input: { ref: "main" } }), view()))).toEqual([
      "marker",
    ])
  })

  test("a scheduled run shows its slot", () => {
    const slotAt = new Date(2026, 10, 27, 7, 0).toISOString()
    const items = build(
      apiRun({
        trigger: {
          kind: "schedule",
          detail: { slot: "x", slotAt, late: false },
        },
        pool: "plan",
      }),
      view()
    )
    expect(items[0]).toMatchObject({
      text: "Started by schedule · slot Fri 07:00 · Haiku on plan limits",
    })
  })

  test("a late scheduled run says when it started", () => {
    const slotAt = new Date(2026, 10, 27, 7, 0).toISOString()
    const startedAt = new Date(2026, 10, 27, 7, 4).toISOString()
    const items = build(
      apiRun({
        startedAt,
        trigger: {
          kind: "schedule",
          detail: { slot: "x", slotAt, late: true },
        },
        pool: "plan",
      }),
      view()
    )
    expect(items[0]).toMatchObject({
      text: "Started by schedule · slot Fri 07:00 · started late at 07:04 · Haiku on plan limits",
    })
  })

  test("the earlier steps of a long run are one group", () => {
    const all = steps(FOLD_KEEP + FOLD_CHUNK + 1)
    const items = build(apiRun(), view({ steps: all }))
    expect(kinds(items)).toEqual([
      "marker",
      "user",
      "group",
      ...all.slice(FOLD_CHUNK).map((s) => `step ${s.step}`),
    ])
    const group = items[2]
    expect(group?.type === "group" && group.group.last).toBe(FOLD_CHUNK)
    // Unfolded, the same run shows every step.
    const open = build(apiRun(), view({ steps: all }), true)
    expect(open.some((i) => i.type === "group")).toBe(false)
    expect(open.filter((i) => i.type === "step")).toHaveLength(all.length)
  })

  test("a fold that the view holds back keeps the later steps in view", () => {
    // The owner scrolled up at 8 steps. The run is at 12, and the fold stays.
    const all = steps(FOLD_KEEP + 2 * FOLD_CHUNK)
    const items = buildTranscript({
      run: apiRun(),
      view: view({ steps: all }),
      model: null,
      folded: FOLD_CHUNK,
      now,
    })
    expect(kinds(items).slice(2, 4)).toEqual([
      "group",
      `step ${FOLD_CHUNK + 1}`,
    ])
  })

  test("a steer message sits after the step it followed", () => {
    const items = build(
      apiRun(),
      view({
        steps: steps(3),
        steers: [
          { id: "a", text: "Before all.", afterStep: null, status: "read" },
          { id: "b", text: "Skip the blogs.", afterStep: 2, status: "read" },
        ],
      })
    )
    expect(kinds(items)).toEqual([
      "marker",
      "user",
      "user",
      "step 1",
      "step 2",
      "user",
      "step 3",
    ])
    expect(items[5]).toMatchObject({ text: "Skip the blogs." })
  })

  test("only a message that the model read or never got is in the transcript", () => {
    const items = build(
      apiRun(),
      view({
        steps: steps(2),
        steers: [
          { id: "a", text: "Queued.", afterStep: 1, status: "queued" },
          { id: "b", text: "Never mind.", afterStep: 1, status: "removed" },
          { id: "c", text: "Read.", afterStep: 1, status: "read" },
          { id: "d", text: "Too late.", afterStep: 2, status: "dropped" },
        ],
      })
    )
    expect(kinds(items)).toEqual([
      "marker",
      "user",
      "step 1",
      "user",
      "step 2",
      "user",
    ])
    expect(items[3]).toEqual({ type: "user", id: "steer-c", text: "Read." })
    expect(items[5]).toEqual({
      type: "user",
      id: "steer-d",
      text: "Too late.",
      note: "Not delivered. The run ended first.",
    })
  })

  test("a run that passed ends with its time and cost", () => {
    const items = build(
      apiRun({
        state: "succeeded",
        costUsd: 0.18,
        endedAt: new Date(2026, 10, 27, 14, 4, 13).toISOString(),
      }),
      view({ steps: steps(1), state: "succeeded", ended: true })
    )
    const end = items.at(-1)
    expect(end?.type).toBe("marker")
    // The values are the contract, not the words around them.
    const text = end?.type === "marker" ? end.text : ""
    expect(text).toContain("4m 12s")
    expect(text).toContain("$0.18")
  })

  test("a cancelled run says the step it was cancelled at", () => {
    const items = build(
      apiRun({
        state: "cancelled",
        endedAt: new Date(2026, 10, 27, 14, 17, 0).toISOString(),
      }),
      view({
        steps: steps(2),
        state: "cancelled",
        cancelledAtStep: 2,
        ended: true,
      })
    )
    expect(items.at(-1)).toMatchObject({
      type: "marker",
      text: "You cancelled the run at step 2 · Fri 14:17",
    })
    // With no step known, the marker still ends the run.
    const plain = build(
      apiRun({
        state: "cancelled",
        endedAt: new Date(2026, 10, 27, 14, 17, 0).toISOString(),
      }),
      view({ steps: steps(1), state: "cancelled", ended: true })
    )
    expect(plain.at(-1)).toMatchObject({
      type: "marker",
      text: "You cancelled the run · Fri 14:17",
    })
  })

  test("a failed run marks its failed step", () => {
    const items = build(
      apiRun({
        state: "failed",
        failedStep: 2,
        failureMessage: "The tool demo.read_note failed.",
        endedAt: new Date(2026, 10, 27, 14, 1, 0).toISOString(),
      }),
      view({ steps: steps(2), state: "failed", ended: true })
    )
    expect(kinds(items)).toEqual(["marker", "user", "step 1", "step 2"])
    expect(items[3]).toMatchObject({ failed: true })
    expect(items[2]).toMatchObject({ failed: false })
  })

  test("a run that passed with a tiny cost does not end at zero", () => {
    const items = build(
      apiRun({
        state: "succeeded",
        costUsd: 0.0003,
        endedAt: new Date(2026, 10, 27, 14, 0, 3).toISOString(),
      }),
      view({ steps: steps(1), state: "succeeded", ended: true })
    )
    expect(items.at(-1)).toMatchObject({
      text: "Run finished · 0m 02s · <$0.001",
    })
  })

  test("a run that failed at no step ends with the failure", () => {
    const items = build(
      apiRun({
        state: "failed",
        failedStep: null,
        failureMessage: "The run reached its turn limit.",
        endedAt: new Date(2026, 10, 27, 14, 1, 0).toISOString(),
      }),
      view({ steps: steps(1), state: "failed", ended: true })
    )
    expect(items.at(-1)).toEqual({
      type: "failure",
      id: "failure",
      message: "The run reached its turn limit.",
    })
  })

  test("the failed step of a long run stays out of the fold", () => {
    const all = steps(FOLD_KEEP + FOLD_CHUNK)
    const items = build(
      apiRun({ state: "failed", failedStep: 2, endedAt: null }),
      view({ steps: all, state: "failed", ended: true })
    )
    expect(kinds(items)).toContain("step 2")
  })

  test("a retry from the step names the failed run and the reused steps", () => {
    const failedId = "22222222-2222-4222-8222-222222222222"
    const run = apiRun({
      trigger: {
        kind: "retry",
        detail: {
          from: "step",
          retryOfNumber: 211,
          step: 3,
          reusedSteps: [1, 2],
        },
      },
      retryOf: failedId,
    })
    const items = build(
      run,
      view({
        steps: [step(1, { reused: true }), step(2, { reused: true }), step(3)],
      })
    )
    expect(items[0]).toEqual({
      type: "marker",
      id: "start",
      text: "Retry of run #211 from step 3 · steps 1 to 2 reused · Fri 14:00",
      link: { runId: failedId, number: 211 },
    })
    const reused = items.flatMap((item) =>
      item.type === "step" ? [[item.step.step, item.step.reused]] : []
    )
    expect(reused).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ])
    // A retry from the start has no reused steps. A retry that waits for a
    // slot still links the failed run.
    const queued = build(
      apiRun({
        state: "queued",
        startedAt: null,
        trigger: {
          kind: "retry",
          detail: {
            from: "start",
            retryOfNumber: 7,
            step: null,
            reusedSteps: [],
          },
        },
        retryOf: failedId,
      }),
      view({ state: null })
    )
    expect(queued[0]).toMatchObject({
      text: "Queued · Fri 14:00",
      link: { runId: failedId, number: 7 },
    })
  })

  test("each item has its own id", () => {
    const items = build(
      apiRun({
        state: "succeeded",
        endedAt: new Date(2026, 10, 27, 14, 4, 13).toISOString(),
      }),
      view({
        steps: steps(FOLD_KEEP + FOLD_CHUNK),
        steers: [{ id: "a", text: "Go on.", afterStep: 6, status: "read" }],
        state: "succeeded",
        ended: true,
      })
    )
    const ids = items.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe("the steps of a subagent", () => {
  // Bug: the steps of a subagent showed in the main list, between the steps
  // of the main loop, and pushed them out of the fold (M4 8, E6).
  test("show under their Agent call, and the fold counts only the main loop", () => {
    const child = (n: number) => tool(n, "Glob", { parentToolUseId: "toolu_3" })
    const all = [
      ...steps(2),
      tool(3, "Agent"),
      child(4),
      child(5),
      child(6),
      child(7),
      step(8),
    ]
    const items = build(apiRun(), view({ steps: all }))
    expect(kinds(items)).toEqual([
      "marker",
      "user",
      "step 1",
      "step 2",
      "step 3",
      "step 8",
    ])
    const agent = items.find((i) => i.type === "step" && i.step.step === 3)
    expect(
      agent?.type === "step" ? agent.subagent.map((c) => c.step.step) : []
    ).toEqual([4, 5, 6, 7])
  })

  // Bug: the steps of a subagent that a subagent started showed nowhere.
  test("a subagent of a subagent shows under its own Agent call", () => {
    const all = [
      tool(1, "Agent"),
      tool(2, "Glob", { parentToolUseId: "toolu_1" }),
      tool(3, "Agent", { parentToolUseId: "toolu_1" }),
      tool(4, "Write", { parentToolUseId: "toolu_3" }),
      tool(5, "Read", { parentToolUseId: "toolu_1" }),
    ]
    const items = build(apiRun(), view({ steps: all }))
    const agent = items.find((i) => i.type === "step" && i.step.step === 1)
    const tree = (list: SubagentStep[]): unknown[] =>
      list.map((c) =>
        c.subagent.length === 0 ? c.step.step : [c.step.step, tree(c.subagent)]
      )
    expect(agent?.type === "step" ? tree(agent.subagent) : []).toEqual([
      2,
      [3, [4]],
      5,
    ])
  })

  // Bug: a call of a subagent that waited for the owner hid its approval
  // card in the list of the subagent, so the owner could not answer it.
  test("a call of a subagent that asks the owner shows in the main list", () => {
    const waits = {
      ...asked(5, "pending", "running"),
      parentToolUseId: "toolu_3",
    }
    const all = [
      ...steps(2),
      tool(3, "Agent"),
      tool(4, "Glob", { parentToolUseId: "toolu_3" }),
      waits,
    ]
    expect(kinds(build(apiRun(), view({ steps: all })))).toEqual([
      "marker",
      "user",
      "step 1",
      "step 2",
      "step 3",
      "step 5",
    ])
  })
})

describe("formats", () => {
  test("a step duration has one decimal below a minute", () => {
    expect(formatStepDuration(0)).toBe("0.0s")
    expect(formatStepDuration(240)).toBe("0.2s")
    expect(formatStepDuration(31_020)).toBe("31.0s")
    expect(formatStepDuration(59_960)).toBe("1m 00s")
    expect(formatStepDuration(132_400)).toBe("2m 12s")
    expect(formatStepDuration(1_289_000)).toBe("21m 29s")
  })

  test("a cost below a tenth of a cent does not read as zero, in all three formatters", () => {
    // Edge cases only: zero, the sub-cent step to three decimals, a tenth of
    // a cent, and the step cost with no value.
    expect(formatCost(0)).toBe("$0.00")
    expect(formatCost(0.0042)).toBe("$0.004")
    expect(formatCost(0.0231)).toBe("$0.02")
    expect(formatAmount(0)).toBe("$0.00")
    expect(formatAmount(0.0003)).toBe("<$0.001")
    expect(formatAmount(0.004)).toBe("$0.004")
    expect(formatStepCost(null)).toBe("")
    expect(formatStepCost(0)).toBe("no cost")
    expect(formatStepCost(0.00021)).toBe("<$0.001")
    expect(formatStepCost(0.0034)).toBe("$0.003")
  })

  test("the token line of a model call has input and output", () => {
    expect(
      stepTokenLabel({
        ...zeroTokens,
        inputTokens: 2,
        cacheReadTokens: 30_000,
        cacheCreationTokens: 6_898,
        outputTokens: 1_960,
      })
    ).toEqual({ input: 36_900, text: "36,900 in · 1,960 out" })
    // A later block of the call has output only.
    expect(stepTokenLabel({ ...zeroTokens, outputTokens: 56 })).toEqual({
      input: 0,
      text: "56 out",
    })
    expect(stepTokenLabel(null)).toBeNull()
  })
})

describe("runStateOf", () => {
  test("the stream leads while the run row is not at its end", () => {
    expect(runStateOf(apiRun({ state: "queued" }), view({ state: null }))).toBe(
      "queued"
    )
    expect(
      runStateOf(apiRun({ state: "running" }), view({ state: "waiting" }))
    ).toBe("waiting")
    expect(
      runStateOf(apiRun({ state: "running" }), view({ state: "succeeded" }))
    ).toBe("succeeded")
  })

  test("a run row at its end wins over the replay of the stream", () => {
    // The replay of a finished run passes through `running` on its way.
    expect(
      runStateOf(apiRun({ state: "succeeded" }), view({ state: "running" }))
    ).toBe("succeeded")
  })
})

describe("header numbers", () => {
  test("the context is the input of the newest model call", () => {
    expect(contextTokens([])).toBeNull()
    expect(
      contextTokens([
        step(1, {
          tokens: { ...zeroTokens, inputTokens: 2, cacheCreationTokens: 1_561 },
        }),
        tool(2, "demo.read_note", {
          tokens: { ...zeroTokens, outputTokens: 20 },
        }),
        step(3, {
          tokens: {
            ...zeroTokens,
            inputTokens: 2,
            cacheReadTokens: 1_561,
            cacheCreationTokens: 101,
          },
        }),
        step(4, { tokens: { ...zeroTokens, outputTokens: 9 } }),
      ])
    ).toBe(1_664)
  })

  test("a live run counts its steps, and a stored total that is larger wins", () => {
    expect(
      liveTotals(
        apiRun(),
        view({
          steps: [
            step(1, {
              tokens: { ...zeroTokens, inputTokens: 100, outputTokens: 20 },
            }),
            step(2, { tokens: { ...zeroTokens, outputTokens: 5 } }),
          ],
          totalCostUsd: 0.004,
        })
      )
    ).toEqual({ tokens: 125, costUsd: 0.004 })
    // The result counts the side calls of the SDK, which have no step.
    const totals = liveTotals(
      apiRun({
        costUsd: 0.02,
        tokens: { ...zeroTokens, inputTokens: 900, outputTokens: 100 },
      }),
      view({
        steps: [step(1, { tokens: { ...zeroTokens, inputTokens: 100 } })],
        totalCostUsd: 0.004,
      })
    )
    expect(totals).toEqual({ tokens: 1_000, costUsd: 0.02 })
  })

  // Bug: a sandbox run that is cancelled with a request open shows the worst
  // cost of that request for good, as its last live figure.
  test("an ended run shows its stored cost", () => {
    const totals = liveTotals(
      apiRun({
        state: "cancelled",
        endedAt: "2026-11-27T15:00:00.000Z",
        costUsd: 0.5,
      }),
      view({ totalCostUsd: 0.52 })
    )
    expect(totals.costUsd).toBe(0.5)
  })
})
