import { describe, expect, test } from "bun:test"

import type { ApiRun, ApiTokens } from "@platform/http/api-types"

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
  modelName,
  retryDetailOf,
  runStateOf,
  stepTokenLabel,
  summarizeGroup,
  toolArgument,
  toolResultLine,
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
    text: "",
    input: null,
    output: null,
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
  test("a short run folds nothing", () => {
    expect(foldedCount(steps(0))).toBe(0)
    expect(foldedCount(steps(FOLD_KEEP + FOLD_CHUNK - 1))).toBe(0)
  })

  test("a long run folds whole chunks and keeps the newest steps", () => {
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
  test("each sentence of the effect is one line", () => {
    expect(
      effectLines("Sends 1 mail to the owner. Nothing else changes.")
    ).toEqual(["Sends 1 mail to the owner.", "Nothing else changes."])
  })

  test("one sentence is one line", () => {
    expect(effectLines("Writes a note to the notes of the owner.")).toEqual([
      "Writes a note to the notes of the owner.",
    ])
  })

  test("a line break starts a new line, and empty lines are gone", () => {
    expect(effectLines("Creates 1 issue\n\n  notifies 2 watchers ")).toEqual([
      "Creates 1 issue",
      "notifies 2 watchers",
    ])
  })

  test("a dot inside a number or before a small letter does not split", () => {
    expect(
      effectLines("Charges $1.50 for v2.1 of the plan. it stays.")
    ).toEqual(["Charges $1.50 for v2.1 of the plan. it stays."])
  })

  test("no effect has no line", () => {
    expect(effectLines(null)).toEqual([])
    expect(effectLines("  ")).toEqual([])
  })
})

describe("approvalCards", () => {
  test("a run with no call that waits has no card", () => {
    expect(approvalCards(steps(3))).toEqual(new Map())
  })

  test("each call of the turn that waits has a card", () => {
    // The SDK keeps the last deferred call of a turn and drops the others.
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

  test("after the last answer no card is left", () => {
    expect(
      approvalCards([
        asked(1, "approved", "dropped"),
        asked(2, "approved", "running"),
      ])
    ).toEqual(new Map())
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
    expect(group.lines).toEqual([
      { kind: "thinking", count: 1, durationMs: 500 },
      { kind: "tool", toolName: "demo.read_note", count: 2, durationMs: 500 },
      { kind: "tool", toolName: "demo.save_note", count: 1, durationMs: 100 },
      { kind: "text", count: 1, durationMs: 2_000 },
      { kind: "steer", count: 1 },
    ])
  })

  test("a group with no cost yet has a null cost", () => {
    expect(summarizeGroup([step(1), step(2)], 0).costUsd).toBeNull()
  })
})

describe("buildTranscript", () => {
  test("the start marker and the task come before the steps", () => {
    const items = build(apiRun(), view({ steps: steps(2) }))
    expect(kinds(items)).toEqual(["marker", "user", "step 1", "step 2"])
    expect(items[0]).toMatchObject({
      text: "Started by hand · Fri 14:00 · Haiku on API credits",
    })
    expect(items[1]).toMatchObject({ text: "alpha" })
  })

  test("the start marker names the trigger and the pool", () => {
    const items = build(
      apiRun({ trigger: { kind: "schedule", detail: null }, pool: "plan" }),
      view()
    )
    expect(items[0]).toMatchObject({
      text: "Started by schedule · Fri 14:00 · Haiku on plan limits",
    })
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

  test("a schedule detail of the wrong shape is ignored", () => {
    for (const detail of [
      "text",
      42,
      [1],
      { slotAt: 5, late: true },
      { slotAt: "not a date", late: true },
    ]) {
      const items = build(
        apiRun({ trigger: { kind: "schedule", detail }, pool: "plan" }),
        view()
      )
      expect(items[0]).toMatchObject({
        text: "Started by schedule · Fri 14:00 · Haiku on plan limits",
      })
    }
  })

  test("a run with no text input has no task message", () => {
    const items = build(apiRun({ input: { ref: "main" } }), view())
    expect(kinds(items)).toEqual(["marker"])
  })

  test("a queued run says that it waits for a slot", () => {
    const items = build(apiRun({ state: "queued", startedAt: null }), {
      ...initialRunView(),
    })
    expect(kinds(items)).toEqual(["marker", "user"])
    expect(items[0]).toMatchObject({ text: "Queued · Fri 14:00" })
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

  test("an unfolded run shows every step", () => {
    const all = steps(FOLD_KEEP + FOLD_CHUNK + 1)
    const items = build(apiRun(), view({ steps: all }), true)
    expect(kinds(items).filter((k) => k === "group")).toEqual([])
    expect(items.filter((i) => i.type === "step")).toHaveLength(all.length)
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

  test("a steer message inside the fold is counted in the group", () => {
    const all = steps(FOLD_KEEP + FOLD_CHUNK)
    const items = build(
      apiRun(),
      view({
        steps: all,
        steers: [
          { id: "a", text: "Skip the blogs.", afterStep: 1, status: "read" },
          // Not in the transcript, so not in the count.
          { id: "b", text: "Never mind.", afterStep: 1, status: "removed" },
        ],
      })
    )
    expect(kinds(items).filter((k) => k === "user")).toHaveLength(1)
    const group = items.find((i) => i.type === "group")
    expect(group?.type === "group" && group.group.lines.at(-1)).toEqual({
      kind: "steer",
      count: 1,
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
    expect(items.at(-1)).toMatchObject({
      type: "marker",
      text: "Run finished · 4m 12s · $0.18",
    })
  })

  test("a cancelled run ends with a marker", () => {
    const items = build(
      apiRun({
        state: "cancelled",
        endedAt: new Date(2026, 10, 27, 14, 17, 0).toISOString(),
      }),
      view({ steps: steps(1), state: "cancelled", ended: true })
    )
    expect(items.at(-1)).toMatchObject({
      type: "marker",
      text: "You cancelled the run · Fri 14:17",
    })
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
  })

  test("a retry from the start, and a retry from step 2", () => {
    const retry = (detail: ApiRun["trigger"]["detail"]) =>
      build(
        apiRun({
          trigger: { kind: "retry", detail },
          retryOf: "22222222-2222-4222-8222-222222222222",
        }),
        view()
      )[0]
    expect(
      retry({ from: "start", retryOfNumber: 7, step: null, reusedSteps: [] })
    ).toMatchObject({ text: "Retry of run #7 from the start · Fri 14:00" })
    expect(
      retry({ from: "step", retryOfNumber: 7, step: 2, reusedSteps: [1] })
    ).toMatchObject({
      text: "Retry of run #7 from step 2 · step 1 reused · Fri 14:00",
    })
    expect(
      retry({ from: "step", retryOfNumber: 7, step: 1, reusedSteps: [] })
    ).toMatchObject({ text: "Retry of run #7 from step 1 · Fri 14:00" })
  })

  test("a retry detail of the wrong shape gives the plain retry marker", () => {
    for (const detail of [
      null,
      "step",
      { from: "middle", retryOfNumber: 7, step: 2, reusedSteps: [1] },
      { from: "step", retryOfNumber: 7, step: null, reusedSteps: [] },
      { from: "start", retryOfNumber: 7, step: 2, reusedSteps: [] },
      { from: "step", retryOfNumber: 0, step: 2, reusedSteps: [1] },
      { from: "step", retryOfNumber: 7, step: 2, reusedSteps: ["1"] },
    ]) {
      const run = apiRun({ trigger: { kind: "retry", detail } })
      expect(retryDetailOf(run)).toBeNull()
      expect(build(run, view())[0]).toEqual({
        type: "marker",
        id: "start",
        text: "Started as a retry · Fri 14:00 · Haiku on API credits",
      })
    }
  })

  test("a queued retry waits for a slot and still links the failed run", () => {
    const items = build(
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
        retryOf: "22222222-2222-4222-8222-222222222222",
      }),
      view({ state: null })
    )
    expect(items[0]).toMatchObject({
      text: "Queued · Fri 14:00",
      link: { runId: "22222222-2222-4222-8222-222222222222", number: 7 },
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

describe("formats", () => {
  test("a step duration has one decimal below a minute", () => {
    expect(formatStepDuration(0)).toBe("0.0s")
    expect(formatStepDuration(240)).toBe("0.2s")
    expect(formatStepDuration(31_020)).toBe("31.0s")
    expect(formatStepDuration(59_960)).toBe("1m 00s")
    expect(formatStepDuration(132_400)).toBe("2m 12s")
    expect(formatStepDuration(1_289_000)).toBe("21m 29s")
  })

  test("a step cost keeps small amounts readable", () => {
    expect(formatStepCost(null)).toBe("")
    expect(formatStepCost(0)).toBe("no cost")
    expect(formatStepCost(0.00021)).toBe("<$0.001")
    expect(formatStepCost(0.0034)).toBe("$0.003")
    expect(formatStepCost(0.11)).toBe("$0.11")
  })

  test("an amount below a tenth of a cent does not read as zero", () => {
    expect(formatAmount(0)).toBe("$0.00")
    expect(formatAmount(0.0003)).toBe("<$0.001")
    expect(formatAmount(0.004)).toBe("$0.004")
    expect(formatAmount(0.18)).toBe("$0.18")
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
  })

  test("the token line of a later block of the call has output only", () => {
    expect(stepTokenLabel({ ...zeroTokens, outputTokens: 56 })).toEqual({
      input: 0,
      text: "56 out",
    })
    expect(stepTokenLabel(null)).toBeNull()
  })

  test("the model name is the family word, or the id", () => {
    expect(modelName("claude-haiku-5-5")).toBe("Haiku")
    expect(modelName("claude-opus-5-5")).toBe("Opus")
    expect(modelName("haiku")).toBe("Haiku")
    expect(modelName("some-model")).toBe("some-model")
  })

  test("the tool argument is the first plain value of the input", () => {
    expect(toolArgument({ name: "groceries", limit: 3 })).toBe("groceries")
    expect(toolArgument({ limit: 3 })).toBe("3")
    expect(toolArgument({ list: ["a"], name: "b" })).toBe("b")
    expect(toolArgument({ list: ["a"] })).toBe("")
    expect(toolArgument(null)).toBe("")
  })

  test("the tool result line is the first line, cut short", () => {
    expect(toolResultLine("Note groceries: eggs.\nMore.")).toBe(
      "Note groceries: eggs."
    )
    expect(toolResultLine("  \n\nSecond line")).toBe("Second line")
    expect(toolResultLine("x".repeat(80))).toBe(`${"x".repeat(47)}…`)
    expect(toolResultLine(null)).toBe("")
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

  test("a live run counts the tokens of its steps", () => {
    const totals = liveTotals(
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
    expect(totals).toEqual({ tokens: 125, costUsd: 0.004 })
  })

  test("a stored total that is larger wins", () => {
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
})
