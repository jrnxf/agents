import { describe, expect, test } from "bun:test"

import {
  END_SLACK_PX,
  inputMoves,
  nextFollow,
  type FollowEvent,
} from "./conversation"

function after(events: FollowEvent[]) {
  return events.reduce(nextFollow, "end" as const)
}

describe("the follow mode of a conversation", () => {
  // The bug: the page kept the view at the end of a growing message after
  // the owner scrolled or jumped to a message, so the view moved away from
  // what the owner read.
  test("a scroll of the owner or a jump stops the follow", () => {
    expect(after(["owner"])).toBe("owner")
    expect(after(["jump"])).toBe("jump")
    // A jump that lands at the end still holds its message.
    expect(after(["jump", "at-end"])).toBe("jump")
  })

  test("the owner at the end or a scroll to the end follows again", () => {
    expect(after(["owner", "at-end"])).toBe("end")
    expect(after(["jump", "owner", "at-end"])).toBe("end")
    expect(after(["jump", "end"])).toBe("end")
  })
})

describe("an input of the owner", () => {
  // The bug: a key or a wheel down at the end, or a wheel on a short thread,
  // stopped the follow, so a reply that grew fell under the fold although
  // the owner never left the end.
  const box = (scrollTop: number, scrollHeight = 1000, clientHeight = 400) => ({
    scrollTop,
    scrollHeight,
    clientHeight,
  })

  test("that cannot move the view keeps the follow", () => {
    // Down at the end, and within the slack of the end.
    expect(inputMoves(box(600), true)).toBe(false)
    expect(inputMoves(box(600 - END_SLACK_PX), true)).toBe(false)
    // Any input on a view that does not overflow.
    expect(inputMoves(box(0, 400), false)).toBe(false)
    expect(inputMoves(box(0, 400), undefined)).toBe(false)
  })

  test("that moves the view stops the follow", () => {
    expect(inputMoves(box(600), false)).toBe(true)
    expect(inputMoves(box(600), undefined)).toBe(true)
    expect(inputMoves(box(300), true)).toBe(true)
    // Up at the start: the view may sit there only until its jump to the end.
    expect(inputMoves(box(0), false)).toBe(true)
  })
})
