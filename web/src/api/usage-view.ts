// What the Usage screen and the sidebar ring show, from GET /api/usage.
import type { ApiPlanWindow, UsageResponse } from "@platform/http/api-types"

/** The 7-day window of the plan, when its sample is still current. */
export function sevenDayWindow(usage: UsageResponse): ApiPlanWindow | null {
  const window = usage.plan.windows.find((w) => w.name === "seven_day")
  if (window === undefined || window.expired || window.utilization === null) {
    return null
  }
  return window
}

export type RingState = {
  /** What the ring shows: the agent plan dollars, or the account week. */
  source: "agents" | "account" | "none"
  /** A whole percent. It can pass 100. Null with no source. */
  percent: number | null
}

/**
 * With a cap, the ring is the agent plan dollars against it. With none, it is
 * the 7-day account use against the safety stop.
 */
export function ringOf(usage: UsageResponse): RingState {
  const { capUsd, spentUsd } = usage.plan.agentShare
  if (capUsd !== null && capUsd > 0) {
    return { source: "agents", percent: Math.round((spentUsd / capUsd) * 100) }
  }
  const utilization = sevenDayWindow(usage)?.utilization ?? null
  if (utilization !== null && usage.plan.ceiling > 0) {
    return {
      source: "account",
      percent: Math.round((utilization / usage.plan.ceiling) * 100),
    }
  }
  return { source: "none", percent: null }
}

export function usd(value: number): string {
  return `$${value.toFixed(2)}`
}

export function wholePercent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`
}

const resetFormat = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
})

/** "Mon 09:00", in the time zone of the browser. */
export function resetLabel(iso: string): string {
  return resetFormat.format(new Date(iso)).replace(",", "")
}
