import { formatDuration } from "./duration"
import { activeMs, buildTurns, placeSteps, type Turn } from "./turns"
import { formatCost } from "./view"

import type { AttachmentRef } from "@jrnxf/agents/chat/protocol"
// The transcript of the run view as plain data (spec 7): the model turns,
// where the markers and the messages of the owner sit, the head line, and
// how the numbers read. No React and no DOM, so `bun test`
// covers it.
import type {
  ApiAttachment,
  ApiJson,
  ApiRetryDetail,
  ApiRun,
  ApiRunState,
  ApiTokens,
} from "@platform/http/api-types"

import type { RunView, StreamStep } from "./sse"

export { toolArgument, toolResultLine } from "./turns"
export { placeSteps, type SubagentStep } from "./turns"

const ENDED: ApiRunState[] = ["succeeded", "failed", "cancelled"]

/**
 * The state that the run view shows. The stream is newer than the run row
 * while the run is live. A run row at its end wins, because the replay of a
 * finished run passes through `running` before its `end` frame.
 */
export function runStateOf(run: ApiRun, view: RunView): ApiRunState {
  return ENDED.includes(run.state) ? run.state : (view.state ?? run.state)
}

function tokenSum(tokens: ApiTokens | null): number {
  if (tokens === null) return 0
  return (
    tokens.inputTokens +
    tokens.outputTokens +
    tokens.cacheReadTokens +
    tokens.cacheCreationTokens
  )
}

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
 */
export function approvalCards(
  steps: StreamStep[],
): Map<number, ApprovalCardState> {
  const cards = new Map<number, ApprovalCardState>()
  if (!steps.some((s) => s.approval?.state === "pending")) return cards
  // Backwards, so each dropped call knows the kept call of its turn.
  let keptWaits = false
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]
    if (step === undefined || step.approval === null) continue
    if (step.status !== "dropped") keptWaits = step.status === "running"
    const { state } = step.approval
    if (state === "pending") cards.set(step.step, "open")
    else if (keptWaits && (state === "approved" || state === "denied")) {
      cards.set(step.step, "answered")
    }
  }
  return new Map([...cards].toReversed())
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

/* ------------------------------------------------------------------
   Items
------------------------------------------------------------------ */

export type TranscriptItem =
  /** `link` names the run that the marker points to: the failed run of a retry. */
  | { type: "marker"; id: string; text: string; link?: RunLink }
  /**
   * The task of the run, or a message that the owner steered in. `note`
   * says why the model did not get the message.
   */
  | {
      type: "user"
      id: string
      text: string
      note?: string
      /** The files that the message sent, in order. Unset for none. */
      files?: SentFile[]
    }
  /**
   * One model call and its tool calls. `failedStep` is in the turn. `past`
   * marks a turn of an earlier run of the chat: it shows no live card.
   */
  | {
      type: "turn"
      id: string
      turn: Turn
      failedStep: number | null
      past?: true
    }
  /** The run failed and no step holds the failure. */
  | { type: "failure"; id: string; message: string }
  /** The pull request of the chat, after the run that opened it. */
  | { type: "pr"; id: string; pr: ChatPullRequest }

/**
 * The pull request of a chat (interactive session spec 5.8). A follow-up adds
 * a commit to it, so the chat shows one card, and the card names each run
 * that updated it.
 */
export type ChatPullRequest = {
  number: number
  url: string
  /** Null when only the result link names the pull request. */
  branch: string | null
  /** The title that `pr.open` gave it, or null when no step holds one. */
  title: string | null
  openedIn: RunLink
  updatedIn: RunLink[]
}

export type RunLink = { runId: string; number: number }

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

const POOL_WORDS: Record<ApiRun["pool"], string> = {
  api: "API credits",
  plan: "plan limits",
}

/**
 * The slot of a scheduled run. `detail` is JSON from the service, so each
 * field is checked: a wrong shape gives null and the marker shows the start.
 */
function scheduleSlot(run: ApiRun): { slotAt: string; late: boolean } | null {
  const detail = run.trigger.detail
  if (run.trigger.kind !== "schedule") return null
  if (detail === null || typeof detail !== "object" || Array.isArray(detail)) {
    return null
  }
  const { slotAt, late } = detail
  if (typeof slotAt !== "string" || Number.isNaN(Date.parse(slotAt))) {
    return null
  }
  return { slotAt, late: late === true }
}

const isCount = (value: ApiJson | undefined): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1

/**
 * The detail of a retry (spec 5.8). As for a slot, each field is checked: a
 * wrong shape gives null, and the marker says "Started as a retry".
 */
export function retryDetailOf(run: ApiRun): ApiRetryDetail | null {
  const detail = run.trigger.detail
  if (run.trigger.kind !== "retry") return null
  if (detail === null || typeof detail !== "object" || Array.isArray(detail)) {
    return null
  }
  const { from, retryOfNumber, step, reusedSteps } = detail
  if (from !== "step" && from !== "start") return null
  if (!isCount(retryOfNumber)) return null
  if (from === "step" ? !isCount(step) : step !== null) return null
  if (!Array.isArray(reusedSteps) || !reusedSteps.every(isCount)) return null
  return {
    from,
    retryOfNumber,
    step: isCount(step) ? step : null,
    reusedSteps: reusedSteps.filter(isCount),
  }
}

// "steps 1 to 3 reused", "step 1 reused", or null when no step was reused.
function reusedWords(steps: number[]): string | null {
  const first = steps[0]
  const last = steps.at(-1)
  if (first === undefined || last === undefined) return null
  return first === last
    ? `step ${first} reused`
    : `steps ${first} to ${last} reused`
}

function retryMarker(
  detail: ApiRetryDetail,
  startedAt: string,
  now: number,
): string {
  const from =
    detail.step === null ? "the start" : `step ${String(detail.step)}`
  return [
    `Retry of run #${detail.retryOfNumber} from ${from}`,
    reusedWords(detail.reusedSteps),
    timeLabel(startedAt, now),
  ]
    .filter((part) => part !== null)
    .join(" · ")
}

/** "4m 12s", as the run feed writes it. */
export function minutesLabel(ms: number): string {
  return formatDuration(ms / 1000)
}

/**
 * The time that the run worked, waits for the owner left out, so it is the
 * sum of its turns. Null before the run started. `now` is on the clock of the
 * service, as the times of the view and the run row are.
 */
export function workedMs(
  run: ApiRun,
  view: RunView,
  now: number,
): number | null {
  const ended = run.endedAt === null ? null : Date.parse(run.endedAt)
  if (view.startedAt !== null) {
    return activeMs(
      view.startedAt,
      view.endedAt ?? ended ?? now,
      view.waits,
      now,
    )
  }
  if (run.startedAt === null) return null
  return Math.max(0, (ended ?? now) - Date.parse(run.startedAt))
}

const TRIGGER_NAMES: Record<ApiRun["trigger"]["kind"], string> = {
  manual: "by hand",
  schedule: "schedule",
  webhook: "webhook",
  retry: "retry",
  ticket: "ticket",
  followup: "follow-up",
}

function leadWords(state: ApiRunState, cancelledAtStep: number | null): string {
  switch (state) {
    case "queued":
      return "Queued"
    case "running":
      return "Running"
    case "waiting":
      return "Waiting for you"
    case "succeeded":
      return "Run finished"
    case "failed":
      return "Run failed"
    case "cancelled":
      return cancelledAtStep === null
        ? "You cancelled the run"
        : `You cancelled the run at step ${cancelledAtStep}`
  }
}

/**
 * The line above the turns: "Run finished", then the time, the cost, the
 * model and how the run started.
 */
export function headLine(input: {
  run: ApiRun
  view: RunView
  model: string | null
  now: number
}): { lead: string; worked: string | null; parts: string[] } {
  const { run, view, model, now } = input
  const state = runStateOf(run, view)
  const parts: string[] = []
  const ms = workedMs(run, view, now)
  const worked = ms === null ? null : minutesLabel(ms)
  if (worked !== null) parts.push(worked)
  const { costUsd } = liveTotals(run, view)
  // The cost comes with the result of a query, so a live run has none
  // before its first result.
  if (costUsd > 0 || !(state === "running" || state === "queued")) {
    const cost = formatAmount(costUsd)
    parts.push(run.pool === "plan" ? `${cost} at API prices` : cost)
  }
  const pool = POOL_WORDS[run.pool]
  // The effort shows with the model, as the router picks both (model pick
  // spec 10).
  const effort = run.effort === null ? "" : ` · ${run.effort}`
  parts.push(
    model === null ? `on ${pool}` : `${modelName(model)}${effort} on ${pool}`,
  )
  const slot = scheduleSlot(run)
  if (slot !== null) {
    parts.push(`schedule slot ${timeLabel(slot.slotAt, now)}`)
    if (slot.late && run.startedAt !== null) {
      const started = new Date(run.startedAt)
      parts.push(
        `started late at ${pad(started.getHours())}:${pad(started.getMinutes())}`,
      )
    }
  } else {
    parts.push(
      `${TRIGGER_NAMES[run.trigger.kind]} ${timeLabel(run.startedAt ?? run.createdAt, now)}`,
    )
  }
  return { lead: leadWords(state, view.cancelledAtStep), worked, parts }
}

export type TranscriptInput = {
  run: ApiRun
  view: RunView
  /** Milliseconds, for the day names of the markers and a live turn. */
  now: number
}

/** The turns of the run, with the steps that stay a line of their own. */
export function runTurns(input: TranscriptInput): Turn[] {
  const { run, view, now } = input
  const state = runStateOf(run, view)
  const failedStep = state === "failed" ? run.failedStep : null
  // The turns are the model calls of the main model. A step of a subagent
  // shows on the rail of its Agent call (M4 8, E6).
  const { main, subagentOf } = placeSteps(view.steps)
  return buildTurns({
    view: { ...view, steps: main },
    subagentOf,
    live: state === "running" || state === "waiting",
    now,
    finished:
      state === "succeeded" && run.resultSentence !== null
        ? run.resultSentence
        : null,
    // A call with an approval card holds its buttons, a running call shows
    // its output as it comes, and the failed step holds the retry.
    keepApart: (s) =>
      s.status === "running" || s.approval !== null || s.step === failedStep,
  })
}

/**
 * A file that a message of the owner sent. `removed`: the sweep took its
 * bytes (spec 5.5). Only the first message of a run knows that.
 */
export type SentFile = {
  id: string
  name: string
  kind: "image" | "file"
  bytes: number
  removed?: true
}

/** The files of a message, as a field to spread. None gives no field. */
function filesField(
  files: readonly (AttachmentRef | ApiAttachment)[] | undefined,
): { files?: SentFile[] } {
  if (files === undefined || files.length === 0) return {}
  return {
    files: files.map((f) => ({
      id: f.id,
      name: f.name,
      kind: f.kind,
      bytes: f.bytes,
      ...("removed" in f && f.removed ? { removed: true as const } : {}),
    })),
  }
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

export function buildTranscript(
  input: TranscriptInput & { turns?: Turn[] },
): TranscriptItem[] {
  const { run, view, now } = input
  const state = runStateOf(run, view)
  const failedStep = state === "failed" ? run.failedStep : null
  const retry = retryDetailOf(run)
  const items: TranscriptItem[] = []
  if (retry !== null) {
    items.push({
      type: "marker",
      id: "retry",
      text: retryMarker(retry, run.startedAt ?? run.createdAt, now),
      ...(run.retryOf !== null
        ? { link: { runId: run.retryOf, number: retry.retryOfNumber } }
        : {}),
    })
  }
  // A message can carry images and no text (spec 5.5).
  const task = typeof run.input === "string" ? run.input : ""
  if (task.trim() !== "" || run.attachments.length > 0) {
    items.push({
      type: "user",
      id: "task",
      text: task,
      ...filesField(run.attachments),
    })
  }

  // A queued steer shows in the composer until the model reads it, and a
  // removed steer is gone. A dropped steer stays, so the owner sees that
  // the model never got it. A held steer is in the session history, with
  // no answer: a Send now cut its turn during a tool call.
  const shown = view.steers.filter(
    (s) => s.status === "read" || s.status === "dropped" || s.status === "held",
  )
  const steersWhere = (at: (afterStep: number | null) => boolean) =>
    shown
      .filter((s) => at(s.afterStep))
      .map((s): TranscriptItem => ({
        type: "user",
        id: `steer-${s.id}`,
        text: s.text,
        ...filesField(s.attachments),
        ...(s.status === "dropped"
          ? { note: "Not delivered. The run ended first." }
          : s.status === "held"
            ? { note: "Held. Send now stopped its turn during a tool call." }
            : {}),
      }))
  // A refused model request shows as one line after the turn of its step.
  const refusalsWhere = (at: (afterStep: number | null) => boolean) =>
    view.refusals.flatMap((r, index): TranscriptItem[] =>
      at(r.afterStep)
        ? [
            {
              type: "marker",
              id: `refusal-${index}`,
              text: `Model request refused · ${r.message}`,
            },
          ]
        : [],
    )

  // A start at another network level shows as one line where it started.
  // The line names the level that the run uses from there (M4 6.15).
  const networksWhere = (at: (afterStep: number | null) => boolean) =>
    view.networkChanges.flatMap((n, index): TranscriptItem[] =>
      at(n.afterStep)
        ? [
            {
              type: "marker",
              id: `network-${index}`,
              text: `The network level of this run is now ${n.to}. It was ${n.from}.`,
            },
          ]
        : [],
    )

  items.push(...steersWhere((after) => after === null))
  items.push(...refusalsWhere((after) => after === null))
  items.push(...networksWhere((after) => after === null))
  let sawFailed = false
  const turns = input.turns ?? runTurns(input)
  for (const [i, turn] of turns.entries()) {
    const first = turn.steps[0]?.step ?? 0
    // A message after a step of this turn, or after a step the stream
    // has not shown yet, sits after the turn.
    const next = turns[i + 1]?.steps[0]?.step ?? Infinity
    const inTurn = (after: number | null) =>
      after !== null && after >= first && after < next
    const failed = turn.steps.some((s) => s.step === failedStep)
    sawFailed ||= failed
    items.push({
      type: "turn",
      id: turn.id,
      turn,
      failedStep: failed ? failedStep : null,
    })
    items.push(...steersWhere(inTurn))
    items.push(...refusalsWhere(inTurn))
    items.push(...networksWhere(inTurn))
  }

  if (state === "failed" && !sawFailed && run.failureMessage !== null) {
    items.push({ type: "failure", id: "failure", message: run.failureMessage })
  }
  return items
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

/** "0.2s" below a minute, "2m 12s" from a minute on. */
export function formatStepDuration(ms: number): string {
  const tenths = Math.round(ms / 100)
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`
  return formatDuration(ms / 1000)
}

/**
 * A cost in dollars. A step of a small model costs less than a tenth of a
 * cent, and that must not read as zero.
 */
export function formatAmount(usd: number): string {
  return usd > 0 && usd < 0.0005 ? "<$0.001" : formatCost(usd)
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
  tokens: ApiTokens | null,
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

/**
 * The tokens and the cost for the header. The stream leads while the run is
 * live. The run row leads after a result, because the result also counts the
 * side calls of the SDK, which have no step.
 */
export function liveTotals(
  run: ApiRun,
  view: RunView,
): { tokens: number; costUsd: number } {
  const stepTokens = view.steps.reduce((sum, s) => sum + tokenSum(s.tokens), 0)
  return {
    tokens: Math.max(tokenSum(run.tokens), stepTokens),
    // While the run is live, the higher figure is right: a sandbox run gets
    // its live cost from the model proxy, with the worst cost of its open
    // requests (M4 6.11). After the end, the run row holds the final cost.
    costUsd:
      run.endedAt === null
        ? Math.max(run.costUsd, view.totalCostUsd)
        : run.costUsd,
  }
}
