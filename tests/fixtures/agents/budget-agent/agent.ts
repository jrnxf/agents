import { defineAgent, manual } from "@jrnxf/agents/define"

import { askTools } from "../ask-agent/agent"

// An agent whose budget asks before its first call, for the guard of a
// budget approval (e2e/waiting-state.spec.ts). Its budget is below the cost
// of one model request, so the live check asks at the first call of each
// run. It plays defer-allow, so it has the tools of ask-agent.
export default defineAgent({
  id: "budget-agent",
  description: "An agent for the budget tests. Its budget asks at once.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 0.000001, atBudget: "ask" },
  triggers: [manual()],
  tools: askTools,
  limits: { maxTurns: 6 },
  title: () => "Budget agent",
  prompt: () => 'Save a note titled "trip" with the body "pack the tent".',
})
