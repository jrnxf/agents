import { describe, expect, test } from "bun:test"

import {
  failureView,
  firstCommand,
  storeTargetOf,
  type RunFailure,
} from "./failure"

const said =
  "The feeds key is empty, so there is nothing to read. Add feed URLs with `bun run store set daily-digest feeds '[...]'`."

function failure(overrides: Partial<RunFailure>): RunFailure {
  return {
    kind: null,
    message: "timed out",
    detail: null,
    step: 4,
    ...overrides,
  }
}

describe("firstCommand", () => {
  test("gives the first code span of the text", () => {
    expect(firstCommand(said)).toBe(
      "bun run store set daily-digest feeds '[...]'"
    )
    expect(firstCommand("Run `a` then `b`.")).toBe("a")
  })

  test("gives null for a text with no code span, or an empty one", () => {
    expect(firstCommand("No command here.")).toBeNull()
    expect(firstCommand("Empty `` span.")).toBeNull()
    expect(firstCommand("Two\n`lines`x`")).toBe("lines")
    expect(firstCommand(null)).toBeNull()
  })
})

describe("storeTargetOf", () => {
  test("gives the agent and the key of a store set command", () => {
    expect(
      storeTargetOf("bun run store set daily-digest feeds '[...]'")
    ).toEqual({ agentId: "daily-digest", key: "feeds" })
    expect(storeTargetOf("bun run store set digest 'my key' 1")).toEqual({
      agentId: "digest",
      key: "my key",
    })
    expect(storeTargetOf('bun run store set "digest" "seen" []')).toEqual({
      agentId: "digest",
      key: "seen",
    })
  })

  test("gives null for any other command", () => {
    expect(storeTargetOf("bun run store get daily-digest feeds")).toBeNull()
    expect(storeTargetOf("bun run store list daily-digest")).toBeNull()
    expect(storeTargetOf("git restore set a b")).toBeNull()
    expect(storeTargetOf(null)).toBeNull()
  })
})

describe("failureView", () => {
  test("a run with no valid result quotes the model and offers only a new start", () => {
    const view = failureView(
      failure({
        kind: "result",
        message: said,
        detail:
          "The run ended with error_max_structured_output_retries: too many tries",
      })
    )
    expect(view.label).toBe("No valid result")
    expect(view.heading).toBe(
      "The agent could not give a result that fits its schema"
    )
    expect(view.said).toBe(said)
    expect(view.command).toBe("bun run store set daily-digest feeds '[...]'")
    expect(view.storeTarget).toEqual({ agentId: "daily-digest", key: "feeds" })
    // The failed step shows the error of the SDK, not the words of the model.
    expect(view.stepError).toContain("error_max_structured_output_retries")
    expect(view.fromStep).toBe(false)
    expect(view.note).toBe(
      "A retry from step 4 sends the same input and fails again. Fix the cause, then start the run again."
    )
  })

  test("a failed tool call offers a retry from its step", () => {
    const view = failureView(failure({ kind: "tool", message: "HTTP 500" }))
    expect(view.label).toBe("Tool failed")
    expect(view.heading).toBe("A tool call failed at step 4")
    expect(view.said).toBeNull()
    expect(view.command).toBeNull()
    expect(view.storeTarget).toBeNull()
    expect(view.stepError).toBe("HTTP 500")
    expect(view.fromStep).toBe(true)
    expect(view.note).toBe(
      "Steps 1 to 3 are kept. A retry from this step reuses them."
    )
    expect(view.short).toBe("A retry reuses steps 1 to 3.")
  })

  test("a run that could not start, or whose tools do not match, offers only a new start", () => {
    for (const kind of ["start", "init_tools"] as const) {
      const view = failureView(failure({ kind, step: null }))
      expect(view.fromStep).toBe(false)
      expect(view.note).toBe("A retry starts the run again.")
    }
    expect(failureView(failure({ kind: "start" })).label).toBe(
      "Could not start"
    )
    expect(failureView(failure({ kind: "init_tools" })).label).toBe(
      "Tools do not match"
    )
  })

  test("a run with no kind keeps the old retry: from its step when it has one", () => {
    const atStep = failureView(failure({ kind: null, step: 2 }))
    expect(atStep.label).toBe("Failed")
    expect(atStep.heading).toBe("The run stopped at step 2")
    expect(atStep.fromStep).toBe(true)
    expect(atStep.short).toBe("A retry reuses step 1.")

    const noStep = failureView(failure({ kind: "platform", step: null }))
    expect(noStep.heading).toBe("The run failed")
    expect(noStep.fromStep).toBe(false)
    expect(noStep.note).toBe("A retry starts the run again.")
  })
})
