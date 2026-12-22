// The plan limits of the Mac (more drivers spec, section 5.8). The runner
// keeps the latest windows of each provider in memory. `GET /v1/limits`
// serves them (`./read.ts`). Never log the windows: they describe the
// account of the owner.
import { planLimitStatusSchema } from "@jrnxf/agents/chat/protocol"

import type {
  PlanLimitStatus,
  PlanLimitWindow,
  PlanLimits,
  RateLimitSampleEvent,
} from "@jrnxf/agents/chat/protocol"

const labels: Partial<Record<string, string>> = {
  five_hour: "5h",
  seven_day: "Week",
  seven_day_opus: "Opus week",
  seven_day_sonnet: "Sonnet week",
}

function labelOf(window: string) {
  return labels[window] ?? window
}

/** One window of a Codex rate limit snapshot (`RateLimitWindow`). */
export type CodexWindow = {
  usedPercent: number
  windowDurationMins: number | null
  resetsAt: number | null
}

/** The status that Codex does not give. Codex CLI offers a switch to
 * another model at 90% (spec section 2.2). */
function codexStatus(usedPercent: number): PlanLimitStatus {
  if (usedPercent >= 100) return "rejected"
  if (usedPercent >= 90) return "allowed_warning"
  return "allowed"
}

/**
 * A Codex window as a plan window, or null when it gives no length or no
 * reset time. The 300-minute window is `five_hour` and the 10080-minute
 * window is `seven_day`. A window of another length is named by its length.
 */
export function codexWindow(window: CodexWindow): PlanLimitWindow | null {
  const { usedPercent, windowDurationMins: minutes, resetsAt } = window
  if (minutes === null || resetsAt === null) return null
  const name =
    minutes === 300
      ? "five_hour"
      : minutes === 10_080
        ? "seven_day"
        : `${minutes}m`
  return {
    window: name,
    label: labelOf(name),
    utilization: usedPercent / 100,
    resetsAt,
    status: codexStatus(usedPercent),
  }
}

/** The windows of a Codex snapshot. A null window gives none. */
export function codexWindows(snapshot: {
  primary?: CodexWindow | null
  secondary?: CodexWindow | null
}): PlanLimitWindow[] {
  return [snapshot.primary, snapshot.secondary].flatMap((one) => {
    const window = one ? codexWindow(one) : null
    return window === null ? [] : [window]
  })
}

/**
 * A `rate_limit.sample` of the Claude stream as a plan window. Null when it
 * names no window, holds no value or no reset time, or has a status that
 * the plan limits do not know: for Claude the server decides the status.
 */
export function claudeWindow(
  sample: Omit<RateLimitSampleEvent, "type">,
): PlanLimitWindow | null {
  const { window, utilization, resetsAt } = sample
  const status = planLimitStatusSchema.safeParse(sample.status)
  if (!window || utilization === null || resetsAt === null || !status.success) {
    return null
  }
  return {
    window,
    label: labelOf(window),
    utilization,
    resetsAt,
    status: status.data,
  }
}

export type Limits = {
  /** Keeps each window by its name. A provider keeps the windows that the
   * reading does not name. */
  update(provider: string, windows: readonly PlanLimitWindow[]): void
  /** The providers with a reading. */
  list(): PlanLimits[]
}

export function makeLimits(now: () => number = Date.now): Limits {
  const kept = new Map<
    string,
    { windows: Map<string, PlanLimitWindow>; at: number }
  >()
  return {
    update(provider, windows) {
      if (windows.length === 0) return
      const entry = kept.get(provider) ?? { windows: new Map(), at: 0 }
      for (const window of windows) entry.windows.set(window.window, window)
      entry.at = Math.floor(now() / 1000)
      kept.set(provider, entry)
    },
    list() {
      return [...kept].map(([provider, { windows, at }]) => ({
        provider,
        windows: [...windows.values()],
        at,
      }))
    },
  }
}

/** The limits of this runner. */
export const planLimits = makeLimits()
