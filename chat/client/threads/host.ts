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
import { z } from "zod"

import { sourceUrl, SourceError, type Fetch } from "./wire"

import type { SessionState } from "../../protocol"
import type { ThreadRow } from "./gaps"

/** The `runner` of each host thread. The host is no runner of the protocol yet. */
export const HOST_RUNNER = "host"

/** The provider of the host runs: the host runs the Claude agent SDK. */
const HOST_PROVIDER = "claude"

const hostRunStateSchema = z.enum([
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
])

export type HostRunState = z.infer<typeof hostRunStateSchema>

/**
 * The fields of `ApiThread` that the map reads. The host API is no wire of
 * the protocol, so the source checks each thread, and leaves out one that
 * does not fit.
 */
const hostThreadSchema = z.object({
  /** The id of the first run, which names the thread. */
  chain: z.string(),
  title: z.string(),
  needsYou: z.boolean(),
  need: z
    .object({
      kind: z.enum(["answer", "failed", "host", "offer"]),
      since: z.string(),
    })
    .nullable(),
  snoozedUntil: z.string().nullable(),
  where: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("repository"),
      repository: z.string(),
      branch: z.string().nullable(),
    }),
    z.object({ kind: z.literal("agent"), agentId: z.string() }),
  ]),
  run: z.object({
    state: hostRunStateSchema,
    model: z.string().nullable(),
    createdAt: z.string(),
    startedAt: z.string().nullable(),
    endedAt: z.string().nullable(),
  }),
  /** How many runs the thread has. */
  runs: z.number(),
})

export type HostThread = z.infer<typeof hostThreadSchema>

/** The threads of a list of the host API that fit the schema. */
const hostThreadsSchema = z.array(z.unknown()).transform((items) => {
  const threads: HostThread[] = []
  for (const item of items) {
    const parsed = hostThreadSchema.safeParse(item)
    if (parsed.success) threads.push(parsed.data)
  }
  return threads
})

/**
 * A run profile that waits for the owner's approval (`ApiProfileNeed`). It
 * needs the owner, as a thread that waits for an answer does (spec 5.10).
 */
const hostProfileWaitSchema = z.object({
  /** `owner/name`. */
  repository: z.string(),
  /** A state of a newer host reads as `invalid`: it still needs you. */
  state: z.enum(["valid", "invalid", "removed"]).catch("invalid"),
  /** The repository has an approved profile, so this one changes it. */
  changed: z.boolean().catch(false),
  since: z.string(),
})

/** A run profile that waits for the owner, from the host. */
export type ProfileWait = {
  repository: string
  state: z.infer<typeof hostProfileWaitSchema>["state"]
  changed: boolean
  /** When the wait started, in ms, or null. */
  since: number | null
}

/** The waiting profiles of the sidebar answer that fit the schema. */
const hostProfileWaitsSchema = z
  .array(z.unknown())
  .catch([])
  .transform((items) => {
    const waits: ProfileWait[] = []
    const seen = new Set<string>()
    for (const item of items) {
      const parsed = hostProfileWaitSchema.safeParse(item)
      if (!parsed.success) continue
      const key = parsed.data.repository.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      waits.push({
        repository: parsed.data.repository,
        state: parsed.data.state,
        changed: parsed.data.changed,
        since: msOf(parsed.data.since),
      })
    }
    // Newest wait first. A wait with no time goes last.
    return waits.toSorted((a, b) => {
      if (a.since === b.since) return 0
      if (a.since === null) return 1
      if (b.since === null) return -1
      return b.since - a.since
    })
  })

/** The fields of `ThreadSidebarResponse` that the source reads. */
const hostSidebarSchema = z.object({
  needsYou: hostThreadsSchema,
  /** A host of before the profiles gives none. */
  profiles: hostProfileWaitsSchema.optional().transform((waits) => waits ?? []),
  working: hostThreadsSchema,
  snoozed: hostThreadsSchema,
  settled: hostThreadsSchema,
  settledCursor: z.string().nullable().catch(null),
})

/** The fields of `ThreadSectionResponse` that the source reads. */
const hostSectionSchema = z.object({ threads: hostThreadsSchema })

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

/** The settled threads of the sidebar answer of the host API. */
const HOST_SIDEBAR_SETTLED = 5

function hostRefusal(response: Response): SourceError {
  return new SourceError(
    response.status,
    `http_${response.status}`,
    `The host answered ${response.status}.`,
  )
}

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
  if (!response.ok) throw hostRefusal(response)
  return response.json()
}

/** An answer of the host API that fits a schema, or a `SourceError`. */
function parseHost<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new SourceError(200, "host_invalid", "The host gave no thread list.")
  }
  return parsed.data
}

/** What one read of the host gives: its threads and its waiting profiles. */
export type HostRead = { rows: ThreadRow[]; profiles: ProfileWait[] }

/**
 * The host threads: each one that needs the owner, works or is snoozed,
 * and the newest settled ones (the 5 of the sidebar and one page more).
 * Also the run profiles that wait for the owner, from the same answer.
 *
 * The settled page starts at the newest thread, so it needs no cursor from
 * the sidebar answer. The two reads go out at once, and each URL is fixed,
 * so the Link header of a page can name both (platform/http/page-reads.ts).
 * The page holds the 5 of the sidebar again, and `hostSummaries` keeps each
 * thread once.
 */
export async function readHostThreads(
  fetch: Fetch,
  base: string,
  signal?: AbortSignal,
): Promise<HostRead> {
  const query = new URLSearchParams({
    section: "settled",
    limit: String(HOST_SIDEBAR_SETTLED + HOST_SETTLED_PAGE),
  })
  const [sidebarBody, pageBody] = await Promise.all([
    hostGet(fetch, sourceUrl(base, "/api/threads/sidebar"), signal),
    hostGet(fetch, sourceUrl(base, `/api/threads?${query}`), signal),
  ])
  const sidebar = parseHost(hostSidebarSchema, sidebarBody)
  const page = parseHost(hostSectionSchema, pageBody)
  const rows = hostSummaries([
    ...sidebar.needsYou,
    ...sidebar.working,
    ...sidebar.snoozed,
    ...sidebar.settled,
    ...page.threads,
  ])
  return { rows, profiles: sidebar.profiles }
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
  if (!response.ok) throw hostRefusal(response)
}

/**
 * Marks a host thread as seen: a failed thread then leaves "needs you" on
 * the host too, for each tab and device that reads it.
 */
export async function writeHostSeen(
  fetch: Fetch,
  base: string,
  thread: string,
): Promise<void> {
  const response = await fetch(
    sourceUrl(base, `/api/threads/${encodeURIComponent(thread)}/seen`),
    { method: "POST" },
  )
  if (!response.ok) throw hostRefusal(response)
}

/** Names a host thread: `PUT /api/threads/:chain/title`, 1 to 60 characters. */
export async function writeHostTitle(
  fetch: Fetch,
  base: string,
  thread: string,
  title: string,
): Promise<void> {
  const response = await fetch(
    sourceUrl(base, `/api/threads/${encodeURIComponent(thread)}/title`),
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    },
  )
  if (!response.ok) throw hostRefusal(response)
}

/**
 * Dismisses a host thread (spec 5.17): `POST /api/threads/:chain/settle`.
 * The host refuses a thread that waits for an answer.
 */
export async function writeHostSettle(
  fetch: Fetch,
  base: string,
  thread: string,
): Promise<void> {
  const response = await fetch(
    sourceUrl(base, `/api/threads/${encodeURIComponent(thread)}/settle`),
    { method: "POST" },
  )
  if (!response.ok) throw hostRefusal(response)
}
