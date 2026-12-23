import { expect, test } from "bun:test"

import { openCardOf, type OpenCardEntry } from "./open-card"

// Bug: a runner event with a malformed part blanks the approval card, so
// the owner cannot answer.
test("an approval with malformed parts opens with its texts", () => {
  const event = {
    type: "approval",
    id: "a1",
    toolName: "Bash",
    question: "Codex wants to run `ls ⟨U+202E⟩x`.",
    effect: "Runs in /home/user/project.",
    fields: [],
    calls: 1,
    state: "pending",
    parts: {
      question: ["Codex wants to run `ls ", { hidden: "202E" }, "x`."],
      effect: ["Runs in ", null, "/home/user/project."],
      fields: [[{ link: "https://example.com" }]],
      options: [["Allow ", { hidden: 0x200b }]],
    },
  } as unknown as OpenCardEntry["event"]
  const card = openCardOf([{ seq: 1, event }])

  expect(card).toMatchObject({
    kind: "approval",
    question: "Codex wants to run `ls ⟨U+202E⟩x`.",
  })
  // Each bad list reads as absent, so the card shows that text, and a good
  // list still draws.
  expect(card?.kind === "approval" ? card.parts : null).toEqual({
    options: [["Allow ", { hidden: 0x200b }]],
  })
})
