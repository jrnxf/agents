import {
  initialRunView,
  reduceRunView,
  type RunView,
  type StreamStep,
  type SubagentEntry,
} from "@jrnxf/tiller/chat/client"
import { describe, expect, test } from "bun:test"

import {
  buildTranscript,
  headLine,
  liveTotals,
  runStateOf,
  type TranscriptItem,
} from "./transcript"
import { formatCost } from "./view"

import type { ApiRun, ApiTokens } from "@platform/http/api-types"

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
    partialCommand: null,
    commandShownAt: null,
    output: null,
    format: null,
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt: null,
    turn: null,
    openedAt: null,
    inputAt: null,
    callStartedAt: null,
    resultAt: null,
    usageAt: null,
    durationMs: 1_000,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    ranMs: 0,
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

// Each step is a model turn of its own.
function steps(count: number): StreamStep[] {
  return Array.from({ length: count }, (_, i) => step(i + 1, { turn: i + 1 }))
}

function apiRun(over: Partial<ApiRun> = {}): ApiRun {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    agentId: "echo",
    number: 4,
    state: "running",
    trigger: { kind: "manual", detail: null },
    retryOf: null,
    continues: null,
    chain: "chain-1",
    input: "alpha",
    title: "Echo alpha",
    pool: "api",
    resultSentence: null,
    label: null,
    model: null,
    effort: null,
    maxUsd: null,
    resultLevel: null,
    resultUrl: null,
    pullRequest: null,
    handoff: null,
    handoffFrom: null,
    modelPick: null,
    workspace: null,
    attachments: [],
    failedStep: null,
    failureMessage: null,
    failureKind: null,
    failureDetail: null,
    failureCause: null,
    hold: null,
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

function build(run: ApiRun, runView: RunView): TranscriptItem[] {
  return buildTranscript({ run, view: runView, now })
}

function head(run: ApiRun, runView: RunView) {
  return headLine({ run, view: runView, model: "claude-haiku-5-5", now })
}

function kinds(items: TranscriptItem[]): string[] {
  return items.map((item) =>
    item.type === "turn"
      ? `turn ${item.turn.steps.map((s) => s.step).join(",")}`
      : item.type,
  )
}

function asked(
  n: number,
  state: NonNullable<StreamStep["approval"]>["state"],
  status: StreamStep["status"],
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
      pullRequest: null,
      changes: null,
    },
  })
}

describe("headLine", () => {
  test("a scheduled run shows its slot", () => {
    const slotAt = new Date(2026, 10, 27, 7, 0).toISOString()
    const line = head(
      apiRun({
        trigger: {
          kind: "schedule",
          detail: { slot: "x", slotAt, late: false },
        },
        pool: "plan",
      }),
      view(),
    )
    expect(line.lead).toBe("Running")
    expect(line.model).toBe("Haiku")
    expect(line.pool).toBe("plan limits")
    expect(line.start).toBe("Schedule slot Fri 07:00")
  })

  test("a late scheduled run says when it started", () => {
    const slotAt = new Date(2026, 10, 27, 7, 0).toISOString()
    const startedAt = new Date(2026, 10, 27, 7, 4).toISOString()
    const line = head(
      apiRun({
        startedAt,
        trigger: {
          kind: "schedule",
          detail: { slot: "x", slotAt, late: true },
        },
        pool: "plan",
      }),
      view(),
    )
    expect(line.start).toBe("Schedule slot Fri 07:00, started late at 07:04")
  })

  test("a run that passed shows its time and cost", () => {
    const line = head(
      apiRun({
        state: "succeeded",
        costUsd: 0.18,
        endedAt: new Date(2026, 10, 27, 14, 4, 13).toISOString(),
      }),
      view({ steps: steps(1), state: "succeeded", ended: true }),
    )
    expect(line.lead).toBe("Run finished")
    // The values are the contract, not the words around them.
    expect(line.worked).toBe("4m 12s")
    expect(line.cost).toBe("$0.18")
  })

  test("the clock of a live run rounds down, like the work line", () => {
    const startedAt = now - 82_700
    const line = head(
      apiRun({ startedAt: new Date(startedAt).toISOString() }),
      view({ startedAt }),
    )
    expect(line.worked).toBe("1m 22s")
  })

  test("a live run counts from its row start, before and after its stream starts", () => {
    // Seen in a review: a page opened before the stream read "0s", and in a
    // replay the header dropped back as the stream started 4s after the row.
    const run = apiRun({ startedAt: new Date(now - 6_000).toISOString() })
    expect(head(run, view({ startedAt: null })).worked).toBe("6s")
    expect(head(run, view({ startedAt: now - 2_000 })).worked).toBe("6s")
  })

  test("the time of a run leaves out its waits for the owner", () => {
    const line = head(
      apiRun({ state: "succeeded", endedAt: new Date(now).toISOString() }),
      view({
        state: "succeeded",
        ended: true,
        startedAt: 0,
        endedAt: 90_000,
        waits: [{ from: 10_000, to: 70_000 }],
      }),
    )
    expect(line.worked).toBe("30s")
  })

  test("a run that asked at once shows how long it has waited", () => {
    const line = head(
      apiRun({
        state: "waiting",
        startedAt: new Date(now - 7 * 60_000).toISOString(),
      }),
      view({
        state: "waiting",
        startedAt: now - 7 * 60_000,
        waits: [{ from: now - 7 * 60_000 + 500, to: null }],
      }),
    )
    expect(line.short).toBe("Waiting")
    expect(line.clock).toBe("6m 59s")
    expect(line.worked).toBe("0s")
  })

  test("a run that passed with a tiny cost does not show zero", () => {
    const line = head(
      apiRun({
        state: "succeeded",
        costUsd: 0.0003,
        endedAt: new Date(2026, 10, 27, 14, 0, 3).toISOString(),
      }),
      view({ steps: steps(1), state: "succeeded", ended: true }),
    )
    expect(line.worked).toBe("2s")
    expect(line.cost).toBe("<$0.001")
  })

  test("a cancelled run says the step it was cancelled at", () => {
    const cancelled = apiRun({
      state: "cancelled",
      endedAt: new Date(2026, 10, 27, 14, 17, 0).toISOString(),
    })
    expect(
      head(
        cancelled,
        view({ state: "cancelled", cancelledAtStep: 2, ended: true }),
      ).lead,
    ).toBe("You cancelled the run at step 2")
    expect(
      head(cancelled, view({ state: "cancelled", ended: true })).lead,
    ).toBe("You cancelled the run")
  })
})

describe("buildTranscript", () => {
  test("the task comes before the turns", () => {
    const items = build(apiRun(), view({ steps: steps(2) }))
    expect(kinds(items)).toEqual(["user", "turn 1", "turn 2"])
    expect(items[0]).toMatchObject({ text: "alpha" })
    // A run with no text input has no task message.
    expect(kinds(build(apiRun({ input: { ref: "main" } }), view()))).toEqual([])
  })

  test("a steer message sits after the turn of the step it followed", () => {
    const items = build(
      apiRun(),
      view({
        steps: [
          step(1, { turn: 1 }),
          tool(2, "demo.read_note", { turn: 1 }),
          step(3, { turn: 3 }),
        ],
        steers: [
          { id: "a", text: "Before all.", afterStep: null, status: "read" },
          { id: "b", text: "Skip the blogs.", afterStep: 1, status: "read" },
        ],
      }),
    )
    expect(kinds(items)).toEqual(["user", "user", "turn 1,2", "user", "turn 3"])
    expect(items[3]).toMatchObject({ text: "Skip the blogs." })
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
      }),
    )
    expect(kinds(items)).toEqual(["user", "turn 1", "user", "turn 2", "user"])
    expect(items[2]).toEqual({ type: "user", id: "steer-c", text: "Read." })
    expect(items[4]).toEqual({
      type: "user",
      id: "steer-d",
      text: "Too late.",
      note: "Not delivered. The run ended first.",
    })
  })

  // Bug: the live check sent an image with a first message, a steer and a
  // follow-up, and no message showed its image.
  test("a sent message keeps its files, also one with no text", () => {
    const image = { id: "i1", name: "a.png", kind: "image" as const, bytes: 9 }
    const items = build(
      apiRun({
        input: "",
        attachments: [
          {
            ...image,
            mediaType: "image/png",
            width: 1,
            height: 1,
            removed: true,
          },
        ],
      }),
      view({
        steps: steps(1),
        steers: [
          {
            id: "a",
            text: "See this.",
            afterStep: 1,
            status: "read",
            attachments: [{ ...image, id: "i2" }],
          },
        ],
      }),
    )
    expect(items[0]).toMatchObject({
      id: "task",
      text: "",
      files: [{ ...image, removed: true }],
    })
    expect(items[2]).toMatchObject({ files: [{ ...image, id: "i2" }] })
  })

  test("a failed run marks the turn of its failed step", () => {
    const items = build(
      apiRun({
        state: "failed",
        failedStep: 2,
        failureMessage: "The tool demo.read_note failed.",
        endedAt: new Date(2026, 10, 27, 14, 1, 0).toISOString(),
      }),
      view({ steps: steps(2), state: "failed", ended: true }),
    )
    expect(kinds(items)).toEqual(["user", "turn 1", "turn 2"])
    expect(items[2]).toMatchObject({ failedStep: 2 })
    expect(items[1]).toMatchObject({ failedStep: null })
  })

  test("a run that failed at no step ends with the failure", () => {
    const items = build(
      apiRun({
        state: "failed",
        failedStep: null,
        failureMessage: "The run reached its turn limit.",
        endedAt: new Date(2026, 10, 27, 14, 1, 0).toISOString(),
      }),
      view({ steps: steps(1), state: "failed", ended: true }),
    )
    expect(items.at(-1)).toEqual({
      type: "failure",
      id: "failure",
      message: "The run reached its turn limit.",
    })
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
        steps: [
          step(1, { turn: 1, reused: true }),
          step(2, { turn: 2, reused: true }),
          step(3, { turn: 3 }),
        ],
      }),
    )
    expect(items[0]).toEqual({
      type: "marker",
      id: "retry",
      text: "Retry of run #211 from step 3 · steps 1 to 2 reused · Fri 14:00",
      link: { runId: failedId, number: 211 },
    })
    // A retry that waits for a slot still links the failed run.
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
      view({ state: null }),
    )
    expect(queued[0]).toMatchObject({
      text: "Retry of run #7 from the start · Fri 14:00",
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
        steps: steps(8),
        steers: [{ id: "a", text: "Go on.", afterStep: 6, status: "read" }],
        state: "succeeded",
        ended: true,
      }),
    )
    const ids = items.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe("the steps of a subagent", () => {
  const callsOf = (items: TranscriptItem[]) =>
    items.flatMap((item) => (item.type === "turn" ? item.turn.calls : []))
  const tree = (entries: SubagentEntry[]): unknown[] =>
    entries.map((e) =>
      e.kind !== "call"
        ? e.step.step
        : e.group.subagent.length === 0
          ? e.group.steps[0]?.step
          : [e.group.steps[0]?.step, tree(e.group.subagent)],
    )

  // Bug: the steps of a subagent showed in the main list, between the turns
  // of the main model (M4 8, E6).
  test("show on the rail of their Agent call, and make no turn of their own", () => {
    const child = (n: number) => tool(n, "Glob", { parentToolUseId: "toolu_3" })
    const all = [
      ...steps(2),
      tool(3, "Agent", { turn: 3 }),
      child(4),
      child(5),
      child(6),
      child(7),
      step(8, { turn: 8 }),
    ]
    const items = build(apiRun(), view({ steps: all }))
    expect(kinds(items).filter((k) => k.startsWith("turn"))).toEqual([
      "turn 1",
      "turn 2",
      "turn 3",
      "turn 8",
    ])
    const agent = callsOf(items).find((c) => c.toolName === "Agent")
    expect(tree(agent?.subagent ?? [])).toEqual([4, 5, 6, 7])
  })

  // Bug: the steps of a subagent that a subagent started showed nowhere.
  test("a subagent of a subagent is one more rail", () => {
    const all = [
      tool(1, "Agent", { turn: 1 }),
      tool(2, "Glob", { parentToolUseId: "toolu_1" }),
      tool(3, "Agent", { parentToolUseId: "toolu_1" }),
      tool(4, "Write", { parentToolUseId: "toolu_3" }),
      tool(5, "Read", { parentToolUseId: "toolu_1" }),
    ]
    const items = build(apiRun(), view({ steps: all }))
    const agent = callsOf(items).find((c) => c.toolName === "Agent")
    expect(tree(agent?.subagent ?? [])).toEqual([2, [3, [4]], 5])
  })

  // Bug: a call of a subagent that waited for the owner hid its approval
  // card in the list of the subagent, so the owner could not answer it.
  test("a call of a subagent that asks the owner shows in a turn", () => {
    const waits = {
      ...asked(5, "pending", "running"),
      parentToolUseId: "toolu_3",
    }
    const all = [
      ...steps(2),
      tool(3, "Agent", { turn: 3 }),
      tool(4, "Glob", { parentToolUseId: "toolu_3" }),
      waits,
    ]
    const shown = build(apiRun(), view({ steps: all })).flatMap((item) =>
      item.type === "turn" ? item.turn.steps.map((s) => s.step) : [],
    )
    expect(shown).toEqual([1, 2, 3, 5])
  })
})

describe("formats", () => {
  test("a cost below a tenth of a cent does not read as zero", () => {
    // Edge cases only: zero, the sub-cent step to three decimals and a tenth
    // of a cent.
    expect(formatCost(0)).toBe("$0.00")
    expect(formatCost(0.0042)).toBe("$0.004")
    expect(formatCost(0.0231)).toBe("$0.02")
    expect(formatCost(0.0003)).toBe("<$0.001")
    // Three decimals round $0.0097 up to a cent, so it takes the cent form.
    expect(formatCost(0.0097)).toBe("$0.01")
  })
})

describe("runStateOf", () => {
  test("the stream leads while the run row is not at its end", () => {
    expect(runStateOf(apiRun({ state: "queued" }), view({ state: null }))).toBe(
      "queued",
    )
    expect(
      runStateOf(apiRun({ state: "running" }), view({ state: "waiting" })),
    ).toBe("waiting")
    expect(
      runStateOf(apiRun({ state: "running" }), view({ state: "succeeded" })),
    ).toBe("succeeded")
  })

  test("a failure shows once the run row has it", () => {
    // Only the row names the failed step. Before it, the page showed a
    // failed run with its work closed and no retry for one frame.
    expect(
      runStateOf(apiRun({ state: "running" }), view({ state: "failed" })),
    ).toBe("running")
  })

  test("a run row at its end wins over the replay of the stream", () => {
    // The replay of a finished run passes through `running` on its way.
    expect(
      runStateOf(apiRun({ state: "succeeded" }), view({ state: "running" })),
    ).toBe("succeeded")
  })
})

describe("header numbers", () => {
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
        }),
      ),
    ).toEqual({ tokens: 125, costUsd: 0.004, heldUsd: 0 })
    // The result counts the side calls of the SDK, which have no step.
    const totals = liveTotals(
      apiRun({
        costUsd: 0.02,
        tokens: { ...zeroTokens, inputTokens: 900, outputTokens: 100 },
      }),
      view({
        steps: [step(1, { tokens: { ...zeroTokens, inputTokens: 100 } })],
        totalCostUsd: 0.004,
      }),
    )
    expect(totals).toEqual({ tokens: 1_000, costUsd: 0.02, heldUsd: 0 })
  })

  // Bug: the header cost of a live sandbox run counts the worst cost of each
  // open model request, so it drops between two requests ($3.51, $0.75,
  // $3.55) while a tool runs.
  test("the header cost drops between two model requests", () => {
    // The model proxy of a run with two model requests and a tool call
    // between them: request 1 opens, ends, the tool runs, request 2 opens,
    // ends.
    const lines: [spentUsd: number, heldUsd: number][] = [
      [0, 2.77],
      [0.75, 0],
      [0.75, 2.77],
      [0.78, 0],
    ]
    let live = view()
    const shown = lines.map(([spentUsd, heldUsd], index) => {
      const seq = index + 1
      live = reduceRunView(live, {
        event: "model.spend",
        id: seq,
        data: {
          seq,
          type: "model.spend",
          usd: spentUsd + heldUsd,
          spentUsd,
          heldUsd,
        },
      })
      const line = head(apiRun(), live)
      return [line.cost, line.costCeiling]
    })
    expect(shown).toEqual([
      ["$0.00", "$2.77"],
      ["$0.75", null],
      ["$0.75", "$3.52"],
      ["$0.78", null],
    ])
  })

  // Bug: the SDK estimate of a live sandbox run can sit under the spend that
  // the model proxy reported, so the header cost dropped to it.
  test("the header cost stays when a lower SDK estimate arrives", () => {
    const spend = reduceRunView(view(), {
      event: "model.spend",
      id: 1,
      data: {
        seq: 1,
        type: "model.spend",
        usd: 0.75,
        spentUsd: 0.75,
        heldUsd: 0,
      },
    })
    const estimate = reduceRunView(spend, {
      event: "cost",
      id: 2,
      data: {
        seq: 2,
        type: "cost",
        queryCostUsd: 0.7,
        totalCostUsd: 0.7,
        steps: [],
        estimate: true,
      },
    })
    expect(head(apiRun(), estimate).cost).toBe("$0.75")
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
      view({ totalCostUsd: 0.52 }),
    )
    expect(totals.costUsd).toBe(0.5)
  })
})
