// The parts of the transcript that need only the stream view (spec 7): the
// approval cards, the skill call of a message, and how the times and the
// numbers read. No React and no DOM, so `bun test` covers it.
import { formatDuration } from "./duration"

import type { TokenCounts } from "../protocol"
import type { StreamStep } from "./run-stream"
import type { Turn } from "./turns"

/* ------------------------------------------------------------------
   Approval cards
------------------------------------------------------------------ */

/** `open` has the buttons. `answered` shows the answer of the owner. */
export type ApprovalCardState = "open" | "answered"

/**
 * The steps of a waiting run that show an approval card, by step number: the
 * calls of the open wait. An answered call keeps its card until the last
 * answer, so the owner sees what each answer was. No card is left when no
 * call waits.
 *
 * The events do not say which wait an approval belongs to. The SDK keeps the
 * last deferred call of a turn and drops the others (spec 5.7), so the kept
 * call after a dropped one says it: that call runs only after the resume.
 *
 * A call opens a card only with its stored approval. The approval.request
 * of the stream comes a frame or more before it, with no question and no id,
 * so a card from it showed a placeholder title and dead buttons for one
 * frame. A call that the service approves by itself never gets a stored
 * approval, so it never shows a card.
 */
export function approvalCards(
  steps: StreamStep[],
): Map<number, ApprovalCardState> {
  const cards = new Map<number, ApprovalCardState>()
  if (!steps.some((s) => isStoredAsk(s.approval))) return cards
  // Backwards, so each dropped call knows the kept call of its turn.
  let keptWaits = false
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]
    if (step === undefined || step.approval === null) continue
    if (step.status !== "dropped") keptWaits = step.status === "running"
    const { state } = step.approval
    if (isStoredAsk(step.approval)) cards.set(step.step, "open")
    else if (keptWaits && (state === "approved" || state === "denied")) {
      cards.set(step.step, "answered")
    }
  }
  return new Map([...cards].toReversed())
}

/** A stored approval that waits for the owner. */
function isStoredAsk(approval: StreamStep["approval"]): boolean {
  return approval?.state === "pending" && approval.id !== null
}

/**
 * True while a call that waits has only its approval.request: its stored
 * approval, and with it its card, comes a moment later. A call that the
 * service approved by itself keeps its request, but it ran, so it does not
 * count.
 */
export function awaitsStoredApproval(steps: readonly StreamStep[]): boolean {
  return steps.some(
    (s) =>
      s.status === "running" &&
      s.approval?.state === "pending" &&
      s.approval.id === null,
  )
}

/**
 * The effect of a call as lines, for the list of the phone approval screen:
 * one line for each sentence. A sentence ends at a line break, or at a full
 * stop with a capital letter after it.
 */
export function effectLines(effect: string | null): string[] {
  return (effect ?? "")
    .split(/\n|(?<=[.!?])\s+(?=\p{Lu})/u)
    .map((line) => line.trim())
    .filter((line) => line !== "")
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]
const WEEK_MS = 7 * 86_400_000

const pad = (n: number) => String(n).padStart(2, "0")

/** "Fri 14:17" in the last week, "12 Nov 16:20" before it. Local time. */
export function timeLabel(iso: string, now: number): string {
  const date = new Date(iso)
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return now - date.getTime() < WEEK_MS
    ? `${WEEKDAYS[date.getDay()]} ${time}`
    : `${date.getDate()} ${MONTHS[date.getMonth()]} ${time}`
}

/** "Haiku" for "claude-haiku-5-5". An id with no known family stays as it is. */
export function modelName(model: string): string {
  const family = /(?:^|-)(opus|sonnet|haiku|fable)(?:-|$)/.exec(model)?.[1]
  return family === undefined
    ? model
    : family.charAt(0).toUpperCase() + family.slice(1)
}

/** "4m 12s", as the run feed writes it. */
export function minutesLabel(ms: number): string {
  return formatDuration(ms / 1000)
}

/**
 * The skill that a message calls (spec 5.4): the text starts with `/name`,
 * and `name` is in the list of the run. The service puts one space before
 * every other `/`, so an escaped text never matches and stays text.
 * `rest` is the text after the name.
 */
export function skillCall(
  text: string,
  skills: ReadonlySet<string>,
): { name: string; rest: string } | null {
  const name = /^\/(\S+)/.exec(text)?.[1]
  if (name === undefined || !skills.has(name)) return null
  // The composer puts one space after the name. The rest stays as sent.
  return { name, rest: text.slice(name.length + 1).replace(/^ /, "") }
}

/** The id of the transcript item that shows a step: its turn. */
export function itemIdOfStep(turns: readonly Turn[], step: number): string {
  return (
    turns.find((t) => t.steps.some((s) => s.step === step))?.id ??
    `turn-${step}`
  )
}

/* ------------------------------------------------------------------
   Numbers
------------------------------------------------------------------ */

/**
 * The final duration of a step. Tenths show only under 10s: "0.2s", "9.4s".
 * From 10s it has whole seconds ("31s"), and from a minute "2m 12s". A live
 * timer uses `formatLiveDuration`.
 */
export function formatStepDuration(ms: number): string {
  const tenths = Math.round(ms / 100)
  if (tenths < 100) return `${(tenths / 10).toFixed(1)}s`
  return formatDuration(ms / 1000)
}

/**
 * The timer of a call that runs now: whole seconds, rounded down, so the
 * text changes once a second ("0s", "31s", "2m 12s"). The final duration
 * (`formatStepDuration`) is the last value plus at most one tick (live run
 * stability spec, decision 3).
 */
export function formatLiveDuration(ms: number): string {
  return formatDuration(Math.floor(Math.max(0, ms) / 1000))
}

export function formatCount(n: number): string {
  return n.toLocaleString("en-US")
}

/**
 * The token line of a step. `input` is all the model read: new, cached and
 * written to the cache. Only the first block of a model call holds it, so a
 * later block has `input` 0 and shows its output alone.
 */
export function stepTokenLabel(
  tokens: TokenCounts | null,
): { input: number; text: string } | null {
  if (tokens === null) return null
  const input =
    tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheCreationTokens
  const out = `${formatCount(tokens.outputTokens)} out`
  return {
    input,
    text: input > 0 ? `${formatCount(input)} in · ${out}` : out,
  }
}

/** The size of the context: what the newest model call read. */
export function contextTokens(steps: StreamStep[]): number | null {
  for (let i = steps.length - 1; i >= 0; i--) {
    const input = stepTokenLabel(steps[i]?.tokens ?? null)?.input ?? 0
    if (input > 0) return input
  }
  return null
}
