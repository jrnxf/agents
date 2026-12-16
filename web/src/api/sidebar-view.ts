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
