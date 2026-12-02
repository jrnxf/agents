import { z } from "zod"

import {
  defineAgent,
  manual,
  schedule,
  type AgentResult,
  type AnyTool,
} from "@jrnxf/agents/define"
import { createFetchTool, fetchPage, kv } from "@jrnxf/agents/tools"

import {
  digestFoldLabel,
  digestPrompt,
  quietFoldLabel,
  quietSentence,
} from "./digest-prompt"
import { mailSend } from "./tools/mail"
import { createRssFetchTool, rssFetch } from "./tools/rss"

function formatDay(now: Date): string {
  return now.toISOString().slice(0, 10)
}

// The sentence is "Digest sent, N items" with a whole number N (spec 8). A
// run with no new item sends no mail and says so, so it is not a sent digest.
// The API needs one object at the root, so the refine keeps each sentence
// with its own fold label.
const digestResult: z.ZodType<AgentResult> = z
  .object({
    sentence: z.union([
      z.string().regex(/^Digest sent, \d+ items$/),
      z.literal(quietSentence),
    ]),
    foldLabel: z.enum([digestFoldLabel, quietFoldLabel]),
  })
  .refine(
    (result) =>
      (result.sentence === quietSentence) ===
      (result.foldLabel === quietFoldLabel),
    { message: "The sentence and the fold label do not match." }
  )

/**
 * The definition of the digest. The default export uses the real mail tool and
 * allows no private host. A test passes a mail tool that talks to a local SMTP
 * server, and the host of its local feed server in `allowHosts`.
 */
export function createDailyDigest(
  options: { mail?: AnyTool; allowHosts?: readonly string[] } = {}
) {
  const { allowHosts } = options
  const feedTool = allowHosts ? createRssFetchTool({ allowHosts }) : rssFetch
  const pageTool = allowHosts ? createFetchTool({ allowHosts }) : fetchPage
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
    tools: [feedTool, pageTool, kv.get, kv.set, options.mail ?? mailSend],
    policy: { "mail.send": "auto", "kv.set": "auto" },
    budget: { usdPerMonth: 10, atBudget: "queue" },
    limits: { maxTurns: 40 },
    title: ({ now }) => `Digest for ${formatDay(now)}`,
    prompt: ({ now, input }) => digestPrompt(input, now),
    result: digestResult,
  })
}

export default createDailyDigest()
