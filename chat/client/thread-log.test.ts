import { expect, test } from "bun:test"

import { initialThreadLog, reduceThreadLog } from "./thread-log"

import type { SessionInfo, SlashCommand } from "../protocol"

const idle: SessionInfo = {
  state: "idle",
  can: { send: false, cancel: false, approvals: false, attachments: false },
  options: [],
  queued: [],
}

const review: SlashCommand[] = [
  { name: "review", description: "Review the diff.", source: "agent" },
]

// Runner issue 55: a runner sends the slash command list only when it
// changes, and marks a frame with no list. A reader that took such a frame
// as "no commands" would empty the slash menu at the end of each turn.
test("a session frame marked kept keeps the slash commands, and a frame with no mark clears them", () => {
  let log = reduceThreadLog(initialThreadLog(), {
    type: "frame",
    frame: { type: "session", ...idle, commands: review },
  })
  log = reduceThreadLog(log, {
    type: "frame",
    frame: { type: "session", ...idle, state: "running", commandsKept: true },
  })
  expect(log.state?.state).toBe("running")
  expect(log.state?.commands).toEqual(review)

  // The hub, and a runner of an older version, mark nothing.
  log = reduceThreadLog(log, {
    type: "frame",
    frame: { type: "session", ...idle },
  })
  expect(log.state?.commands).toBeUndefined()
})
