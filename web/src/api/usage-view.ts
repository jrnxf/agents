// What the Usage screen and the quota of the Workspace row show, from GET
// /api/usage.
import type { ApiPlanWindow, UsageResponse } from "@platform/http/api-types"

/** A window of the plan, when its sample is still current. */
export function planWindow(
  usage: UsageResponse,
  name: ApiPlanWindow["name"],
): (ApiPlanWindow & { utilization: number }) | null {
  const window = usage.plan.windows.find((w) => w.name === name)
  if (window === undefined || window.expired || window.utilization === null) {
    return null
  }
  return { ...window, utilization: window.utilization }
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
