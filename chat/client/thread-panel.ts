// The view model of the thread panel (thread screens spec 5.7, issue 05):
// the pull requests with their open card, the changes, the child threads,
// and the details (spent and context). Pure: no React, no DOM, no clock.
// The panel in the web app draws what these functions give.
import { pullRequestStatus, type PullRequestView } from "./owner-label"

import type { CostEvent, StepStartEvent, StepUsageEvent } from "../protocol"
import type { ThreadRow } from "./threads/gaps"

// --- Pull requests ------------------------------------------------------------

/** The state of one pull request in the panel. */
export type PullRequestPanelState =
  | "waits-on-you"
  | "agent-fixing"
  | "ready"
  | "running"
  | "merged"
  | "closed"

export function pullRequestPanelState(
  pr: PullRequestView,
): PullRequestPanelState {
  if (pr.state === "merged") return "merged"
  if (pr.state === "closed") return "closed"
  const status = pullRequestStatus(pr)
  if (status === "failed") {
    return pr.fixer === "agent" ? "agent-fixing" : "waits-on-you"
  }
  return status
}

/** The short state of a compact row: "Agent fixing", "Waits on you". */
export function pullRequestRowWord(pr: PullRequestView): string {
  switch (pullRequestPanelState(pr)) {
    case "waits-on-you":
      return "Waits on you"
    case "agent-fixing":
      return "Agent fixing"
    case "running":
      return "Checks run"
    case "ready":
      return "Ready"
    case "merged":
      return "Merged"
    case "closed":
      return "Closed"
  }
}

/**
 * The order that picks the open card (spec 5.7): a failed check that waits
 * on the owner, then one that the agent fixes, then a pull request that is
 * ready, then one whose checks run.
 */
const PICK_ORDER: readonly PullRequestPanelState[] = [
  "waits-on-you",
  "agent-fixing",
  "ready",
  "running",
]

export type PullRequestPanel = {
  /** Each pull request of the thread, merged ones too. */
  count: number
  /** The open pull requests by their state, for the sum of the head. */
  failing: number
  checking: number
  ready: number
  /** The pull request of the open card, or null with no open one. */
  open: PullRequestView | null
  /** The other open pull requests, as compact rows, in their order. */
  rows: PullRequestView[]
  /** The merged pull requests, which fold into "N merged". */
  merged: PullRequestView[]
  /**
   * The merged ones show open: no open pull request is left, so the fold
   * would hide the whole list.
   */
  mergedOpen: boolean
}

/**
 * The pull requests of a thread as the panel lists them. `picked` is the
 * number that the owner opened with a click; it wins while it is open.
 * A closed pull request that was not merged leaves the list.
 */
export function pullRequestPanel(
  prs: readonly PullRequestView[],
  picked: number | null = null,
): PullRequestPanel {
  const open = prs.filter((pr) => pr.state === "open")
  const merged = prs.filter((pr) => pr.state === "merged")
  const states = open.map(pullRequestPanelState)
  let card: PullRequestView | null =
    picked === null ? null : (open.find((pr) => pr.number === picked) ?? null)
  for (const state of PICK_ORDER) {
    if (card !== null) break
    card = open.find((_, index) => states[index] === state) ?? null
  }
  const count = (...which: PullRequestPanelState[]) =>
    states.filter((state) => which.includes(state)).length
  return {
    count: open.length + merged.length,
    failing: count("waits-on-you", "agent-fixing"),
    checking: count("running"),
    ready: count("ready"),
    open: card,
    rows: open.filter((pr) => pr !== card),
    merged,
    mergedOpen: open.length === 0,
  }
}

/** "1 failing · 1 checking · 1 ready", the sum at the end of the head. */
export function pullRequestSum(panel: PullRequestPanel): string {
  return [
    panel.failing > 0 ? `${panel.failing} failing` : "",
    panel.checking > 0 ? `${panel.checking} checking` : "",
    panel.ready > 0 ? `${panel.ready} ready` : "",
  ]
    .filter((part) => part !== "")
    .join(" · ")
}

/**
 * The line that sums the checks of a pull request: "e2e failed · 3 of 4
 * pass", "3 of 4 pass · e2e runs", "All 4 checks pass", or null with no
 * check.
 */
export function checkLine(pr: PullRequestView): string | null {
  const { checks } = pr
  if (checks.length === 0) return null
  const passed = checks.filter((check) => check.state === "passed").length
  const failed = checks.find((check) => check.state === "failed")
  const running = checks.find((check) => check.state === "running")
  const of = `${passed} of ${checks.length} pass`
  if (failed !== undefined) return `${failed.name} failed · ${of}`
  if (running !== undefined) return `${of} · ${running.name} runs`
  return checks.length === 1
    ? "The check passes"
    : `All ${checks.length} checks pass`
}

/**
 * The owner box of the open card (spec 5.7), from who fixes a failed check.
 * Null for a pull request with no failed check.
 */
export function fixBox(
  pr: PullRequestView,
): { who: "agent" | "you"; lead: string; text: string } | null {
  const state = pullRequestPanelState(pr)
  if (state === "agent-fixing") {
    const of = pr.triesLimit === null ? "" : ` of ${pr.triesLimit}`
    const tries = pr.tries > 0 ? ` Try ${pr.tries}${of}.` : ""
    return {
      who: "agent",
      lead: "The agent fixes it now.",
      text: `${tries.trim()} You can leave it.`.trim(),
    }
  }
  if (state === "waits-on-you") {
    const tries = pr.tries === 1 ? "1 try" : `${pr.tries} tries`
    return {
      who: "you",
      lead: "It waits on you.",
      text:
        pr.tries > 0
          ? `The agent stopped after ${tries}.`
          : "No agent fixes it.",
    }
  }
  return null
}

// --- Changes ------------------------------------------------------------------

/** One changed file of the place of a thread. */
export type ChangedFile = {
  /** The path from the root of the place. */
  path: string
  added: number
  removed: number
  /** The file is new. */
  isNew: boolean
}

/**
 * The changes of the place of a thread. No source fills them yet: no event
 * gives the changes of a worktree (spec 5.14). Until one does, each caller
 * passes an empty list, and the panel shows "No changes yet."
 */
export type ThreadChanges = { files: readonly ChangedFile[] }

export function changesSum(changes: ThreadChanges): {
  added: number
  removed: number
} {
  let added = 0
  let removed = 0
  for (const file of changes.files) {
    added += file.added
    removed += file.removed
  }
  return { added, removed }
}

/** The name and the folder of a path: `split.ts` and `src/race`. */
export function splitPath(path: string): { name: string; folder: string } {
  const cut = path.lastIndexOf("/")
  return cut < 0
    ? { name: path, folder: "" }
    : { name: path.slice(cut + 1), folder: path.slice(0, cut) }
}

// --- Child threads ------------------------------------------------------------

/**
 * The child threads of a thread: the summaries whose `parent` is it, the
 * newest first. `GET /v1/threads` has no filter by parent, so this reads
 * the joined list.
 */
export function childThreadsOf(
  summaries: Iterable<ThreadRow>,
  thread: string,
): ThreadRow[] {
  return [...summaries]
    .filter((summary) => summary.parent === thread)
    .toSorted(
      (a, b) =>
        (b.lastAt ?? Number.NEGATIVE_INFINITY) -
        (a.lastAt ?? Number.NEGATIVE_INFINITY),
    )
}

// --- Spent --------------------------------------------------------------------

/** The parts of a log entry that the details read. */
type PanelEntry = { event: { type: string } }

function isCost(event: { type: string }): event is CostEvent {
  return event.type === "cost"
}

function isStepStart(event: { type: string }): event is StepStartEvent {
  return event.type === "step.start"
}

function isStepUsage(event: { type: string }): event is StepUsageEvent {
  return event.type === "step.usage"
}

/**
 * What the thread spent: the sum of `cost.queryCostUsd` over the thread,
 * and its count of steps. `totalCostUsd` is a running total of a session,
 * so a sum of it would count each cost again (spec 5.7). A step of a
 * subagent does not count as a step of the thread.
 */
export function threadSpent(entries: readonly PanelEntry[]): {
  usd: number
  steps: number
} {
  let usd = 0
  let steps = 0
  for (const { event } of entries) {
    if (isCost(event)) usd += event.queryCostUsd
    else if (isStepStart(event) && event.parentToolUseId === undefined) {
      steps += 1
    }
  }
  return { usd, steps }
}

/** "$0.84": cents, or "<$0.01" for a cost above 0 that rounds to none. */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.005) return "<$0.01"
  return `$${usd.toFixed(2)}`
}

// --- Context ------------------------------------------------------------------

/**
 * The context window of each model, in tokens. The drivers spec owns the
 * list of models and their limits (spec 5.14). Until it gives them, this
 * one constant does.
 */
export const CONTEXT_WINDOWS: Readonly<Record<string, number>> = {
  "claude-fable-5-2": 1_000_000,
  "claude-opus-5-5": 1_000_000,
  "claude-sonnet-5-5": 1_000_000,
  "claude-haiku-5-5": 200_000,
}

/** The window of a model, or null for a model that the table does not know. */
export function contextWindowOf(model: string | null): number | null {
  if (model === null) return null
  // A model id with a context suffix, as `claude-opus-5-5[1m]`.
  return CONTEXT_WINDOWS[model.replace(/\[.*\]$/, "")] ?? null
}

/** At this share of the window or more, the bar turns to the warning color. */
export const CONTEXT_WARN = 0.8

/**
 * The tokens in the context of the main thread now (spec 5.7): the input,
 * cache read and cache creation tokens of the last `step.usage` whose input
 * or cache tokens are above 0, and whose `step.start` has no
 * `parentToolUseId`. The mapper gives these tokens only to the first step
 * of a model call, so a later step of the call shows 0 and does not count.
 * The output tokens are not in the context of the next call's input count,
 * so they do not count either. Null before the first such step.
 */
export function contextUsed(entries: readonly PanelEntry[]): number | null {
  const subagent = new Set<number>()
  let used: number | null = null
  for (const { event } of entries) {
    if (isStepStart(event) && event.parentToolUseId !== undefined) {
      subagent.add(event.step)
    } else if (isStepUsage(event) && !subagent.has(event.step)) {
      const tokens =
        event.inputTokens + event.cacheReadTokens + event.cacheCreationTokens
      if (tokens > 0) used = tokens
    }
  }
  return used
}

export type ContextUse = {
  used: number
  /** The window of the model, or null when the table does not know it. */
  window: number | null
  /** The share of the window, from 0 to 1, or null with no window. */
  share: number | null
  /** The share is at `CONTEXT_WARN` or more. */
  warn: boolean
}

export function contextUse(
  entries: readonly PanelEntry[],
  model: string | null,
): ContextUse | null {
  const used = contextUsed(entries)
  if (used === null) return null
  const window = contextWindowOf(model)
  const share = window === null ? null : Math.min(1, used / window)
  return { used, window, share, warn: share !== null && share >= CONTEXT_WARN }
}

/** "412k", "1M", "950": a count of tokens, short. */
export function formatTokens(tokens: number): string {
  if (tokens >= 999_500) {
    const m = tokens / 1_000_000
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`
  }
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`
  return String(tokens)
}
