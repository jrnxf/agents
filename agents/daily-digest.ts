import { z } from "zod"

import {
  defineAgent,
  manual,
  schedule,
  type AgentResult,
  type AnyTool,
} from "@/platform/define"
import { fetchPage, kv } from "@/platform/tools"

import {
  digestFoldLabel,
  digestPrompt,
  quietFoldLabel,
  quietSentence,
} from "./digest-prompt"
import { mailSend } from "./tools/mail"
import { rssFetch } from "./tools/rss"

function formatDay(now: Date): string {
  return now.toISOString().slice(0, 10)
}

// The sentence is "Digest sent, N items" with a whole number N (spec 8). A
// run with no new item sends no mail and says so, so it is not a sent digest.
const digestResult: z.ZodType<AgentResult> = z.union([
  z.object({
    sentence: z.string().regex(/^Digest sent, \d+ items$/),
    foldLabel: z.literal(digestFoldLabel),
  }),
  z.object({
    sentence: z.literal(quietSentence),
    foldLabel: z.literal(quietFoldLabel),
  }),
])

/**
 * The definition of the digest. The default export uses the real mail tool.
 * A test passes a mail tool that talks to a local SMTP server.
 */
export function createDailyDigest(options: { mail?: AnyTool } = {}) {
  return defineAgent({
    id: "daily-digest",
    description: "Morning summary of feeds",
    model: "claude-haiku-5-5",
    pool: "api",
    triggers: [
      // 07:00 UTC each day. A slot that the service missed still runs up to
      // 12 hours late.
      schedule({ cron: "0 7 * * *", timeZone: "Etc/UTC", catchUp: "12h" }),
      manual({ input: { label: "Note for this run", required: false } }),
    ],
    tools: [rssFetch, fetchPage, kv.get, kv.set, options.mail ?? mailSend],
    policy: { "mail.send": "auto", "kv.set": "auto" },
    budget: { usdPerMonth: 10, atBudget: "queue" },
    limits: { maxTurns: 40 },
    title: ({ now }) => `Digest for ${formatDay(now)}`,
    prompt: ({ now, input }) => digestPrompt(input, now),
    result: digestResult,
  })
}

export default createDailyDigest()
