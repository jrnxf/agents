// Bug: a hub row of a Mac whose name was only zero-width characters or bidi
// marks showed an empty place chip, and a bidi control inside a name turned
// "Studio exe.cam" into "Studio mac.exe" (review of PR 717). The name is
// text from another machine.

import { type ListThread } from "@jrnxf/agents/chat/client"
import { expect, test } from "bun:test"

import { remoteName } from "./place-chip"

function row(name: string | undefined): ListThread {
  return {
    place: "remote",
    summary: { owner: name === undefined ? undefined : { name } },
  } as unknown as ListThread
}

test("a remote Mac name that shows nothing says Remote, and a bidi control in it goes", () => {
  const cases: [string | undefined, string | null][] = [
    [undefined, null],
    ["", null],
    ["  \t ", null],
    ["​​‍", null],
    ["‎‮⁦", null],
    ["⠀ ­", null],
    ["Studio‮exe.cam", "Studioexe.cam"],
    ["Studio\tMac", "Studio Mac"],
    ["Studio\u0085Mac\u001EOne\u001FTwo", "Studio Mac One Two"],
    ["Studio\uFEFFMac", "StudioMac"],
    ["  Studio   Mac ", "Studio Mac"],
    ["Mac \u{1F468}‍\u{1F4BB}", "Mac \u{1F468}‍\u{1F4BB}"],
  ]
  for (const [name, shown] of cases) expect(remoteName(row(name))).toBe(shown)
})
