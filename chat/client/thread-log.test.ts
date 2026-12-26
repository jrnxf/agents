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
// changes. A reader that took a frame with no list as "no commands" would
// empty the slash menu at the end of each turn.
test("a session frame with no list keeps the slash commands, and an empty list clears them", () => {
  let log = reduceThreadLog(initialThreadLog(), {
    type: "frame",
    frame: { type: "session", ...idle, commands: review },
  })
  log = reduceThreadLog(log, {
    type: "frame",
    frame: { type: "session", ...idle, state: "running" },
  })
  expect(log.state?.state).toBe("running")
  expect(log.state?.commands).toEqual(review)

  log = reduceThreadLog(log, {
    type: "frame",
    frame: { type: "session", ...idle, commands: [] },
  })
  expect(log.state?.commands).toEqual([])
})
