// The tests of the restart rule (runner issue 04). Each test reads a log as
// the runner finds it after a restart, and checks what the rule does.
import { resultEventSchema } from "@jrnxf/agents/chat/protocol"
import { describe, expect, test } from "bun:test"

import { readLog } from "./read-log"
import { RESTART_SUBTYPE, restartRule } from "./rule"

import type { Entry } from "@jrnxf/agents/chat/protocol"

import type { RestartInput } from "./rule"

// A log of one thread. Each helper adds one entry, with the next seq.
function log() {
  const entries: Entry[] = []
  const add = (turn: string | undefined, event: Entry["event"]) => {
    entries.push({ seq: entries.length + 1, at: entries.length, turn, event })
  }
  const api = {
    entries,
    message: (turn: string) => {
      add(turn, { type: "user.message", id: `m-${turn}`, text: "hi" })
      return api
    },
    runStart: (turn: string) => {
      add(turn, {
        type: "run.start",
        model: "a-model",
        tools: [],
        sessionId: "s-1",
        resumed: false,
      })
      return api
    },
    result: (turn: string) => {
      add(turn, { type: "result", status: "success" })
      return api
    },
    cancel: (turn: string) => {
      add(turn, { type: "run.cancel", from: "running", step: null })
      return api
    },
    approval: (turn: string, id: string) => {
      add(turn, {
        type: "approval",
        id,
        step: null,
        toolName: "demo.save_note",
        toolUseId: `u-${id}`,
        input: {},
        reason: null,
        question: "Save the note?",
        effect: "It saves a note.",
        fields: [],
        body: null,
        calls: 1,
        state: "pending",
      })
      return api
    },
    answer: (turn: string, id: string) => {
      add(turn, { type: "approval.update", id, state: "approved", note: null })
      return api
    },
  }
  return api
}

// The input after a restart in which the thread can resume: the setting is
// on, the driver saved its data, and no recovery came before this one.
function input(
  entries: Entry[],
  over: Partial<Omit<RestartInput, "cut" | "hasRunStart">> = {},
): RestartInput {
  return {
    ...readLog(entries),
    recoveries: 0,
    resumeCutTurn: true,
    hasDriverData: true,
    ...over,
  }
}

describe("the restart rule", () => {
  test("a turn that the owner cancelled starts again after a restart", () => {
    // The cancel of t1 started t2 from the queue. The runner stopped before
    // the driver ended t1, and while t2 ran.
    const entries = log()
      .message("t1")
      .runStart("t1")
      .cancel("t1")
      .message("t2")
      .runStart("t2").entries

    const plan = restartRule(input(entries))

    expect(plan.end).toEqual(["t1"])
    expect(plan.ran).toEqual({ kind: "resume", turn: "t2" })
  })

  test("a cancelled turn with no result keeps no result after a restart", () => {
    const entries = log().message("t1").runStart("t1").cancel("t1").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({ kind: "none" })
    expect(plan.writes).toHaveLength(1)
    const [end] = plan.writes
    expect(end?.turn).toBe("t1")
    const result = resultEventSchema.parse(end?.events[0])
    expect(result).toMatchObject({
      status: "error",
      terminalReason: "runner_restart",
      subtype: RESTART_SUBTYPE.cancel,
    })
  })

  test("a thread that waits for an approval answers it by itself after a restart", () => {
    const entries = log()
      .message("t1")
      .runStart("t1")
      .approval("t1", "a1").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.approval,
    })
    // The result closes the approval, so no answer can reach a dead turn.
    expect(plan.writes[0]?.events.slice(1)).toEqual([
      { type: "approval.update", id: "a1", state: "cancelled", note: null },
    ])
  })

  test("an approval that got its answer counts as open", () => {
    const entries = log()
      .message("t1")
      .runStart("t1")
      .approval("t1", "a1")
      .answer("t1", "a1").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({ kind: "resume", turn: "t1" })
  })

  test("an approval left open by a cancelled turn makes a later cut turn wait", () => {
    // t1 ended with its result, but its approval stayed pending in the log.
    const entries = log()
      .message("t1")
      .runStart("t1")
      .approval("t1", "a1")
      .cancel("t1")
      .result("t1")
      .message("t2")
      .runStart("t2").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({ kind: "resume", turn: "t2" })
  })

  test("a thread that crashes at each start resumes for ever", () => {
    const entries = log().message("t1").runStart("t1").entries

    expect(restartRule(input(entries, { recoveries: 2 })).ran).toEqual({
      kind: "resume",
      turn: "t1",
    })
    expect(restartRule(input(entries, { recoveries: 3 })).ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.limit,
    })
  })

  test("a turn cut with the setting off resumes by itself", () => {
    const entries = log().message("t1").runStart("t1").entries

    const plan = restartRule(input(entries, { resumeCutTurn: false }))

    expect(plan.ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.setting,
    })
  })

  test("a turn that ended with its result counts as cut", () => {
    const entries = log().message("t1").runStart("t1").result("t1").entries

    const plan = restartRule(input(entries))

    expect(plan).toEqual({ end: [], ran: { kind: "none" }, writes: [] })
  })

  test("a crash after the user message and before run.start leaves the thread stuck", () => {
    const entries = log().message("t1").entries

    const plan = restartRule(input(entries))

    expect(plan.ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.noSession,
    })
  })

  test("a first turn cut before its session was saved resumes with no session", () => {
    const entries = log().message("t1").runStart("t1").entries

    const plan = restartRule(input(entries, { hasDriverData: false }))

    expect(plan.ran).toEqual({
      kind: "wait",
      turn: "t1",
      reason: RESTART_SUBTYPE.noSession,
    })
  })
})
