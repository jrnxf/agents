import type { ApiNetworkLevel, ApiRun } from "@platform/http/api-types"

// The levels from the least to the most (M4 6.15).
export const NETWORK_LEVELS: readonly ApiNetworkLevel[] = [
  "none",
  "limited",
  "full",
]

/** What the sandbox reaches at each level, as the start form says it. */
export const NETWORK_WORDS: Record<ApiNetworkLevel, string> = {
  none: "The sandbox reaches no host.",
  limited: "Package registries and GitHub downloads.",
  full: "Any public host.",
}

/**
 * The level that a run gets: the lower of the repository level and the cap
 * of the agent. `capped` is true when the cap is the lower one.
 */
export function runNetwork(
  repository: ApiNetworkLevel,
  cap: ApiNetworkLevel,
): { level: ApiNetworkLevel; capped: boolean } {
  const capped =
    NETWORK_LEVELS.indexOf(cap) < NETWORK_LEVELS.indexOf(repository)
  return { level: capped ? cap : repository, capped }
}

/** The repository of the newest run that names one. Runs come newest first. */
export function lastRepository(runs: readonly ApiRun[]): string | null {
  for (const run of runs) {
    const repository = run.workspace?.repository ?? null
    if (repository !== null) return repository
  }
  return null
}

/** "40s", "12m", "5h", "3d" or "2y" since the time. No space, as in all UI. */
export function sinceLabel(iso: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 365) return `${days}d`
  return `${Math.floor(days / 365)}y`
}
