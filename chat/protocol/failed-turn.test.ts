import { expect, test } from "bun:test"

import {
  foldTurn,
  lastTurnFailed,
  turnEndFacts,
  turnEndsOf,
  turnFailed,
} from "./failed-turn"

// Bug: the runner, the owner label and the thread view each folded the
// events of a turn by hand, and the copies drifted (the deny rule): a row
// said "Failed" for a turn that the runner left idle, or the other way. The
// three share this fold now, so the rule of each case lives here once.

type Event = { type: string; [field: string]: unknown }
type Line = [turn: string | null, event: Event]

const message: Event = { type: "user.message", text: "Go on." }
const cancel: Event = { type: "run.cancel", from: "running", step: 2 }
const end = (status: string, subtype = "error_during_execution") => ({
  type: "result",
  status,
  subtype,
  stopReason: null,
  terminalReason: null,
  totalCostUsd: null,
  costIsEstimate: true,
  usage: {},
  text: null,
  structuredOutput: null,
  errors: [],
})
const error = end("error")
const card = (id: string, state: string) => ({
  type: "approval.update",
  id,
  state,
  note: null,
})
const limit = {
  type: "rate_limit.sample",
  window: "five_hour",
  utilization: 1,
  resetsAt: 60,
  status: "rejected",
}

const CASES: [name: string, lines: Line[], failed: boolean][] = [
  [
    "an error ends the turn",
    [
      ["t1", message],
      ["t1", error],
    ],
    true,
  ],
  [
    "a success",
    [
      ["t1", message],
      ["t1", end("success", "success")],
    ],
    false,
  ],
  ["no result yet", [["t1", message]], false],
  [
    "a stop",
    [
      ["t1", message],
      ["t1", cancel],
      ["t1", error],
    ],
    false,
  ],
  [
    "a deny",
    [
      ["t1", card("a1", "denied")],
      ["t1", error],
    ],
    false,
  ],
  [
    "a deny, then an approve of a later card",
    [
      ["t1", card("a1", "denied")],
      ["t1", card("a2", "approved")],
      ["t1", error],
    ],
    true,
  ],
  [
    "an approve, then a deny",
    [
      ["t1", card("a1", "approved")],
      ["t1", card("a2", "denied")],
      ["t1", error],
    ],
    false,
  ],
  [
    "a deny, then a card that the end of the turn cancelled",
    [
      ["t1", card("a1", "denied")],
      ["t1", card("a2", "cancelled")],
      ["t1", error],
    ],
    false,
  ],
  [
    "an approved card that the agent did not use",
    [
      ["t1", card("a1", "not_used")],
      ["t1", error],
    ],
    true,
  ],
  [
    "a limit before the result",
    [
      ["t1", limit],
      ["t1", error],
    ],
    false,
  ],
  [
    "a limit sample after the end",
    [
      ["t1", error],
      ["t1", limit],
    ],
    true,
  ],
  [
    "a limit after a deferred result: the first result ended the turn",
    [
      ["t1", end("deferred")],
      ["t1", limit],
      ["t1", error],
    ],
    true,
  ],
  [
    "a deferred result after an error: the newest result counts",
    [
      ["t1", error],
      ["t1", end("deferred")],
    ],
    false,
  ],
  [
    "a cut turn that resumes",
    [["t1", end("error", "runner_restart_resume")]],
    false,
  ],
  [
    "a cut turn with no session",
    [["t1", end("error", "runner_restart_no_session")]],
    true,
  ],
  [
    "a newer turn with no result: a stop commits its cancel first",
    [
      ["t1", error],
      ["t2", message],
      ["t2", cancel],
    ],
    false,
  ],
  [
    "Send now: the stopped turn ends after the next message",
    [
      ["t1", cancel],
      ["t2", message],
      ["t1", error],
    ],
    false,
  ],
  [
    "Send now, then the next turn fails",
    [
      ["t1", cancel],
      ["t2", message],
      ["t1", error],
      ["t2", error],
    ],
    true,
  ],
  [
    // Bug: a take-back stops a turn and refuses the queued message at once,
    // so the refused turn ends before the stopped turn, and the row read
    // idle (runner spec 5.11).
    "a refused queued message, then the late end of the stopped turn",
    [
      ["t1", message],
      ["t1", cancel],
      ["t2", { ...message, queuedId: "q1" }],
      ["t2", end("error", "folder_untrusted")],
      ["t1", error],
    ],
    true,
  ],
  [
    "a deny of an older turn does not hide a later failure",
    [
      ["t1", card("a1", "denied")],
      ["t1", error],
      ["t2", error],
    ],
    true,
  ],
  [
    "an entry with no turn changes nothing",
    [
      ["t1", error],
      [null, cancel],
    ],
    true,
  ],
]

test("the fold of a turn decides each way a turn can end, as the runner does", () => {
  for (const [name, lines, failed] of CASES) {
    const ends = turnEndsOf(lines.map(([turn, event]) => ({ turn, event })))
    expect({ name, failed: lastTurnFailed(ends) }).toEqual({ name, failed })
    // The thread view and the owner label read one turn with `foldTurn`.
    const turns = new Set(lines.map(([turn]) => turn))
    if (turns.size !== 1 || turns.has(null)) continue
    const facts = turnEndFacts(foldTurn(lines.map(([, event]) => event)))
    expect({ name, view: facts !== null && turnFailed(facts) }).toEqual({
      name,
      view: failed,
    })
  }
})
