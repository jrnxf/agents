import { expect, test } from "bun:test"

import { isInteractive } from "./chain"

// Reminders spec 4.2: run B of a wake is unattended. Read as a chat, it
// would show its transcript as a conversation and wait on the owner.
test("a run that a reminder started is read as a chat of a person", async () => {
  const run = {
    trigger: {
      kind: "reminder" as const,
      detail: { reminderId: "r", late: 0 },
    },
    retryOf: null,
    continues: null,
  }
  expect(await isInteractive(run, () => Promise.resolve(null))).toBe(false)
})

// Findings spec 5.6: a run that a repeated finding started is unattended,
// as a schedule run is. Read as a chat, it would wait on the owner.
test("a run that a finding started is read as a chat of a person", async () => {
  const run = {
    trigger: { kind: "finding" as const, detail: { findingId: "f" } },
    retryOf: null,
    continues: null,
  }
  expect(await isInteractive(run, () => Promise.resolve(null))).toBe(false)
})
