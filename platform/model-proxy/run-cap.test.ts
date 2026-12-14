// The spend cap that the proxy of a run holds (retry from a workspace spec
// 4.4). A pure test: no socket and no database.

import { expect, test } from "bun:test"

import { defineAgent, manual } from "../define"
import { modelProxyRun } from "./proxy"

const builder = defineAgent({
  id: "builder",
  description: "Builds tickets",
  model: "sonnet",
  pool: "plan",
  triggers: [manual()],
  tools: [],
  budget: { usdPerWeek: 100, atBudget: "queue" },
  limits: { maxTurns: 40, maxUsd: 25 },
  workspace: { repository: "example/project" },
  title: () => "Build",
  prompt: () => "Build the ticket.",
})

// Bug: the raised cap of a retry does not apply. The owner retries with a
// cap of 30, and the run still stops at the 25 of the agent.
test("the cap of the run wins over the cap of the agent", () => {
  const raised = modelProxyRun(builder, "sonnet", "limited", 30)
  expect(raised?.maxUsd).toBe(30)
  // The next fresh retry sets no cap, so it has the cap of the agent.
  const fresh = modelProxyRun(builder, "sonnet", "limited", null)
  expect(fresh?.maxUsd).toBe(25)
})
