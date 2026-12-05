// The transcript of the run view as plain data (spec 7): which steps show,
// which fold into one group line, where the markers and the messages of the
// owner sit, and how the numbers read. No React and no DOM, so `bun test`
// covers it.
import type {
  ApiJson,
  ApiRetryDetail,
  ApiRun,
  ApiRunState,
  ApiTokens,
} from "@platform/http/api-types"

import type { ApiJsonObject, RunView, StreamStep } from "./sse"
import { formatCost, resultLink, type ResultLink } from "./view"

const ENDED: ApiRunState[] = ["succeeded", "failed", "cancelled"]

/**
 * The state that the run view shows. The stream is newer than the run row
 * while the run is live. A run row at its end wins, because the replay of a
 * finished run passes through `running` before its `end` frame.
 */
export function runStateOf(run: ApiRun, view: RunView): ApiRunState {
  return ENDED.includes(run.state) ? run.state : (view.state ?? run.state)
}

/* ------------------------------------------------------------------
   Folding
------------------------------------------------------------------ */

/** The newest steps that always show. */
export const FOLD_KEEP = 4
/**
 * Steps fold this many at a time. The fold line then moves one time for each
 * chunk and not for each new step, so the view of a live run stays calm.
 */
export const FOLD_CHUNK = 4

/**
 * How many of the first steps fold into the group line. A step that runs
 * never folds, and neither does a call that waits for the answer of the
 * owner: its card holds the buttons. `keepFrom` names a step number that
 * must stay in view.
 */
export function foldedCount(
  steps: StreamStep[],
  keepFrom: number | null = null
): number {
  const byLength =
    Math.floor(Math.max(0, steps.length - FOLD_KEEP) / FOLD_CHUNK) * FOLD_CHUNK
  const firstKept = steps.findIndex(
    (s) =>
      s.status === "running" ||
      s.approval?.state === "pending" ||
      s.step === keepFrom
  )
  return firstKept === -1 ? byLength : Math.min(byLength, firstKept)
}

/**
 * The time the steps of a run worked. An Agent call that ended holds the
 * time of the steps of its subagent, so they count only while it is open.
 */
export function activeMs(steps: readonly StreamStep[]): number {
  const open = new Set(
    steps
      .filter((s) => s.toolUseId !== null && s.durationMs === null)
      .map((s) => s.toolUseId)
  )
  return steps.reduce(
    (sum, s) =>
      s.parentToolUseId === null || open.has(s.parentToolUseId)
        ? sum + (s.durationMs ?? 0)
        : sum,
    0
  )
}

/**
 * A step of a subagent, with the steps of the subagent that it starts when
 * it is an Agent call too.
 */
export type SubagentStep = { step: StreamStep; subagent: SubagentStep[] }

/** The one empty list, so a row with no subagent keeps its props. */
const NO_STEPS: SubagentStep[] = []

/**
 * Where each step shows. A step of a subagent shows on the rail of the Agent
 * call that started it (M4 8, E6), and a subagent of a subagent is one more
 * rail. A step of a subagent that has an approval shows in the main list,
 * where its card can show. So does a step whose parent is no step of the run.
 */
export function placeSteps(steps: StreamStep[]): {
  main: StreamStep[]
  subagentOf: (step: StreamStep) => SubagentStep[]
} {
  if (steps.every((s) => s.parentToolUseId === null)) {
    return { main: steps, subagentOf: () => NO_STEPS }
  }
  const byCall = new Map<string, StreamStep>()
  for (const step of steps) {
    if (step.toolUseId !== null) byCall.set(step.toolUseId, step)
  }
  // False when a parent above the step is no step of the run, or when the
  // parents make a loop.
  const reachesMain = (step: StreamStep): boolean => {
    const visited = new Set<StreamStep>()
    let at = step
    while (at.parentToolUseId !== null) {
      const parent = byCall.get(at.parentToolUseId)
      if (parent === undefined || visited.has(parent)) return false
      visited.add(parent)
      at = parent
    }
    return true
  }
  const main: StreamStep[] = []
  const byParent = new Map<string, StreamStep[]>()
  for (const step of steps) {
    const parent = step.parentToolUseId
    if (parent === null || step.approval !== null || !reachesMain(step)) {
      main.push(step)
      continue
    }
    const list = byParent.get(parent) ?? []
    list.push(step)
    byParent.set(parent, list)
  }
  // One list for each call, so a row keeps its props from one build to the
  // next call of subagentOf.
  const tree = new Map<string, SubagentStep[]>()
  const subagentOf = (step: StreamStep): SubagentStep[] => {
    const id = step.toolUseId
    const children = id === null ? undefined : byParent.get(id)
    if (id === null || children === undefined) return NO_STEPS
    const known = tree.get(id)
    if (known !== undefined) return known
    const list = children.map((child) => ({
      step: child,
      subagent: subagentOf(child),
    }))
    tree.set(id, list)
    return list
  }
  return { main, subagentOf }
}

/** The steps that show in the main list (placeSteps). */
export function mainSteps(steps: StreamStep[]): StreamStep[] {
  return placeSteps(steps).main
}

/** How many steps of this run fold when nothing holds the fold back. */
export function foldTarget(run: ApiRun, view: RunView): number {
  const failedStep = runStateOf(run, view) === "failed" ? run.failedStep : null
  return foldedCount(mainSteps(view.steps), failedStep)
}

export type GroupLine =
  | { kind: "tool"; toolName: string; count: number; durationMs: number }
  | { kind: "thinking" | "text"; count: number; durationMs: number }
  | { kind: "steer"; count: number }

/** The folded steps as one line: their range, their totals, their work. */
export type StepGroup = {
  first: number
  last: number
  durationMs: number
  /** Null until the first cost event of these steps. */
  costUsd: number | null
  tokens: number
  lines: GroupLine[]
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

export function summarizeGroup(
  steps: StreamStep[],
  steerCount: number
): StepGroup {
  const lines: GroupLine[] = []
  let durationMs = 0
  let costUsd: number | null = null
  let tokens = 0
  for (const step of steps) {
    const ms = step.durationMs ?? 0
    durationMs += ms
    tokens += tokenSum(step.tokens)
    if (step.costUsd !== null) costUsd = (costUsd ?? 0) + step.costUsd
    const toolName = step.kind === "tool" ? (step.toolName ?? "tool") : null
    const line = lines.find((l) =>
      l.kind === "tool" ? l.toolName === toolName : l.kind === step.kind
    )
    if (line !== undefined && line.kind !== "steer") {
      line.count += 1
      line.durationMs += ms
    } else if (toolName !== null) {
      lines.push({ kind: "tool", toolName, count: 1, durationMs: ms })
    } else if (step.kind !== "tool") {
      lines.push({ kind: step.kind, count: 1, durationMs: ms })
    }
  }
  if (steerCount > 0) lines.push({ kind: "steer", count: steerCount })
  return {
    first: steps[0]?.step ?? 0,
    last: steps.at(-1)?.step ?? 0,
    durationMs,
    costUsd,
    tokens,
    lines,
  }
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
  steps: StreamStep[]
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
  return new Map([...cards].reverse())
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
  | { type: "user"; id: string; text: string; note?: string }
  | { type: "group"; id: string; group: StepGroup }
  /** `subagent`: the steps of the subagent of an Agent call (M4 8, E6). */
  | {
      type: "step"
      id: string
      step: StreamStep
      failed: boolean
      subagent: SubagentStep[]
    }
  /** The run failed and no step holds the failure. */
  | { type: "failure"; id: string; message: string }
  /**
   * The end card of a run whose result has a link (M4 8, E4): the result
   * sentence, the numbers of the run, and the link as a button.
   */
  | {
      type: "result"
      id: string
      sentence: string
      meta: string
      link: ResultLink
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

const TRIGGER_WORDS: Record<ApiRun["trigger"]["kind"], string> = {
  manual: "Started by hand",
  schedule: "Started by schedule",
  webhook: "Started by webhook",
  retry: "Started as a retry",
  ticket: "Started for a ticket",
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
  now: number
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

function startMarker(run: ApiRun, model: string | null, now: number): string {
  if (run.startedAt === null) {
    return `Queued · ${timeLabel(run.createdAt, now)}`
  }
  const retry = retryDetailOf(run)
  if (retry !== null) return retryMarker(retry, run.startedAt, now)
  const parts = [TRIGGER_WORDS[run.trigger.kind]]
  const slot = scheduleSlot(run)
  if (slot === null) {
    parts.push(timeLabel(run.startedAt, now))
  } else {
    parts.push(`slot ${timeLabel(slot.slotAt, now)}`)
    if (slot.late) {
      const started = new Date(run.startedAt)
      parts.push(
        `started late at ${pad(started.getHours())}:${pad(started.getMinutes())}`
      )
    }
  }
  const pool = POOL_WORDS[run.pool]
  parts.push(model === null ? `On ${pool}` : `${modelName(model)} on ${pool}`)
  return parts.join(" · ")
}

/** "4m 12s", as the run feed writes it. */
function runDuration(run: ApiRun): string | null {
  if (run.startedAt === null || run.endedAt === null) return null
  const secs = Math.max(
    0,
    Math.round((Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000)
  )
  return `${Math.floor(secs / 60)}m ${pad(secs % 60)}s`
}

// The line after the last step of a run that ended. A failed run has none:
// its failed step, or the failure item, says what happened.
function endMarker(
  run: ApiRun,
  costUsd: number,
  cancelledAtStep: number | null,
  now: number
): string | null {
  if (run.endedAt === null) return null
  if (run.state === "succeeded") {
    return ["Run finished", runDuration(run), formatAmount(costUsd)]
      .filter((part) => part !== null)
      .join(" · ")
  }
  if (run.state === "cancelled") {
    const at = cancelledAtStep === null ? "" : ` at step ${cancelledAtStep}`
    return `You cancelled the run${at} · ${timeLabel(run.endedAt, now)}`
  }
  return null
}

export type TranscriptInput = {
  run: ApiRun
  view: RunView
  /** The model of the run: from its stream, or from its agent. */
  model: string | null
  /**
   * How many of the first steps are in the group line: `foldTarget`, or less
   * when the view holds the fold back. 0 shows every step.
   */
  folded: number
  /** Milliseconds, for the day names of the markers. */
  now: number
}

export function buildTranscript(input: TranscriptInput): TranscriptItem[] {
  const { run, view, now } = input
  const state = runStateOf(run, view)
  const failedStep = state === "failed" ? run.failedStep : null
  const retry = retryDetailOf(run)
  const items: TranscriptItem[] = [
    {
      type: "marker",
      id: "start",
      text: startMarker(run, input.model, now),
      ...(retry !== null && run.retryOf !== null
        ? { link: { runId: run.retryOf, number: retry.retryOfNumber } }
        : {}),
    },
  ]
  if (typeof run.input === "string" && run.input.trim() !== "") {
    items.push({ type: "user", id: "task", text: run.input })
  }

  const { main: steps, subagentOf } = placeSteps(view.steps)
  const folded = Math.min(Math.max(0, input.folded), steps.length)
  const lastFolded = folded > 0 ? (steps[folded - 1]?.step ?? null) : null
  const inFold = (afterStep: number | null) =>
    lastFolded !== null && afterStep !== null && afterStep <= lastFolded
  // A queued steer shows in the composer until the model reads it, and a
  // removed steer is gone. A dropped steer stays, so the owner sees that
  // the model never got it.
  const shown = view.steers.filter(
    (s) => s.status === "read" || s.status === "dropped"
  )
  const steersAfter = (stepNumber: number | null) =>
    shown
      .filter((s) => s.afterStep === stepNumber)
      .map((s): TranscriptItem => ({
        type: "user",
        id: `steer-${s.id}`,
        text: s.text,
        ...(s.status === "dropped"
          ? { note: "Not delivered. The run ended first." }
          : {}),
      }))

  // A refused model request shows as one line after its step. A line of a
  // step in the group line shows after the group line.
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
        : []
    )

  items.push(...steersAfter(null))
  items.push(...refusalsWhere((after) => after === null))
  if (folded > 0) {
    const steerCount = shown.filter((s) => inFold(s.afterStep)).length
    const group = summarizeGroup(steps.slice(0, folded), steerCount)
    items.push({ type: "group", id: "group", group })
    items.push(...refusalsWhere(inFold))
  }
  let sawFailed = false
  for (const step of steps.slice(folded)) {
    const failed = step.step === failedStep
    sawFailed ||= failed
    items.push({
      type: "step",
      id: `step-${step.step}`,
      step,
      failed,
      subagent: subagentOf(step),
    })
    items.push(...steersAfter(step.step))
    items.push(...refusalsWhere((after) => after === step.step))
  }

  if (state === "failed" && !sawFailed && run.failureMessage !== null) {
    items.push({ type: "failure", id: "failure", message: run.failureMessage })
  }
  const costUsd = liveTotals(run, view).costUsd
  const link = run.state === "succeeded" ? resultLink(run.resultUrl) : null
  if (link !== null && run.endedAt !== null) {
    // The card stands in place of the end marker, and says what it said.
    // The steps of a subagent are part of their Agent call.
    const count = steps.length
    items.push({
      type: "result",
      id: "end",
      sentence: run.resultSentence ?? run.title,
      meta: [
        "Passed",
        count > 0 ? `${count} ${count === 1 ? "step" : "steps"}` : null,
        runDuration(run),
        formatAmount(costUsd),
      ]
        .filter((part) => part !== null)
        .join(" · "),
      link,
    })
    return items
  }
  const end = endMarker(run, costUsd, view.cancelledAtStep, now)
  if (end !== null) items.push({ type: "marker", id: "end", text: end })
  return items
}

/* ------------------------------------------------------------------
   Numbers
------------------------------------------------------------------ */

/** "0.2s" below a minute, "2m 12s" from a minute on. */
export function formatStepDuration(ms: number): string {
  const tenths = Math.round(ms / 100)
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`
  const secs = Math.round(ms / 1000)
  return `${Math.floor(secs / 60)}m ${pad(secs % 60)}s`
}

/**
 * A cost in dollars. A step of a small model costs less than a tenth of a
 * cent, and that must not read as zero.
 */
export function formatAmount(usd: number): string {
  return usd > 0 && usd < 0.0005 ? "<$0.001" : formatCost(usd)
}

/** The cost of one step. Empty while no cost event named the step. */
export function formatStepCost(usd: number | null): string {
  if (usd === null) return ""
  return usd === 0 ? "no cost" : formatAmount(usd)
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
  tokens: ApiTokens | null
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
  view: RunView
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

function isPlain(value: ApiJson | undefined): value is string | number {
  return typeof value === "string" || typeof value === "number"
}

/** What a tool line shows after the tool name: the first plain input value. */
export function toolArgument(input: ApiJsonObject | null): string {
  if (input === null) return ""
  const value = Object.values(input).find(isPlain)
  return value === undefined ? "" : String(value)
}

const RESULT_LINE_MAX = 48

/** The first line of a tool result with text, cut to fit the tool line. */
export function toolResultLine(output: string | null): string {
  const line =
    output
      ?.split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "") ?? ""
  return line.length > RESULT_LINE_MAX
    ? `${line.slice(0, RESULT_LINE_MAX - 1)}…`
    : line
}
