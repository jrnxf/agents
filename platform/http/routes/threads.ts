// The thread feed of the Runs screen and the agent page, and the open of a
// thread. A thread is a first run and its follow-ups (interactive session
// 5.1). The feed pages by thread, and each count counts threads by the state
// of the newest run.

import { listRunsById } from "../../db/runs"
import {
  countThreads,
  listPinnedThreads,
  listThreads,
  markThreadSeen,
  type ThreadCursor,
  type ThreadRow,
} from "../../db/threads"
import { listAllMissedSlots } from "../../db/triggers"
import { missedReason, queuedReason } from "../../runs/feed"
import { pullKey, type PullStates } from "../../runs/pull-states"
import { HttpError, json, type Route } from "../router"
import { positiveInteger, toApiMissed, triggerKinds, uuidPattern } from "./runs"

import type { Db } from "../../db/pool"
import type { Registry } from "../../registry"
import type { Executor } from "../../runs/executor"
import type {
  ApiMissedSlots,
  ApiThread,
  ApiThreadCounts,
  ApiThreadEntry,
  ApiThreadFilter,
  ThreadFeedResponse,
  ThreadSeenResponse,
} from "../api-types"
import type { RunExtras } from "./run-extras"

export const threadFilters = [
  "all",
  "needs-you",
  "pull-request",
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
  "missed",
] as const satisfies readonly ApiThreadFilter[]

function parseFilter(value: string | null): ApiThreadFilter {
  if (value === null || value === "") return "all"
  const found = threadFilters.find((filter) => filter === value)
  if (found === undefined) {
    throw new HttpError(
      400,
      "bad_request",
      `The query "filter" must be ${threadFilters.join(", ")}.`,
    )
  }
  return found
}

// The cursor is `<ms>_<chain>`: the time of the newest run and the chain of
// the last thread of the page before.
function parseCursor(value: string | null): ThreadCursor | undefined {
  if (value === null) return undefined
  const match = /^(\d{1,15})_([0-9a-f-]{36})$/i.exec(value)
  if (match === null || !uuidPattern.test(match[2] ?? "")) {
    throw new HttpError(
      400,
      "bad_request",
      'The query "before" is not a cursor of this list.',
    )
  }
  return { ms: Number(match[1]), chain: match[2] ?? "" }
}

/** Newest first. A missed entry sits at the start of the service that found it. */
function feedOf(
  threads: readonly ApiThread[],
  missed: readonly ApiMissedSlots[],
): ApiThreadEntry[] {
  return [
    ...threads.map((thread) => ({
      at: Date.parse(thread.run.createdAt),
      entry: { kind: "thread", thread } as ApiThreadEntry,
    })),
    ...missed.map((entry) => ({
      at: Date.parse(entry.to),
      entry: {
        kind: "missed",
        missed: entry,
        reason: missedReason(entry),
      } as ApiThreadEntry,
    })),
  ]
    .toSorted((a, b) => b.at - a.at)
    .map((item) => item.entry)
}

export function threadRoutes(deps: {
  db: Db
  registry: Registry
  executor: Executor
  runExtras: RunExtras
  pullStates: PullStates
}): Route[] {
  /** The API threads of the rows, with their newest runs and pull requests. */
  async function toApiThreads(
    rows: readonly ThreadRow[],
  ): Promise<ApiThread[]> {
    const records = await listRunsById(
      deps.db,
      rows.map((row) => row.newest),
    )
    const runs = new Map(
      (await deps.runExtras(records)).map((run) => [run.id, run]),
    )
    const states = await deps.pullStates.states(
      rows.flatMap((row) => (row.pullRequest ? [row.pullRequest] : [])),
    )
    return rows.flatMap((row): ApiThread[] => {
      const run = runs.get(row.newest)
      // A run that a delete removed after the list read.
      if (run === undefined) return []
      const pull = row.pullRequest
      return [
        {
          chain: row.chain,
          title: row.title,
          run,
          runs: row.runs,
          costUsd: row.costUsd,
          endedMs: row.endedMs,
          needsYou: row.needsYou,
          pullRequest:
            pull === null
              ? null
              : {
                  number: pull.number,
                  url: `https://github.com/${pull.repository}/pull/${pull.number}`,
                  branch: pull.branch,
                  repository: pull.repository,
                  state: states.get(pullKey(pull)) ?? null,
                },
          queuedReason:
            run.state === "queued"
              ? (deps.executor.holdReason(run.id) ?? queuedReason)
              : null,
        },
      ]
    })
  }

  return [
    {
      method: "GET",
      path: "/api/threads",
      handler: async ({ url }) => {
        const limit =
          positiveInteger("limit", url.searchParams.get("limit"), 200) ?? 50
        const before = parseCursor(url.searchParams.get("before"))
        const filter = parseFilter(url.searchParams.get("filter"))
        const agentId = url.searchParams.get("agent") ?? undefined
        if (agentId !== undefined && deps.registry.get(agentId) === undefined) {
          throw new HttpError(
            404,
            "not_found",
            `No agent with id "${agentId}".`,
          )
        }
        const triggerQuery = url.searchParams.get("trigger")
        const trigger =
          triggerQuery === null
            ? undefined
            : triggerKinds.find((kind) => kind === triggerQuery)
        if (triggerQuery !== null && trigger === undefined) {
          throw new HttpError(
            400,
            "bad_request",
            `The query "trigger" must be ${triggerKinds.join(", ")}.`,
          )
        }
        const cut = {
          ...(agentId === undefined ? {} : { agentId }),
          ...(trigger === undefined ? {} : { trigger }),
        }
        // A missed slot is a slot of a schedule, so another trigger hides it.
        const allMissed =
          trigger === undefined || trigger === "schedule"
            ? (await listAllMissedSlots(deps.db, agentId)).map(toApiMissed)
            : []
        const page =
          filter === "missed"
            ? { threads: [], nextCursor: null }
            : await listThreads(deps.db, {
                ...cut,
                filter,
                limit,
                ...(before === undefined ? {} : { before }),
              })
        const first = before === undefined
        const pinned =
          first && filter === "all" ? await listPinnedThreads(deps.db, cut) : []
        const missed =
          first && (filter === "all" || filter === "missed") ? allMissed : []
        const [threads, pinnedThreads, found] = await Promise.all([
          toApiThreads(page.threads),
          toApiThreads(pinned),
          countThreads(deps.db, cut),
        ])
        const counts: ApiThreadCounts = {
          ...found.states,
          all: found.threads,
          "needs-you": found.needsYou,
          "pull-request": found.pullRequest,
          missed: allMissed.length,
        }
        const body: ThreadFeedResponse = {
          pinned: pinnedThreads,
          feed: feedOf(threads, missed),
          counts,
          totals: { runs: found.runs, costUsd: found.costUsd },
          nextCursor: page.nextCursor
            ? `${page.nextCursor.ms}_${page.nextCursor.chain}`
            : null,
        }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/threads/:chain/seen",
      handler: async ({ params }) => {
        const chain = params.chain ?? ""
        const found =
          uuidPattern.test(chain) && (await markThreadSeen(deps.db, chain))
        if (!found) {
          throw new HttpError(404, "not_found", `No thread with id "${chain}".`)
        }
        const body: ThreadSeenResponse = { chain }
        return json(body)
      },
    },
  ]
}
