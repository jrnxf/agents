import { describe, expect, test } from "bun:test"

import {
  approvalNote,
  nextBaseline,
  pendingApprovalKey,
  type NoteBaseline,
} from "./approval-note"

import type { StreamStep } from "@jrnxf/agents/chat/client"

const step = (n: number, state: "pending" | "approved" | null): StreamStep =>
  ({
    step: n,
    approval: state === null ? null : { state },
  }) as unknown as StreamStep

describe("the note of an answer", () => {
  const none: NoteBaseline = { key: null, draft: "" }

  test("a steer typed before the approval is not the note", () => {
    const baseline = nextBaseline(none, "step-2", "Skip the blogs, and")
    expect(approvalNote("Skip the blogs, and", baseline)).toBeNull()
    // A draft that is emptied is no note.
    expect(approvalNote("  ", nextBaseline(none, "step-2", "x"))).toBeNull()
  })

  test("text typed while the approval waits is the note, all of the draft", () => {
    const baseline = nextBaseline(none, "step-2", "Skip the blogs")
    expect(approvalNote("Skip the blogs, but save it", baseline)).toBe(
      "Skip the blogs, but save it",
    )
  })

  test("a new pending approval takes the draft as its baseline", () => {
    // The key is the first step with a pending approval.
    expect(pendingApprovalKey([])).toBeNull()
    expect(pendingApprovalKey([step(1, null), step(2, "approved")])).toBeNull()
    expect(pendingApprovalKey([step(1, "approved"), step(2, "pending")])).toBe(
      "step-2",
    )
    const first = nextBaseline(none, "step-1", "")
    expect(nextBaseline(first, "step-1", "typed")).toBe(first)
    const second = nextBaseline(first, "step-2", "typed")
    expect(second).toEqual({ key: "step-2", draft: "typed" })
    expect(approvalNote("typed", second)).toBeNull()
    // With no approval waiting the baseline follows the draft.
    expect(nextBaseline(second, null, "b")).toEqual({ key: null, draft: "b" })
  })

  test("text typed between the request and the stored approval is the note", () => {
    // The composer takes a note from the approval.request on.
    const requested = {
      ...step(2, null),
      status: "running",
      approvalRequested: true,
    } as StreamStep
    const baseline = nextBaseline(none, pendingApprovalKey([requested]), "")
    const stored = nextBaseline(
      baseline,
      pendingApprovalKey([step(2, "pending")]),
      "Use the tag",
    )
    expect(approvalNote("Use the tag", stored)).toBe("Use the tag")
  })

  test("a request of a step that stopped holds no key", () => {
    // A step can stop after its request with no stored approval. A later
    // approval must then take a new baseline, or a half-written steer goes
    // out as its note.
    const stopped = {
      ...step(1, null),
      status: "error",
      approvalRequested: true,
    } as StreamStep
    expect(pendingApprovalKey([stopped, step(3, "pending")])).toBe("step-3")
  })
})
