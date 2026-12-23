// What the app shows of the plan limits of this Mac (more drivers spec 5.8),
// from `GET /v1/limits` of the runner: the quota of the Workspace row, the
// "This Mac" meters of Usage and the limit line of the composer.
import { providerLabelOf } from "@jrnxf/agents/chat/client"

import { resetLabel, resetWords } from "@/api/usage-view"

import type {
  PlanLimits,
  PlanLimitWindow,
  ProviderInfo,
} from "@jrnxf/agents/chat/protocol"

import type { Quota } from "@/api/workspace-view"

const NO_LIMITS: readonly PlanLimits[] = []

export type PlanLimitsRead = {
  /** Undefined while the first read runs. */
  limits: readonly PlanLimits[] | undefined
  /** The first read failed, so the app has no limits to show. */
  failed: boolean
}

/**
 * The limits read of the query. A new read of a query with no data sets its
 * status back to pending (TanStack Query 5.108), so `isError` is false while
 * the interval or the loader reads again. The time of the last error stays,
 * so the error line does not turn into the skeleton every 30s.
 */
export function planLimitsReadOf(query: {
  data: readonly PlanLimits[] | undefined
  errorUpdatedAt: number
}): PlanLimitsRead {
  if (query.data !== undefined) return { limits: query.data, failed: false }
  return query.errorUpdatedAt > 0
    ? { limits: NO_LIMITS, failed: true }
    : { limits: undefined, failed: false }
}

/**
 * The windows that still count: a window past its reset time is a new
 * window, with no reading yet. The runner drops such a window too, but the
 * app holds its last answer for up to a read.
 */
function current(
  windows: readonly PlanLimitWindow[],
  nowMs: number,
): PlanLimitWindow[] {
  return windows.filter((window) => window.resetsAt * 1000 > nowMs)
}

/** "5h", "weekly", or the label of another window, for a sentence. */
function windowWords(window: PlanLimitWindow): string {
  return window.window === "seven_day" ? "weekly" : window.label
}

/** The title of a meter: "5-hour window", "this week", or "1440m window". */
function meterTitle(window: PlanLimitWindow): string {
  if (window.window === "five_hour") return "5-hour window"
  if (window.window === "seven_day") return "this week"
  return `${window.label} window`
}

export type LimitMeter = {
  /** The provider and the window: "provider:five_hour". */
  key: string
  /** "Codex · 5-hour window". */
  title: string
  /** A whole percent. It can pass 100. */
  percent: number
  /** The window is at its limit: the meter turns red. */
  reached: boolean
  /** "Resets in 3h", or "Resets Mon 09:00" past a day. */
  reset: string
}

/**
 * The meters of the "This Mac" section of Usage: each current window of
 * each provider, in the order of the runner.
 */
export function limitMeters(
  limits: readonly PlanLimits[],
  nowMs: number,
): LimitMeter[] {
  return limits.flatMap((entry) =>
    current(entry.windows, nowMs).map((window) => ({
      key: `${entry.provider}:${window.window}`,
      title: `${providerLabelOf(entry.provider)} · ${meterTitle(window)}`,
      percent: Math.round(window.utilization * 100),
      reached: window.status === "rejected",
      reset: resetWords(window.resetsAt * 1000, nowMs),
    })),
  )
}

/** The kinds of provider that give plan limits, each with two windows. */
const LIMIT_KINDS: ReadonlySet<ProviderInfo["kind"]> = new Set([
  "claude",
  "codex",
])

/**
 * The meter cards of the skeleton of "This Mac", before the limits read
 * answers: two windows for each ready provider that gives plan limits.
 * Before the provider list answers, two: the shell carries its own Claude.
 * The answer can still differ (Claude gives its windows after its first
 * turn, and a provider can give one window), so "This Mac" is the last part
 * of Usage, and a change of its height moves nothing on the screen.
 */
export function skeletonMeters(
  providers: readonly ProviderInfo[] | undefined,
): number {
  if (providers === undefined) return 2
  return (
    2 *
    providers.filter(
      (provider) => provider.ready && LIMIT_KINDS.has(provider.kind),
    ).length
  )
}

/**
 * True when "This Mac" says "Sign in to Codex to see its limits.": Codex is
 * installed and signed out, and gives no window. A Codex that is not
 * installed, too old or not responding gets no line.
 */
export function codexSignInLine(
  providers: readonly ProviderInfo[] | undefined,
  meters: readonly LimitMeter[],
): boolean {
  const codex = providers?.find((provider) => provider.kind === "codex")
  return (
    codex?.notReady === "signed_out" &&
    !meters.some((meter) => meter.key.startsWith(`${codex.id}:`))
  )
}

/**
 * The quota of the Workspace row with no hub: the weekly window of the
 * provider with the highest use, "Codex 41% of week". The bar has room for
 * one number, and the weekly window stops work for longer than the 5h one.
 * Null with no current weekly window, so the bar never shows a false 0%.
 */
export function quotaOfLimits(
  limits: readonly PlanLimits[],
  nowMs: number,
): Quota | null {
  let top: { provider: string; window: PlanLimitWindow } | null = null
  for (const entry of limits) {
    for (const window of current(entry.windows, nowMs)) {
      if (window.window !== "seven_day") continue
      if (top === null || window.utilization > top.window.utilization) {
        top = { provider: entry.provider, window }
      }
    }
  }
  if (top === null) return null
  const name = providerLabelOf(top.provider)
  const percent = Math.round(top.window.utilization * 100)
  return {
    percent,
    atCeiling: top.window.status === "rejected",
    label: `${name} ${percent}% of week`,
    // The Workspace row has room for the bar and "100%" only, so the
    // provider and the week are in the title.
    barLabel: `${percent}%`,
    title: `${name} weekly limit: ${percent}% used. It resets ${resetLabel(top.window.resetsAt * 1000)}.`,
  }
}

export type LimitLine = {
  /** "Codex: 5h limit at 92%. Resets in 42m." */
  text: string
  /** The limit stops the turns now. */
  reached: boolean
}

/**
 * The line of the composer: only when a window of the provider of the thread
 * is close (`allowed_warning`) or reached (`rejected`), as the thread screens
 * spec 6.3 item 4 asks. A reached window comes first, then the window with
 * the highest use. A window of another provider never shows here: it does
 * not stop this thread.
 */
export function limitLine(
  limits: readonly PlanLimits[],
  provider: string,
  nowMs: number,
): LimitLine | null {
  const entry = limits.find((limit) => limit.provider === provider)
  if (entry === undefined) return null
  const close = current(entry.windows, nowMs)
    .filter((window) => window.status !== "allowed")
    .toSorted(
      (a, b) =>
        Number(b.status === "rejected") - Number(a.status === "rejected") ||
        b.utilization - a.utilization,
    )
  const window = close[0]
  if (window === undefined) return null
  const reached = window.status === "rejected"
  const name = providerLabelOf(provider)
  const what = reached
    ? "reached"
    : `at ${Math.round(window.utilization * 100)}%`
  const reset = resetWords(window.resetsAt * 1000, nowMs)
  return {
    text: `${name}: ${windowWords(window)} limit ${what}. ${reset}.`,
    reached,
  }
}
