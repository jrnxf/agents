// Each test name is the bug that it guards, as docs/testing.md asks. The
// names come from the composer issue (thread screens, issue 02).
import { describe, expect, test } from "bun:test"

import {
  modePick,
  outgoingLanded,
  retryOutgoing,
  sendCommand,
  type Outgoing,
} from "./composer"

import type { SessionInfo } from "../protocol"

function session(mode: string): SessionInfo {
  return {
    state: "idle",
    can: {
      send: { whileBusy: "queue", interrupt: true },
      cancel: false,
      approvals: true,
      attachments: false,
    },
    options: [
      {
        id: "permissionMode",
        label: "Mode",
        value: mode,
        choices: [
          { value: "default", label: "default" },
          { value: "plan", label: "plan" },
        ],
      },
    ],
    queued: [],
  }
}

describe("the mode pick", () => {
  test("the mode pick shows the new mode before the runner took it", () => {
    // The owner picked "plan". The runner has not written it yet.
    const before = modePick(session("default"), "plan")
    expect(before?.value).toBe("default")
    expect(before?.label).toBe("Ask")
    expect(before?.waiting).toBe("plan")
    // The next `session` frame carries it: the pick moves, and waits no more.
    const after = modePick(session("plan"), "plan")
    expect(after?.value).toBe("plan")
    expect(after?.waiting).toBeNull()
  })
})

describe("a refused message", () => {
  test("a retry of a refused message is refused again", () => {
    let n = 0
    const makeId = () => `00000000-0000-4000-8000-00000000000${n++}`
    const thread = "11111111-1111-4111-8111-111111111111"
    const refused: Outgoing = {
      command: sendCommand(
        thread,
        { id: "draft-1", text: "Hi" },
        "auto",
        makeId,
      ),
      state: "refused",
      reason: "The thread is busy.",
    }
    const retry = retryOutgoing(refused, makeId)
    // A new command id, so the runner runs it and does not give back the
    // first refusal (protocol rule 6). The draft stays the same message.
    expect(retry.command.id).not.toBe(refused.command.id)
    expect(retry.command.draft).toEqual(refused.command.draft)
    expect(retry.state).toBe("sending")
    expect(retry.reason).toBeNull()
  })
})

describe("a sent message", () => {
  test("a steered message stays pending for good", () => {
    const thread = "11111111-1111-4111-8111-111111111111"
    const steered: Outgoing = {
      command: sendCommand(
        thread,
        { id: "draft-2", text: "Use the worker" },
        "steer",
      ),
      state: "accepted",
      reason: null,
    }
    // The runner queue writes a steer into the live turn as a `steer`
    // event with the draft id, not as a `user.message`.
    const entry = {
      seq: 4,
      at: null,
      turn: "turn-1",
      event: {
        type: "steer",
        id: "draft-2",
        text: "Use the worker",
        command: steered.command.id,
      },
    }
    expect(outgoingLanded(steered, [entry], session("auto"))).toBe(true)
  })
})
