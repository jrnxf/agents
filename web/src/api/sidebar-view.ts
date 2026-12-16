import { sinceLabel } from "./repository-view"

// What a "needs you" row of the sidebar says: the state word and its age,
// and where the thread works. The service names the need and the place of
// each thread (ApiThread.need and ApiThread.where). This file turns them
// into the words of the row.
import type {
  ApiThreadNeed,
  ApiThreadWhere,
  ApiTriggerKind,
} from "@platform/http/api-types"

export type NeedKind = ApiThreadNeed["kind"]

/** The state word of each need. An offer has one word for every label. */
export const needWords: Record<NeedKind, string> = {
  answer: "Answer",
  offer: "Offer",
  failed: "Failed",
}

/** How the first run of a thread with no repository started. */
const triggerWords: Record<ApiTriggerKind, string> = {
  schedule: "on schedule",
  webhook: "webhook",
  manual: "manual",
  retry: "retry",
  ticket: "ticket",
  followup: "follow-up",
  reminder: "reminder",
  finding: "finding",
}

export type WhereLine = {
  /** The name that the mark draws: the repository name, else the agent. */
  mark: string
  /** The first words: the repository name, else the agent id. */
  name: string
  /** The pull request, the branch, or how the run started. Null with none. */
  at: string | null
}

/**
 * The first line of a row: the repository with its pull request or branch,
 * or for a thread with no repository the agent and how its run started. The
 * owner of a repository is left out, as the sidebar is narrow.
 */
export function whereLine(where: ApiThreadWhere): WhereLine {
  if (where.kind === "agent") {
    return {
      mark: where.agentId,
      name: where.agentId,
      at: triggerWords[where.trigger],
    }
  }
  const name = where.repository.split("/").at(-1) ?? where.repository
  return {
    mark: name,
    name,
    at: where.pullRequest === null ? where.branch : `#${where.pullRequest}`,
  }
}

/** The age of a need: "now" under a minute, then "12m", "3h", "2d". */
export function needAge(since: string, nowMs: number): string {
  return nowMs - Date.parse(since) < 60_000 ? "now" : sinceLabel(since, nowMs)
}

/**
 * The two letters of a mark: the first letters of the first two words of
 * the name, else its first two letters.
 */
export function markLetters(name: string): string {
  const words = name.split(/[^a-z0-9]+/i).filter((word) => word !== "")
  const [first = "", second] = words
  const letters =
    second === undefined ? first.slice(0, 2) : `${first[0]}${second[0]}`
  return letters.toUpperCase()
}

/** The hue of a mark, from 0 to 359: a hash of the name. */
export function markHue(name: string): number {
  let hue = 0
  for (const char of name) hue = (hue * 31 + (char.codePointAt(0) ?? 0)) % 360
  return hue
}

/** How the owner orders the needs-you rows. */
export type NeedsYouOrder = "need" | "agent" | "repository" | "newest"

/** The order menu, in its order. "need" is the default. */
export const needsYouOrders: { value: NeedsYouOrder; label: string }[] = [
  { value: "need", label: "What you do" },
  { value: "agent", label: "Agent" },
  { value: "repository", label: "Repository" },
  { value: "newest", label: "Newest first" },
]

/** What the owner picked in the order menu. */
export type NeedsYouDisplay = { order: NeedsYouOrder; stack: boolean }

export const defaultNeedsYouDisplay: NeedsYouDisplay = {
  order: "need",
  stack: true,
}

/**
 * A stored display, or the default for each field that is missing or not
 * valid. Storage is data from an older build, so each field is checked.
 */
export function toNeedsYouDisplay(value: unknown): NeedsYouDisplay {
  if (typeof value !== "object" || value === null) return defaultNeedsYouDisplay
  const { order, stack } = value as Record<string, unknown>
  return {
    order:
      needsYouOrders.find((option) => option.value === order)?.value ??
      defaultNeedsYouDisplay.order,
    stack: typeof stack === "boolean" ? stack : defaultNeedsYouDisplay.stack,
  }
}

/** The rows that need the owner show six, then "Show N more". */
export const needsYouCap = 6

/** What the view needs of a row: its thread, agent, need and place. */
export type NeedsYouEntry = {
  key: string
  agent: string
  need: Pick<ApiThreadNeed, "kind" | "since">
  where: ApiThreadWhere
}

/**
 * One row as it shows: one thread, or a stack of the repeats of one place
 * and one state. The lead is the newest thread, which the row opens.
 */
export type NeedsYouStack<T extends NeedsYouEntry> = {
  key: string
  lead: T
  /** Each thread of the row, newest first. One for a row with no repeats. */
  entries: T[]
}

export type NeedsYouView<T extends NeedsYouEntry> = {
  /** The rows to draw, in order. */
  shown: NeedsYouStack<T>[]
  /** The rows past the first six: "Show N more". Zero when six or fewer. */
  more: number
}

const needRank: Record<NeedKind, number> = { answer: 0, offer: 1, failed: 2 }

/** The repository of a row, or null for a row with no repository. */
const repositoryOf = (where: ApiThreadWhere) =>
  where.kind === "repository" ? where.repository : null

/**
 * The place and state that a repeat shares: the repository, its branch or
 * pull request and the need. A thread with no repository repeats on its
 * agent and how its run started, as a nightly agent that fails each night.
 */
function stackKey({ where, need }: NeedsYouEntry): string {
  const place =
    where.kind === "repository"
      ? [
          "repository",
          where.repository,
          where.pullRequest === null ? where.branch : `#${where.pullRequest}`,
        ]
      : ["agent", where.agentId, where.trigger]
  return JSON.stringify([...place, need.kind])
}

/** The order of two rows: the owner's pick, then the newest first. */
function compare(order: NeedsYouOrder) {
  return (a: NeedsYouEntry, b: NeedsYouEntry): number => {
    let first = 0
    if (order === "need") first = needRank[a.need.kind] - needRank[b.need.kind]
    if (order === "agent") first = a.agent.localeCompare(b.agent)
    if (order === "repository") {
      // The rows with no repository sit together, after every repository.
      const ra = repositoryOf(a.where)
      const rb = repositoryOf(b.where)
      first =
        ra === rb
          ? 0
          : ra === null
            ? 1
            : rb === null
              ? -1
              : ra.localeCompare(rb)
    }
    return first !== 0
      ? first
      : Date.parse(b.need.since) - Date.parse(a.need.since)
  }
}

/**
 * The needs-you rows to draw: in the owner's order, the repeats of one place
 * and state in one row, then the first six rows unless the owner opened the
 * rest. A stack takes the place of its newest thread.
 */
export function needsYouView<T extends NeedsYouEntry>(
  entries: T[],
  display: NeedsYouDisplay,
  open: boolean,
): NeedsYouView<T> {
  const sorted = entries.toSorted(compare(display.order))
  const stacks: NeedsYouStack<T>[] = []
  const byKey = new Map<string, NeedsYouStack<T>>()
  for (const entry of sorted) {
    const key = display.stack ? stackKey(entry) : entry.key
    const stack = byKey.get(key)
    if (stack === undefined) {
      const made = { key, lead: entry, entries: [entry] }
      byKey.set(key, made)
      stacks.push(made)
    } else stack.entries.push(entry)
  }
  return {
    shown: open ? stacks : stacks.slice(0, needsYouCap),
    more: Math.max(0, stacks.length - needsYouCap),
  }
}
