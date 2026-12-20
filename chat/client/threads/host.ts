// The host-thread source of the browser build (desktop shell spec 5.4). The
// service serves no `/v1/threads` yet, so the browser build reads the host
// threads from `GET /api/threads/sidebar` and `GET /api/threads`, as the
// sidebar of today does, and maps each one to the shape of a summary. Then
// the rows, the groups and the search are the same code. The spec of the
// hub copy replaces this source with `/v1/threads` of the hub.
//
// The chat wall keeps `chat/` from the types of the service, so the shapes
// below hold only the fields that the map reads, as the host API gives them
// (`platform/http/api-types.ts`: `ApiThread`, `ThreadSidebarResponse`).
import { sourceUrl, SourceError, type Fetch } from "./wire"

import type { SessionState } from "../../protocol"
import type { ThreadRow } from "./gaps"

/** The `runner` of each host thread. The host is no runner of the protocol yet. */
export const HOST_RUNNER = "host"

/** The provider of the host runs: the host runs the Claude agent SDK. */
const HOST_PROVIDER = "claude"

export type HostRunState =
  | "queued"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled"

/** The fields of `ApiThread` that the map reads. */
export type HostThread = {
  /** The id of the first run, which names the thread. */
  chain: string
  title: string
  needsYou: boolean
  need: { kind: "answer" | "failed" | "host" | "offer"; since: string } | null
  snoozedUntil: string | null
  where:
    | { kind: "repository"; repository: string; branch: string | null }
    | { kind: "agent"; agentId: string }
  run: {
    state: HostRunState
    model: string | null
    createdAt: string
    startedAt: string | null
    endedAt: string | null
  }
  /** How many runs the thread has. */
  runs: number
}

/** The fields of `ThreadSidebarResponse` that the source reads. */
export type HostSidebar = {
  needsYou: HostThread[]
  working: HostThread[]
  snoozed: HostThread[]
  settled: HostThread[]
  settledCursor: string | null
}

/** The fields of `ThreadSectionResponse` that the source reads. */
export type HostSection = { threads: HostThread[]; nextCursor: string | null }

/**
 * The state name of a host thread, from its newest run: a queued run counts
 * as `running`, and a run that passed or that the owner cancelled leaves
 * the thread `idle`.
 */
export function hostState(run: HostRunState): SessionState {
  switch (run) {
    case "queued":
    case "running":
      return "running"
    case "waiting":
      return "waiting"
    case "failed":
      return "failed"
    case "succeeded":
    case "cancelled":
      return "idle"
  }
}

function msOf(text: string | null): number | null {
  if (text === null) return null
  const ms = Date.parse(text)
  return Number.isNaN(ms) ? null : ms
}

/**
 * The summary of a host thread. A host thread has no log, so its `seq` is
 * its count of runs, and its seen mark of the source is one less while the
 * host says that a failure is new to the owner. `ownerOf` then gives the
 * same "needs you" as the host. The host reasons "host" and "offer" come
 * from tables of the host, not from the wire, so the first build drops them
 * (spec 5.10).
 */
export function hostSummary(thread: HostThread): ThreadRow {
  const { run } = thread
  const seq = Math.max(1, thread.runs)
  const lastAt = msOf(run.endedAt) ?? msOf(run.startedAt) ?? msOf(run.createdAt)
  const state = hostState(run.state)
  const since =
    state === "waiting" && thread.need?.kind === "answer"
      ? msOf(thread.need.since)
      : state === "running"
        ? (msOf(run.startedAt) ?? msOf(run.createdAt))
        : lastAt
  const place =
    thread.where.kind === "repository"
      ? {
          repository: thread.where.repository,
          ...(thread.where.branch === null
            ? {}
            : { branch: thread.where.branch }),
        }
      : {}
  return {
    id: thread.chain,
    runner: HOST_RUNNER,
    ...(thread.title === "" ? {} : { title: thread.title }),
    state,
    needsYou: thread.needsYou,
    place,
    provider: HOST_PROVIDER,
    model: run.model ?? "",
    firstAt: null,
    lastAt,
    seq,
    archived: false,
    seenSeq: thread.need?.kind === "failed" ? seq - 1 : seq,
    ...(since === null ? {} : { stateSince: since }),
    snoozedUntil: msOf(thread.snoozedUntil),
  }
}

/** The summaries of host threads, each thread once, in their order. */
export function hostSummaries(threads: readonly HostThread[]): ThreadRow[] {
  const seen = new Set<string>()
  const out: ThreadRow[] = []
  for (const thread of threads) {
    if (seen.has(thread.chain)) continue
    seen.add(thread.chain)
    out.push(hostSummary(thread))
  }
  return out
}

/** How many settled threads the source reads past the 5 of the sidebar. */
export const HOST_SETTLED_PAGE = 50

async function hostGet(
  fetch: Fetch,
  url: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    cache: "no-store",
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) {
    throw new SourceError(
      response.status,
      `http_${response.status}`,
      `The host answered ${response.status}.`,
    )
  }
  return response.json()
}

/**
 * The host threads: each one that needs the owner, works or is snoozed,
 * and the newest settled ones (the 5 of the sidebar and one page more).
 */
export async function readHostThreads(
  fetch: Fetch,
  base: string,
  signal?: AbortSignal,
): Promise<ThreadRow[]> {
  const sidebar = (await hostGet(
    fetch,
    sourceUrl(base, "/api/threads/sidebar"),
    signal,
  )) as HostSidebar
  const threads = [
    ...sidebar.needsYou,
    ...sidebar.working,
    ...sidebar.snoozed,
    ...sidebar.settled,
  ]
  if (sidebar.settledCursor !== null) {
    const query = new URLSearchParams({
      section: "settled",
      limit: String(HOST_SETTLED_PAGE),
      before: sidebar.settledCursor,
    })
    const page = (await hostGet(
      fetch,
      sourceUrl(base, `/api/threads?${query}`),
      signal,
    )) as HostSection
    threads.push(...page.threads)
  }
  return hostSummaries(threads)
}

/**
 * Snoozes a host thread until a time, or wakes it with null: the host API
 * keeps the snooze of a host thread (spec 5.17).
 */
export async function writeHostSnooze(
  fetch: Fetch,
  base: string,
  thread: string,
  until: number | null,
): Promise<void> {
  const url = sourceUrl(
    base,
    `/api/threads/${encodeURIComponent(thread)}/snooze`,
  )
  const response =
    until === null
      ? await fetch(url, { method: "DELETE" })
      : await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ until: new Date(until).toISOString() }),
        })
  if (!response.ok) {
    throw new SourceError(
      response.status,
      `http_${response.status}`,
      `The host answered ${response.status}.`,
    )
  }
}
