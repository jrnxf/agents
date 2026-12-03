import { z } from "zod"

import { defineAgent, defineTool, manual } from "@jrnxf/agents/define"

// A tool that greets one person and counts the greetings of that person in
// the store of the agent. The store keeps its keys from one run to the next.
export const greet = defineTool({
  name: "hello.greet",
  description:
    "Greet one person by name. Say if this person was greeted before.",
  effect: "write",
  input: z.object({ name: z.string().trim().min(1).max(80) }),
  handler: async ({ name }, { store }) => {
    const key = `greetings:${name.toLowerCase()}`
    const before = (await store.get(key))?.value
    const count = typeof before === "number" ? before + 1 : 1
    await store.set(key, count)
    return count === 1
      ? `Hello, ${name}!`
      : `Hello again, ${name}. This is greeting ${count}.`
  },
})

export default defineAgent({
  id: "hello",
  description: "Greets a person and remembers who it greeted before.",
  model: "claude-haiku-5-5",
  pool: "plan",
  triggers: [manual({ input: { label: "Name", required: true } })],
  tools: [greet],
  // A write tool asks the owner before each call by default. This one only
  // counts, so it runs with no question.
  policy: { "hello.greet": "auto" },
  budget: { usdPerWeek: 0.25, atBudget: "queue" },
  limits: { maxTurns: 4 },
  title: ({ input }) => `Greet ${String(input ?? "")}`.trim(),
  prompt: ({ input }) =>
    `Call hello.greet with the name ${JSON.stringify(String(input ?? ""))}. Then answer with the text it gave.`,
})
