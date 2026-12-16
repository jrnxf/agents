// The console banner of the paused pools (credential health spec 4.7): the
// open pauses from the `credentials` frames of /api/events, and what one
// band shows.

import { shortDuration } from "@platform/duration"
import { credentialFact } from "@platform/runs/credential-fact"

import type { ApiCredentialPause, ApiLiveFrame } from "@platform/http/api-types"

/** What changes the open pauses: a frame, or the answer of "Check now". */
export type CredentialAction =
  | ApiLiveFrame
  | {
      type: "checked"
      pool: ApiCredentialPause["pool"]
      pause: ApiCredentialPause | null
    }

const poolOrder = { plan: 0, api: 1 } as const

/**
 * The open pauses, plan first. A `credentials` frame holds all of them, so
 * it replaces the list. The answer of a check replaces or removes its pool.
 */
export function reduceCredentials(
  pools: ApiCredentialPause[],
  action: CredentialAction,
): ApiCredentialPause[] {
  if (action.type === "credentials") return action.pools
  if (action.type !== "checked") return pools
  const rest = pools.filter((pause) => pause.pool !== action.pool)
  if (action.pause === null) return rest
  return [...rest, action.pause].toSorted(
    (a, b) => poolOrder[a.pool] - poolOrder[b.pool],
  )
}

/** One band of the banner. */
export type CredentialBand = {
  pool: ApiCredentialPause["pool"]
  /** "Plan token refused 14h ago. 6 runs of 3 agents wait." */
  fact: string
  /** The env key of the fix sentence. */
  variable: ApiCredentialPause["variable"]
  /** "2m ago: 401", or "Not checked yet". */
  lastCheck: string
  /** The pause time as a clock time: "14 Dec, 22:10". */
  pausedAt: string
  /** The waiting agents. After 6, the first 5 and "and N more". */
  agents: string
}

const clockFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
})

function agentsText(names: readonly string[]): string {
  if (names.length === 0) return "None"
  if (names.length <= 6) return names.join(", ")
  return `${names.slice(0, 5).join(", ")} and ${names.length - 5} more`
}

export function credentialBand(
  pause: ApiCredentialPause,
  nowMs: number,
): CredentialBand {
  const checked =
    pause.checkedAt === null
      ? "Not checked yet"
      : `${shortDuration(nowMs - Date.parse(pause.checkedAt))} ago: ${pause.checkResult ?? "no result"}`
  return {
    pool: pause.pool,
    fact: credentialFact(pause, nowMs),
    variable: pause.variable,
    lastCheck: checked,
    pausedAt: clockFormat.format(new Date(pause.pausedAt)),
    agents: agentsText(pause.waiting.agents),
  }
}
