// The dry run of the CI fix run (ticket loop spec 15, "CI fix runs"). A red
// `check_suite` of the GitHub App on the head of a pull request that a chat
// opened writes one log line: the run, the chat, the pull request, the head,
// the conclusion, and whether a follow-up of that run would pass its checks
// now. It starts no run, writes no row and calls no GitHub API. The lines
// give the rate of red pull requests that the CI fix run waits for.
//
// The payload, from the GitHub page "Webhook events and payloads"
// (check_suite): `action`, `check_suite.conclusion`, `check_suite.head_sha`
// and `repository.full_name`. The App gets the suites of other apps too
// (M2 event watcher spec 2.1), so one commit can send several red suites.

import { z } from "zod"

import { followUpRefusalNow } from "../controls/follow-up"
import { chainTip } from "../db/chains"
import { getRun } from "../db/runs"
import {
  listPullRequestHeads,
  type PullRequestRow,
  type RunWorkspace,
} from "../db/workspaces"

import type { Db } from "../db/pool"

/** The conclusions that a CI fix run would answer. */
const redConclusions = ["failure", "timed_out"] as const

const suiteEvent = z.object({
  action: z.literal("completed"),
  check_suite: z.object({
    conclusion: z.enum(redConclusions),
    head_sha: z.string().regex(/^[0-9a-f]{40}$/),
  }),
  repository: z.object({
    full_name: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/),
  }),
})

/** The prefix of each line, for a grep of the journal. */
export const dryRunPrefix = "CI fix dry run:"

export type CiRedMatch = {
  runId: string
  chain: string
  repository: string
  pullRequest: number
  headSha: string
  conclusion: (typeof redConclusions)[number]
  /** Null when a follow-up of the run would pass its checks now. */
  refusal: string | null
}

/**
 * Matches a `check_suite` delivery to one run of each chat whose pull
 * request has the head of the suite, and logs one line for each chat. A green
 * suite, another action or an unknown head logs nothing.
 */
export async function detectCiRed(
  deps: { db: Db; log: (message: string) => void },
  deliveryId: string,
  body: unknown,
): Promise<CiRedMatch[]> {
  const parsed = suiteEvent.safeParse(body)
  if (!parsed.success) return []
  const { check_suite: suite, repository } = parsed.data
  const rows = await listPullRequestHeads(
    deps.db,
    repository.full_name,
    suite.head_sha,
  )
  const matches: CiRedMatch[] = []
  for (const [chain, rowsOfChat] of byChat(rows)) {
    // The tip of the chat when its row has the head, else the newest run
    // that has it. A follow-up copies the GitHub record of its source, so
    // one chat can hold several rows with the same head.
    const tip = await chainTip(deps.db, chain)
    const workspace =
      rowsOfChat.find((row) => row.runId === tip) ?? rowsOfChat[0]
    if (workspace === undefined) continue
    const source = await getRun(deps.db, workspace.runId)
    if (source === null || workspace.pullRequest === null) continue
    const refusal = await followUpRefusalNow(deps.db, source, workspace)
    const match: CiRedMatch = {
      runId: source.id,
      chain,
      repository: repository.full_name,
      pullRequest: workspace.pullRequest,
      headSha: suite.head_sha,
      conclusion: suite.conclusion,
      refusal: refusal?.code ?? null,
    }
    matches.push(match)
    deps.log(matchLine(match, deliveryId))
  }
  return matches
}

/** The rows of each chat, newest run first, as the query sorts them. */
function byChat(rows: readonly PullRequestRow[]): Map<string, RunWorkspace[]> {
  const chats = new Map<string, RunWorkspace[]>()
  for (const { workspace, chain } of rows) {
    const list = chats.get(chain) ?? []
    list.push(workspace)
    chats.set(chain, list)
  }
  return chats
}

function matchLine(match: CiRedMatch, deliveryId: string): string {
  const allowed = match.refusal === null ? "yes" : `no (${match.refusal})`
  return `${dryRunPrefix} run ${match.runId}, chat ${match.chain}, ${match.repository}#${match.pullRequest}, head ${match.headSha}, conclusion ${match.conclusion}, follow-up allowed ${allowed}, delivery ${deliveryId}.`
}
