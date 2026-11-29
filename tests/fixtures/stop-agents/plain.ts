import { defineAgent, manual } from "@/platform/define"

// The agent of platform/main.test.ts. It has no tools, so the system:init of
// tests/fixtures/sdk/text.jsonl matches it. The fake claude plays the run.
export default defineAgent({
  id: "plain",
  description: "An agent for the stop tests. It has no tools.",
  model: "claude-haiku-5-5",
  pool: "plan",
  triggers: [manual()],
  tools: [],
  budget: { usdPerWeek: 5, atBudget: "ask" },
  limits: { maxTurns: 3 },
  title: () => "Plain",
  prompt: () => "Say hello.",
})
