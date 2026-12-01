// The event watcher (M2 spec 7): a check fails on GitHub, and the agent tells
// the owner why. The GitHub App sends each of its events to the webhook of this
// agent. Only a failed check suite of a branch starts a run. The agent reads
// with its tools and can write only to its own store.

import { defineAgent, webhook, type Agent } from "@/platform/define"
import { cloudflare, github, kv, type GitHubTools } from "@/platform/tools"

import {
  checkSuiteEvent,
  failedSuite,
  watcherResult,
  watcherTitle,
} from "./event-watcher-event"
import { watcherPrompt } from "./event-watcher-prompt"

export function createEventWatcher(
  options: { github?: GitHubTools } = {}
): Agent {
  const tools = options.github ?? github
  return defineAgent({
    id: "event-watcher",
    description: "Reads a failed check and tells the owner why it failed",
    model: "claude-haiku-5-5",
    pool: "api",
    triggers: [
      webhook({
        signatureHeader: "x-hub-signature-256",
        deliveryIdHeader: "x-github-delivery",
        eventHeader: "x-github-event",
        input: checkSuiteEvent,
        select: ({ event, body, receivedAt }) =>
          failedSuite(event, body, receivedAt),
      }),
    ],
    tools: [
      tools.suite,
      tools.jobLog,
      tools.diff,
      tools.history,
      cloudflare.buildLog,
      kv.get,
      kv.set,
    ],
    // The store is the memory of the agent, so a set needs no approval.
    policy: { "kv.set": "auto" },
    budget: { usdPerMonth: 10, atBudget: "queue" },
    limits: { maxTurns: 30 },
    result: watcherResult,
    title: ({ input }) => watcherTitle(input),
    prompt: ({ input, now, runNumber }) => watcherPrompt(input, now, runNumber),
  })
}

export default createEventWatcher()
