import { expect, test } from "bun:test"

import { claudeWindow, codexWindows, makeLimits } from "."

test("a Codex window at 95% shows as allowed", () => {
  const windows = codexWindows({
    primary: { usedPercent: 95, windowDurationMins: 300, resetsAt: 1_000 },
    secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: 2_000 },
  })
  expect(windows).toEqual([
    {
      window: "five_hour",
      label: "5h",
      utilization: 0.95,
      resetsAt: 1_000,
      status: "allowed_warning",
    },
    {
      window: "seven_day",
      label: "Week",
      utilization: 0.4,
      resetsAt: 2_000,
      status: "allowed",
    },
  ])
})

test("the Claude limits of the last turn are lost when a Codex turn updates its own", () => {
  const limits = makeLimits(() => 500_000)
  const claude = claudeWindow({
    window: "seven_day",
    utilization: 0.3,
    resetsAt: 3_000,
    status: "allowed",
  })
  limits.update("claude", claude === null ? [] : [claude])
  limits.update(
    "codex",
    codexWindows({
      primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1_000 },
      secondary: null,
    }),
  )
  // A sparse Codex update names one window, and the other stays.
  limits.update(
    "codex",
    codexWindows({
      primary: null,
      secondary: {
        usedPercent: 20,
        windowDurationMins: 10_080,
        resetsAt: 2_000,
      },
    }),
  )
  const byProvider = Object.fromEntries(
    limits
      .list()
      .map((one) => [one.provider, one.windows.map((w) => w.window)]),
  )
  expect(byProvider).toEqual({
    claude: ["seven_day"],
    codex: ["five_hour", "seven_day"],
  })
})

test("a Claude 5h limit that reset still shows as reached", () => {
  let nowMs = 1_000_000
  const limits = makeLimits(() => nowMs)
  const reached = claudeWindow({
    window: "five_hour",
    utilization: 1,
    resetsAt: 1_100,
    status: "rejected",
  })
  limits.update("claude", reached === null ? [] : [reached])
  expect(limits.list()).toHaveLength(1)
  nowMs = 1_100_000
  expect(limits.list()).toEqual([])
})
