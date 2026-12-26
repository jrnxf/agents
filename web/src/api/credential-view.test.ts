import { expect, test } from "bun:test"

import { reduceCredentials } from "./credential-view"
import { reduceLiveRuns } from "./live-frames"

import type { ApiCredentialPause } from "@platform/http/api-types"

const pause = (pool: ApiCredentialPause["pool"]): ApiCredentialPause => ({
  pool,
  variable: pool === "plan" ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY",
  pausedAt: "2026-12-15T08:00:00.000Z",
  status: 401,
  runId: null,
  waiting: { runs: 2, agents: ["inbox"] },
  checkedAt: null,
  checkResult: null,
})

// The bug: the banner stays after the pool resumes. A resume sends a
// `credentials` frame with the pool left out, and the answer of "Check now"
// has no pause. Each must take the band away, and keep the other pool.
test("the banner stays after the pool resumes", () => {
  const both = reduceCredentials([], {
    type: "credentials",
    pools: [pause("plan"), pause("api")],
  })
  expect(both.map((p) => p.pool)).toEqual(["plan", "api"])

  const planResumed = reduceCredentials(both, {
    type: "credentials",
    pools: [pause("api")],
  })
  expect(planResumed.map((p) => p.pool)).toEqual(["api"])

  const checked = reduceCredentials(planResumed, {
    type: "checked",
    pool: "api",
    pause: null,
  })
  expect(checked).toEqual([])

  // A frame of another kind leaves the pauses as they are, and the live
  // runs ignore a credentials frame.
  expect(reduceCredentials(both, { type: "snapshot", runs: [] })).toBe(both)
  expect(reduceLiveRuns([], { type: "credentials", pools: both })).toEqual([])
})
