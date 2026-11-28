import { describe, expect, test } from "bun:test"

import {
  approvalNote,
  nextBaseline,
  pendingApprovalKey,
  type NoteBaseline,
} from "./approval-note"
import type { StreamStep } from "./sse"

const step = (n: number, state: "pending" | "approved" | null): StreamStep =>
  ({
    step: n,
    approval: state === null ? null : { state },
  }) as unknown as StreamStep

describe("pendingApprovalKey", () => {
  test("names the first step with a pending approval", () => {
    expect(pendingApprovalKey([])).toBeNull()
    expect(pendingApprovalKey([step(1, null), step(2, "approved")])).toBeNull()
    expect(pendingApprovalKey([step(1, "approved"), step(2, "pending")])).toBe(
      "step-2"
    )
  })
})

describe("the note of an answer", () => {
  const none: NoteBaseline = { key: null, draft: "" }

  test("a steer typed before the approval is not the note", () => {
    const baseline = nextBaseline(none, "step-2", "Skip the blogs, and")
    expect(approvalNote("Skip the blogs, and", baseline)).toBeNull()
  })

  test("text typed while the approval waits is the note, all of the draft", () => {
    const baseline = nextBaseline(none, "step-2", "Skip the blogs")
    expect(approvalNote("Skip the blogs, but save it", baseline)).toBe(
      "Skip the blogs, but save it"
    )
  })

  test("a draft that is emptied is no note", () => {
    const baseline = nextBaseline(none, "step-2", "x")
    expect(approvalNote("  ", baseline)).toBeNull()
  })

  test("a new pending approval takes the draft as its baseline", () => {
    const first = nextBaseline(none, "step-1", "")
    expect(nextBaseline(first, "step-1", "typed")).toBe(first)
    const second = nextBaseline(first, "step-2", "typed")
    expect(second).toEqual({ key: "step-2", draft: "typed" })
    expect(approvalNote("typed", second)).toBeNull()
  })

  test("with no approval waiting the baseline follows the draft", () => {
    expect(nextBaseline({ key: "step-1", draft: "a" }, null, "b")).toEqual({
      key: null,
      draft: "b",
    })
  })
})
