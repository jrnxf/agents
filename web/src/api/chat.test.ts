import {
  initialRunView,
  type RunView,
  type StreamStep,
} from "@jrnxf/agents/chat/client"
import { expect, test } from "bun:test"

import {
  chatParts,
  chatTranscript,
  earlierRunOf,
  type MissingRun,
} from "./chat"
import { ApiRequestError } from "./client"
import { buildTranscript, type TranscriptItem } from "./transcript"

import type { ApiChainRun, ApiRun } from "@platform/http/api-types"

function step(n: number, over: Partial<StreamStep> = {}): StreamStep {
  return {
    step: n,
    kind: "text",
    status: "done",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    text: `step ${n}`,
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
    turn: n,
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

function apiRun(over: Partial<ApiRun> & Pick<ApiRun, "id">): ApiRun {
  return {
    agentId: "coding-agent",
    number: 4,
    state: "succeeded",
    trigger: { kind: "manual", detail: null },
    retryOf: null,
    continues: null,
    chain: "run-4",
    input: "Fix the flaky cart test",
    title: "Fix the flaky cart test",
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
    tokens: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    createdAt: new Date(2026, 11, 5, 14, 0, 0).toISOString(),
    startedAt: new Date(2026, 11, 5, 14, 0, 1).toISOString(),
    endedAt: new Date(2026, 11, 5, 14, 5, 0).toISOString(),
    ...over,
  }
}

function ended(steps: StreamStep[]): RunView {
  return { ...initialRunView(), state: "succeeded", ended: true, steps }
}

const now = new Date(2026, 11, 5, 15, 0, 0).getTime()

const pr = {
  number: 128,
  url: "https://github.com/example/shop/pull/128",
  branch: "agent/coding-agent/4",
}

// The first run opened the pull request. Run 5 continued it and failed at
// step 2. Run 6 retried run 5 from step 2, and is the run of the screen.
const first = apiRun({ id: "run-4", pullRequest: pr })
const followUp = apiRun({
  id: "run-5",
  number: 5,
  state: "failed",
  trigger: { kind: "followup", detail: null },
  continues: "run-4",
  input: "Also fix the checkout test",
  pullRequest: pr,
  failedStep: 2,
  failureMessage: "The tests failed",
})
const retry = apiRun({
  id: "run-6",
  number: 6,
  state: "running",
  trigger: {
    kind: "retry",
    detail: { from: "step", retryOfNumber: 5, step: 2, reusedSteps: [1] },
  },
  retryOf: "run-5",
  continues: "run-4",
  input: "Also fix the checkout test",
  pullRequest: pr,
  endedAt: null,
})

const chain: ApiChainRun[] = [first, followUp, retry].map((run) => ({
  id: run.id,
  number: run.number,
  title: run.title,
  state: run.state,
  trigger: run.trigger.kind,
  createdAt: run.createdAt,
}))

function label(item: TranscriptItem): string {
  switch (item.type) {
    case "turn":
      return `turn ${item.turn.steps.map((s) => s.step).join(",")}`
    case "user":
    case "marker":
      return `${item.type}: ${item.text}`
    case "pr":
      return `pr #${item.pr.number}`
    case "shown":
      return `shown: ${item.file.name}`
    case "check":
      return `check: ${item.title}`
    case "failure":
    case "loading":
      return item.type
  }
}

test("the runs of a chat become one transcript in order, with a marker at each follow-up and each retry", () => {
  const retryView: RunView = {
    ...initialRunView(),
    state: "running",
    steps: [step(1, { reused: true }), step(2)],
  }
  // The map holds the newest run first: the chain, not the map, gives the
  // order.
  const earlier = new Map([
    ["run-5", { run: followUp, view: ended([step(1), step(2)]) }],
    ["run-4", { run: first, view: ended([step(1)]) }],
  ])
  const items = chatTranscript({
    chain,
    tip: "run-6",
    runId: "run-6",
    parts: chatParts(
      earlier,
      {
        run: retry,
        items: buildTranscript({ run: retry, view: retryView, now }),
        steps: retryView.steps,
      },
      now,
    ),
    now,
  })

  expect(items.map(label)).toEqual([
    "user: Fix the flaky cart test",
    "turn 1",
    "pr #128",
    "marker: Follow-up · Run #5 · Sat 14:00",
    "user: Also fix the checkout test",
    "turn 1",
    "turn 2",
    "marker: Run #5 failed at step 2 · The tests failed",
    "marker: Retry of run #5 from step 2 · step 1 reused · Sat 14:00",
    "turn 2",
  ])
  // An earlier run is history: its failed step offers no retry.
  const past = items.filter((item) => item.type === "turn" && item.past)
  expect(
    past.every((item) => item.type === "turn" && item.failedStep === null),
  ).toBe(true)
})

// Bug: an earlier run of a chat that keeps failing to load leaves a silent
// gap in the transcript, or a run the service removed shows as an error.
test("an earlier run that could not load shows a line in its place, and a removed one is left out", () => {
  const failed = new Error("The stream answered 503.")
  const removed = new ApiRequestError("not_found", "No run.", 404)
  const missing = new Map<string, MissingRun>()
  const states = [
    [
      "run-4",
      earlierRunOf(
        { data: first, error: null },
        { data: undefined, error: failed },
      ),
    ],
    [
      "run-5",
      earlierRunOf(
        { data: undefined, error: removed },
        { data: undefined, error: null },
      ),
    ],
  ] as const
  for (const [id, state] of states) {
    if (state === "loading" || state === "failed") missing.set(id, state)
  }
  const retryView: RunView = { ...initialRunView(), state: "running" }
  const items = chatTranscript({
    chain,
    tip: "run-6",
    runId: "run-6",
    parts: chatParts(
      new Map(),
      {
        run: retry,
        items: buildTranscript({ run: retry, view: retryView, now }),
        steps: retryView.steps,
      },
      now,
    ),
    missing,
    now,
  })
  // The pull request card that run 4 opened goes to the run of the screen.
  expect(items.map(label).slice(0, 3)).toEqual([
    "marker: Run #4 could not load. Reload to try again.",
    "marker: Retry of run #5 from step 2 · step 1 reused · Sat 14:00",
    "user: Also fix the checkout test",
  ])
})

// Bug: a follow-up made the reply of its run an earlier run of the chat, and
// the work line of that reply went down ("Worked for 9s" to "Worked for 8s").
// The run page counts the first turn from the start of the row, and the
// earlier run counted it from the start of its stream, which comes later.
test("an earlier run counts its work from the start of its row, as the run page does", () => {
  const rowStart = Date.parse(first.startedAt ?? "")
  const end = Date.parse(first.endedAt ?? "")
  const view: RunView = {
    ...ended([step(1, { openedAt: rowStart + 3_000 })]),
    startedAt: rowStart + 3_000,
    endedAt: end,
  }
  const retryView: RunView = { ...initialRunView(), state: "running" }
  const parts = chatParts(
    new Map([["run-4", { run: first, view }]]),
    {
      run: retry,
      items: buildTranscript({ run: retry, view: retryView, now }),
      steps: retryView.steps,
    },
    now,
  )
  const turn = parts.get("run-4")?.items.find((item) => item.type === "turn")
  expect(turn?.type === "turn" ? turn.turn.durationMs : null).toBe(
    end - rowStart,
  )
})
