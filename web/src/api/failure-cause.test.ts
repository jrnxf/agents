import { describe, expect, test } from "bun:test"

import { causeView, type CauseInput } from "./failure-cause"

import type { ApiFailureCause, ApiLimitRecord } from "@platform/http/api-types"

const now = Date.parse("2026-12-06T10:00:00Z")

function budget(overrides: Partial<ApiLimitRecord> = {}): ApiLimitRecord {
  return {
    limit: "agent_budget",
    scope: "agent",
    held: true,
    used: 5.02,
    max: 5,
    unit: "usd",
    need: null,
    window: "month",
    resetsAt: "2027-01-01T00:00:00.000Z",
    settings: [{ key: "budget.usdPerMonth", where: "agent", change: "raise" }],
    overridable: true,
    override: null,
    holds: [],
    ...overrides,
  }
}

function cause(overrides: Partial<ApiFailureCause>): ApiFailureCause {
  return {
    layer: "model_api",
    class: "input",
    status: null,
    errorType: null,
    requestId: null,
    upstreamRequestId: null,
    limits: [],
    ...overrides,
  }
}

function view(overrides: Partial<CauseInput>) {
  return causeView({
    cause: cause({}),
    step: 3,
    stepCopyOk: true,
    pool: "plan",
    agentId: "coding-agent",
    request: null,
    endedAt: "2026-12-06T09:00:00Z",
    queued: false,
    now,
    ...overrides,
  })
}

describe("causeView", () => {
  // Bug: a run that the kernel killed at its memory limit tells the owner
  // to fix the input, and offers a retry from the step that fails again.
  test("a kill at the memory limit names the kill and the setting to raise", () => {
    const memory = view({
      step: 107,
      cause: cause({
        layer: "sandbox",
        class: "limit",
        limits: [
          budget({
            limit: "run_memory",
            scope: "run",
            used: 2048,
            max: 2048,
            unit: "mb",
            window: null,
            resetsAt: null,
            settings: [
              {
                key: "limits.memoryMb",
                where: "repository",
                change: "raise",
              },
            ],
            overridable: false,
          }),
        ],
      }),
    })

    expect(memory.title).toBe("The memory of this sandbox is at its limit")
    expect(memory.say).toContain("killed claude at step 107")
    expect(memory.say).toContain("2048 MB of 2048 MB")
    expect(memory.fix[0]).toBe(
      "Raise `limits.memoryMb` in the run profile of the repository (`.agents/profile.jsonc`).",
    )
    expect(memory.retry).toMatchObject({ from: "start", first: false })
  })

  // Bug: a 529 puts the retry last, behind a fix that does not exist, and a
  // 401 offers the retry first, though it fails again the same way.
  test("only a cause out of reach puts the retry first", () => {
    const busy = view({
      cause: cause({ class: "unreachable", status: 529 }),
    })
    const refused = view({
      cause: cause({ class: "credential", status: 401 }),
    })
    expect(busy.retry?.first).toBe(true)
    expect(refused.retry?.first).toBe(false)
  })

  // Bug: a sandbox or result failure at step 3 offers "Retry from step 3",
  // but only a failed model request or tool call can go on from a step.
  test("a retry goes on from the failed step only for a layer inside a step", () => {
    expect(view({ cause: cause({ layer: "tool" }) }).retry?.from).toBe("step")
    expect(view({ cause: cause({ layer: "sandbox" }) }).retry?.from).toBe(
      "start",
    )
    expect(view({ cause: cause({ layer: "schema" }) }).retry?.from).toBe(
      "start",
    )
    expect(
      view({ cause: cause({ layer: "tool" }), stepCopyOk: false }).retry?.from,
    ).toBe("start")
  })

  // Bug: "Start past the limit" shows on a failed run, or a second time on a
  // run already started past it, and the endpoint answers 409.
  test("the override shows only for a queued run that a budget holds with no override", () => {
    const held = cause({ layer: "budget", class: "limit", limits: [budget()] })
    expect(view({ cause: held, step: null, queued: true }).override).toBe(true)
    expect(view({ cause: held, step: null, queued: true }).retry).toBeNull()
    expect(view({ cause: held, step: null, queued: false }).override).toBe(
      false,
    )
    const twice = cause({
      layer: "budget",
      class: "limit",
      limits: [
        budget({ override: { by: "owner", at: "2026-12-06T09:30:00Z" } }),
      ],
    })
    expect(view({ cause: twice, step: null, queued: true }).override).toBe(
      false,
    )
    const plan = cause({
      layer: "budget",
      class: "limit",
      limits: [budget({ limit: "plan_ceiling", overridable: false })],
    })
    expect(view({ cause: plan, step: null, queued: true }).override).toBe(false)
  })
})
