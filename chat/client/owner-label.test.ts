import { expect, test } from "bun:test"

import { openCardOf } from "./open-card"
import {
  countsAsNeedsYou,
  ownerFactsOf,
  ownerOf,
  type OwnerInput,
  type OwnerLabel,
  type PullRequestCheckState,
  type PullRequestView,
} from "./owner-label"

import type { Entry, SessionState } from "../protocol"

// The texts and the actions of the owner label are a contract: the table of
// thread screens spec 5.8 fixes them.

function pr(
  number: number,
  checks: [name: string, state: PullRequestCheckState][],
  more: Partial<PullRequestView> = {},
): PullRequestView {
  return {
    number,
    title: `Pull request ${number}`,
    state: "open",
    checks: checks.map(([name, state]) => ({
      name,
      state,
      startedAt: null,
      endedAt: null,
    })),
    fixer: null,
    tries: 0,
    triesLimit: null,
    ...more,
  }
}

const failedRun = {
  status: "error",
  subtype: "error_during_execution",
} as const

// 18:00 UTC on 2026-12-20, in Unix seconds.
const SIX_PM = Date.UTC(2026, 11, 20, 18) / 1000
const NOW = Date.UTC(2026, 11, 20, 12)

type Shown = Pick<OwnerLabel, "who" | "label" | "text"> & { actions: string[] }

function shown(input: OwnerInput): Shown {
  const owner = ownerOf({ timeZone: "UTC", ...input })
  return {
    who: owner.who,
    label: owner.label,
    text: owner.text,
    actions: owner.actions.map((action) => action.label),
  }
}

test("each row of the owner label table gives its label, text and actions, in its order", () => {
  const rows: [string, OwnerInput, Shown][] = [
    [
      "an approval card is open",
      {
        state: "waiting",
        openCard: {
          kind: "approval",
          id: "a1",
          seq: 4,
          turn: "t1",
          toolName: "pr.open",
          question: "Approve the push and the pull request",
          effect: "",
        },
      },
      {
        who: "you",
        label: "Needs you",
        text: "Approve the push and the pull request",
        actions: ["Approve", "Deny"],
      },
    ],
    [
      "a question card is open",
      {
        state: "waiting",
        openCard: {
          kind: "question",
          id: "q1",
          question: "Answer: now, or tonight?",
          choices: ["Run it now", "Wait for tonight"],
        },
      },
      {
        who: "you",
        label: "Needs you",
        text: "Answer: now, or tonight?",
        actions: ["Run it now", "Wait for tonight"],
      },
    ],
    [
      "the session waits, with no open card",
      { state: "waiting" },
      {
        who: "you",
        label: "Needs you",
        text: "Waits for you",
        actions: ["Open"],
      },
    ],
    [
      "a cut turn waits",
      {
        state: "idle",
        lastResult: { status: "error", subtype: "runner_restart_approval" },
      },
      {
        who: "you",
        label: "Needs you",
        text: "The runner restarted while this turn waited for you.",
        actions: ["Open"],
      },
    ],
    [
      "a limit stopped the turn",
      {
        state: "idle",
        lastResult: failedRun,
        limit: { window: "five_hour", resetsAt: SIX_PM },
      },
      {
        who: "you",
        label: "Needs you",
        text: "5h limit · resets 18:00",
        actions: ["Open"],
      },
    ],
    [
      "the turn failed, unseen, with a failed check that no agent fixes",
      {
        state: "idle",
        lastResult: failedRun,
        lastSeq: 12,
        seenSeq: 8,
        pullRequests: [
          pr(33, [["test", "failed"]], { tries: 3, triesLimit: 3 }),
        ],
      },
      {
        who: "you",
        label: "Needs you",
        text: "The agent gave up on #33 after 3 tries",
        actions: ["Ask to fix #33", "Open"],
      },
    ],
    [
      "the turn failed, unseen",
      { state: "idle", lastResult: failedRun, lastSeq: 12, seenSeq: 8 },
      {
        who: "you",
        label: "Needs you",
        text: "The run failed",
        actions: ["Retry"],
      },
    ],
    [
      "the turn failed, and the owner saw it",
      { state: "idle", lastResult: failedRun, lastSeq: 12, seenSeq: 12 },
      {
        who: "none",
        label: "Failed",
        text: "The run failed",
        actions: ["Retry"],
      },
    ],
    [
      "a turn runs, and the agent fixes a failed check",
      {
        state: "running",
        pullRequests: [
          pr(
            214,
            [
              ["lint", "passed"],
              ["e2e", "failed"],
            ],
            {
              fixer: "agent",
              tries: 2,
              triesLimit: 3,
            },
          ),
        ],
      },
      {
        who: "agent",
        label: "Agent fixing",
        text: "e2e on #214 · try 2 of 3",
        actions: [],
      },
    ],
    [
      "a turn runs",
      { state: "running" },
      {
        who: "agent",
        label: "Agent working",
        text: "Nothing for you yet",
        actions: [],
      },
    ],
    [
      "the last turn ended with an error after the owner denied its card",
      {
        state: "idle",
        lastResult: failedRun,
        lastCardAnswer: { answer: "deny", toolName: "pr.open" },
      },
      {
        who: "none",
        label: "Stopped",
        text: "You denied pr.open",
        actions: [],
      },
    ],
    [
      "a pull request has a failed check that no agent fixes",
      {
        state: "idle",
        lastResult: { status: "success", subtype: "success" },
        pullRequests: [pr(33, [["test", "failed"]])],
      },
      {
        who: "you",
        label: "Needs you",
        text: "test failed on #33",
        actions: ["Ask to fix #33"],
      },
    ],
    [
      "a pull request is ready to merge",
      { state: "idle", pullRequests: [pr(421, [["test", "passed"]])] },
      {
        who: "ready",
        label: "Ready for you",
        text: "Checks pass",
        actions: ["Merge #421"],
      },
    ],
    [
      "a pull request has checks that run",
      {
        state: "idle",
        now: NOW,
        pullRequests: [
          {
            ...pr(218, [["lint", "passed"]]),
            checks: [
              {
                name: "e2e",
                state: "running",
                startedAt: NOW - 120_000,
                endedAt: null,
              },
            ],
          },
        ],
      },
      {
        who: "ci",
        label: "Waiting for CI",
        text: "e2e runs on #218 · 2m",
        actions: ["Merge when green"],
      },
    ],
    [
      "else",
      { state: "idle" },
      { who: "none", label: "Done", text: "Nothing left to do", actions: [] },
    ],
  ]
  for (const [name, input, want] of rows) {
    expect({ name, ...shown(input) }).toEqual({ name, ...want })
  }
})

test("each row of the fallback table for a row with no stream gives its label", () => {
  const rows: [string, OwnerInput, Shown][] = [
    [
      "the state is waiting",
      { state: "waiting", lastSeq: 9, seenSeq: 9 },
      {
        who: "you",
        label: "Needs you",
        text: "Waits for you",
        actions: ["Open"],
      },
    ],
    [
      "the summary carries a cut turn that waits",
      {
        state: "idle",
        lastSeq: 9,
        seenSeq: 9,
        lastResult: {
          status: "error",
          subtype: "runner_restart_setting",
          cancelled: false,
        },
      },
      {
        who: "you",
        label: "Needs you",
        text: "The runner restarted. 'Resume a cut turn' is off.",
        actions: ["Open"],
      },
    ],
    [
      "the turn failed, past the seen mark",
      { state: "failed", lastSeq: 9, seenSeq: 4 },
      {
        who: "you",
        label: "Needs you",
        text: "The run failed",
        actions: ["Retry"],
      },
    ],
    [
      "the turn failed",
      { state: "failed", lastSeq: 9, seenSeq: 9 },
      {
        who: "none",
        label: "Failed",
        text: "The run failed",
        actions: ["Retry"],
      },
    ],
    [
      "the state is running",
      { state: "running", lastSeq: 9, seenSeq: 4 },
      {
        who: "agent",
        label: "Agent working",
        text: "Nothing for you yet",
        actions: [],
      },
    ],
    [
      "else",
      { state: "idle", lastSeq: 9, seenSeq: 4 },
      { who: "none", label: "Done", text: "Nothing left to do", actions: [] },
    ],
  ]
  for (const [name, input, want] of rows) {
    expect({ name, ...shown(input) }).toEqual({ name, ...want })
  }
})

// --- From the entries of a thread -------------------------------------------

let seq = 0
function entry(turn: string | undefined, event: Entry["event"]): Entry {
  seq += 1
  return { seq, at: seq * 1000, ...(turn === undefined ? {} : { turn }), event }
}

function approval(turn: string, id: string, toolName = "pr.open"): Entry {
  return entry(turn, {
    type: "approval",
    id,
    step: 1,
    toolName,
    toolUseId: `use-${id}`,
    input: {},
    reason: null,
    question: `Wants to run ${toolName}`,
    effect: "",
    fields: [],
    body: null,
    calls: 1,
    state: "pending",
  })
}

function answered(turn: string, id: string, state: string): Entry {
  return entry(turn, { type: "approval.update", id, state, note: null })
}

function result(turn: string, status: string, subtype: string): Entry {
  return entry(turn, {
    type: "result",
    status,
    subtype,
    stopReason: null,
    terminalReason: null,
    totalCostUsd: null,
    costIsEstimate: true,
    usage: {},
    text: null,
    structuredOutput: null,
    errors: [],
  })
}

function message(turn: string): Entry {
  return entry(turn, { type: "user.message", text: "Go on." })
}

function fromStream(
  state: SessionState,
  entries: Entry[],
  more: Partial<OwnerInput> = {},
): OwnerLabel {
  const facts = ownerFactsOf(entries)
  return ownerOf({ state, seenSeq: facts.lastSeq, ...facts, ...more })
}

// Bug: the cards and the rows showed Approve and Deny on a card that the end
// of its turn had cancelled, and the runner refused the answer.
test("a cancelled approval keeps its buttons", () => {
  const entries = [
    message("t1"),
    approval("t1", "a1"),
    answered("t1", "a1", "cancelled"),
  ]
  expect(openCardOf(entries)).toBeNull()

  const open = [message("t2"), approval("t2", "a2"), approval("t2", "a3")]
  expect(openCardOf(open)?.id).toBe("a3")
})

test("a deny gives Stopped only when the result after it is an error", () => {
  const deny = [
    message("t1"),
    approval("t1", "a1"),
    answered("t1", "a1", "denied"),
  ]

  const stopped = fromStream("idle", [
    ...deny,
    result("t1", "error", "error_during_execution"),
  ])
  expect([stopped.who, stopped.label, stopped.text]).toEqual([
    "none",
    "Stopped",
    "You denied pr.open",
  ])

  // The agent found another way after the deny.
  const clean = fromStream("idle", [
    ...deny,
    result("t1", "success", "success"),
  ])
  expect(clean.label).toBe("Done")

  // The turn of the deny has no result yet.
  const open = fromStream("running", [
    message("t0"),
    result("t0", "success", "success"),
    ...deny,
  ])
  expect(open.label).toBe("Agent working")

  // A deny in an earlier turn, then a failed turn with no card.
  const later = fromStream(
    "idle",
    [
      ...deny,
      result("t1", "success", "success"),
      message("t2"),
      result("t2", "error", "error_during_execution"),
    ],
    { seenSeq: 0 },
  )
  expect([later.label, later.text]).toEqual(["Needs you", "The run failed"])
})

// Bug: a stop of the owner, which ends the turn with an error, showed as a
// failed run with Retry.
test("a turn the owner stopped shows as failed", () => {
  const owner = fromStream(
    "idle",
    [
      message("t1"),
      entry("t1", { type: "run.cancel", from: "running", step: 2 }),
      result("t1", "error", "driver_stopped"),
    ],
    { seenSeq: 0 },
  )
  expect([owner.who, owner.label]).toEqual(["none", "Done"])

  // Bug: a stop of the last turn hid a later stop of the host (state failed).
  const host = fromStream(
    "failed",
    [
      message("t1"),
      entry("t1", { type: "run.cancel", from: "running", step: 2 }),
      result("t1", "error", "driver_stopped"),
    ],
    { seenSeq: 0 },
  )
  expect([host.who, host.label]).toEqual(["you", "Needs you"])
})

// Bug: the runner ends a failed turn as idle, so the label read it as done.
test("a failed runner turn in the state idle shows Done", () => {
  const entries = [
    message("t1"),
    result("t1", "error", "error_during_execution"),
  ]
  const unseen = fromStream("idle", entries, { seenSeq: 0 })
  expect([unseen.who, unseen.label]).toEqual(["you", "Needs you"])
  const seen = fromStream("idle", entries)
  expect([seen.who, seen.label]).toEqual(["none", "Failed"])

  // A cut turn with no session counts as failed: it gets Retry.
  const cut = fromStream("idle", [
    message("t2"),
    result("t2", "error", "runner_restart_no_session"),
  ])
  expect(cut.actions.map((action) => action.command)).toEqual([
    { type: "turn.retry" },
  ])
})

// Bug: a failed run dropped out of the "needs you" count before the owner
// opened it, or stayed in it after.
test("a failed run that the owner saw still counts as needs you", () => {
  const unseen = ownerOf({ state: "failed", lastSeq: 20, seenSeq: 11 })
  expect(countsAsNeedsYou(unseen, false)).toBe(true)
  expect(countsAsNeedsYou(unseen, true)).toBe(false)

  const seen = ownerOf({ state: "failed", lastSeq: 20, seenSeq: 20 })
  expect(countsAsNeedsYou(seen, false)).toBe(false)
})

test("a cut turn that waits never gives The run failed or Retry, also in the state failed", () => {
  for (const subtype of ["runner_restart_limit", "runner_restart_approval"]) {
    const owner = ownerOf({
      state: "failed",
      lastSeq: 9,
      seenSeq: 2,
      lastResult: { status: "error", subtype },
    })
    expect(owner.label).toBe("Needs you")
    expect(owner.text).not.toBe("The run failed")
    expect(owner.actions.map((action) => action.kind)).toEqual(["open"])
  }
})

test("a limit stop reads the rejected sample of the turn of the last result", () => {
  const owner = fromStream(
    "idle",
    [
      message("t1"),
      entry("t1", {
        type: "rate_limit.sample",
        window: "seven_day_opus",
        utilization: 1,
        resetsAt: SIX_PM,
        status: "rejected",
      }),
      result("t1", "error", "error_during_execution"),
    ],
    { timeZone: "UTC" },
  )
  expect([owner.label, owner.text]).toEqual([
    "Needs you",
    "Weekly limit · resets 18:00",
  ])
  expect(owner.actions.map((action) => action.kind)).toEqual(["open"])
})

// Bug: the owner saw "Needs you" on a check that an agent already fixes.
test("a failed check that the agent fixes shows as Needs you", () => {
  const owner = ownerOf({
    state: "running",
    pullRequests: [
      pr(214, [["e2e", "failed"]], { fixer: "agent", tries: 2, triesLimit: 3 }),
      pr(216, [["test", "passed"]]),
    ],
  })
  expect([owner.who, owner.label]).toEqual(["agent", "Agent fixing"])
  expect(owner.actions.map((action) => action.label)).toEqual(["Merge #216"])
})

// Bug: a stuck pull request took the label while the agent still worked on
// the thread.
test("a stuck pull request hides behind a running turn of another task", () => {
  const stuck = [pr(33, [["test", "failed"]])]
  expect(ownerOf({ state: "running", pullRequests: stuck }).label).toBe(
    "Agent working",
  )
  expect(ownerOf({ state: "idle", pullRequests: stuck }).label).toBe(
    "Needs you",
  )
})

test("only a failed check on a pull request gives Ask to fix, and a failed turn with none gives Retry", () => {
  const saw = {
    state: "idle",
    lastResult: failedRun,
    lastSeq: 5,
    seenSeq: 5,
  } as const

  const withCheck = ownerOf({
    ...saw,
    pullRequests: [pr(33, [["test", "failed"]])],
  })
  expect([withCheck.who, withCheck.label, withCheck.text]).toEqual([
    "you",
    "Needs you",
    "test failed on #33",
  ])
  expect(
    withCheck.actions.map((action) => [action.label, action.command]),
  ).toEqual([
    [
      "Ask to fix #33",
      { type: "message.send", text: "Fix the failed test check on #33." },
    ],
  ])

  const without = ownerOf(saw)
  expect(
    without.actions.map((action) => [action.label, action.command]),
  ).toEqual([["Retry", { type: "turn.retry" }]])
})
