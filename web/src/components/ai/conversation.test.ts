import { describe, expect, test } from "bun:test"

import { nextFollow, type FollowEvent } from "./conversation"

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
