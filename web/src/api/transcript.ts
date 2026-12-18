// The transcript of the run view as plain data (spec 7), from the run
// record of agents and the stream view: the markers of a run, the messages
// of the owner, the head line and the totals. The parts that need only the
// stream are chat code (@jrnxf/agents/chat/client). No React and no DOM, so
// `bun test` covers it.
import {
  activeMs,
  buildTurns,
  formatDuration,
  formatLiveDuration,
  minutesLabel,
  modelName,
  placeSteps,
  sessionItems,
  timeLabel,
  type ChatFile,
  type PlacedItem,
  type RunView,
  type Turn,
} from "@jrnxf/agents/chat/client"

import { formatCost } from "./view"

import type {
  AttachmentRef,
  CheckStepRecord,
} from "@jrnxf/agents/chat/protocol"
import type {
  ApiAttachment,
  ApiJson,
  ApiRetryDetail,
  ApiRun,
  ApiRunReminder,
  ApiRunState,
  ApiTokens,
} from "@platform/http/api-types"

const ENDED: ApiRunState[] = ["succeeded", "failed", "cancelled"]

/** One step of a check block, as the transcript shows it. */
export type CheckRow = {
  name: string
  state: CheckStepRecord["state"]
  /** The time of the step (`12s`), or null for a step that did not run. */
  time: string | null
  /** What happened: pass, fail with its exit code, memory kill with its peak. */
  label: string
}

/** The row of one check step (run profile spec 3.5). */
export function checkRow(step: CheckStepRecord): CheckRow {
  const time =
    step.durationMs === null ? null : formatDuration(step.durationMs / 1000)
  const label = (() => {
    switch (step.state) {
      case "pass":
        return "pass"
      case "fail":
        return step.exitCode === null
          ? "fail"
          : `fail, exit code ${step.exitCode}`
      case "timeout":
        return "stopped at its time limit"
      case "memory_kill":
        return step.peakBytes === null
          ? "memory kill"
          : `memory kill, peak ${Math.round(step.peakBytes / 1024 / 1024)} MiB`
      case "not_run":
        return "not run"
    }
  })()
  return { name: step.name, state: step.state, time, label }
}

// The lines of run profile spec 3.7.
const profileNoticeText = {
  none: "No run profile: platform defaults",
  waiting: "The profile waits for approval",
  changed: "The profile changed and waits for approval",
  building: "Building the image of the profile",
} as const

/** The run row has its end. */
export function rowEnded(state: ApiRunState): boolean {
  return ENDED.includes(state)
}

/**
 * The state that the run view shows. The stream is newer than the run row
 * while the run is live. A run row at its end wins, because the replay of a
 * finished run passes through `running` before its `end` frame. A failure
 * waits for the run row: only the row holds the failed step and the cause,
 * so the failed step, its retry and the open work show in one frame.
 */
export function runStateOf(run: ApiRun, view: RunView): ApiRunState {
  if (ENDED.includes(run.state)) return run.state
  if (view.state === "failed") return run.state
  return view.state ?? run.state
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
   Items
------------------------------------------------------------------ */

export type TranscriptItem =
  /**
   * `link` names the run that the marker points to: the failed run of a
   * retry, or the run that set a reminder. `note` is the note of a reminder.
   */
  | { type: "marker"; id: string; text: string; link?: RunLink; note?: string }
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
  /** A file that the agent showed with chat.show, after the step of its call. */
  | { type: "shown"; id: string; file: SentFile; caption: string | null }
  /** A run of the check of the repository, after the step of its call. */
  | {
      type: "check"
      id: string
      title: string
      passed: boolean
      steps: CheckRow[]
    }
  /** An earlier run of the chat that loads now: a skeleton holds its place. */
  | { type: "loading"; id: string }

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

const pad = (n: number) => String(n).padStart(2, "0")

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
  if (run.trigger.kind !== "retry" && run.trigger.kind !== "ticket") {
    return null
  }
  if (detail === null || typeof detail !== "object" || Array.isArray(detail)) {
    return null
  }
  const { from, retryOfNumber, step, reusedSteps } = detail
  if (from !== "step" && from !== "start" && from !== "continue") return null
  // A ticket run is a retry only when it continues a failed attempt.
  if ((run.trigger.kind === "ticket") !== (from === "continue")) return null
  if (!isCount(retryOfNumber)) return null
  if (from === "start" ? step !== null : !isCount(step)) return null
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
    detail.from === "continue"
      ? `Continues run #${detail.retryOfNumber} from ${from}`
      : `Retry of run #${detail.retryOfNumber} from ${from}`,
    reusedWords(detail.reusedSteps),
    timeLabel(startedAt, now),
  ]
    .filter((part) => part !== null)
    .join(" · ")
}

/**
 * The stream of a run, counted from the start of its row. The row starts
 * when the service takes the run, and the stream when `claude` starts in its
 * sandbox: about 4s later in a replay of a real run. A page that counts from
 * the row before the stream comes, and from the stream after, drops back by
 * that gap. So the header, "Working for" and the turns all count from the
 * row, from the first frame of the page on.
 */
export function fromRowStart(run: ApiRun, view: RunView): RunView {
  if (run.startedAt === null) return view
  const row = Date.parse(run.startedAt)
  if (view.startedAt !== null && view.startedAt <= row) return view
  return { ...view, startedAt: row }
}

/**
 * The time that the run worked, waits for the owner left out, so it is the
 * sum of its turns. It counts from the start of the row (`fromRowStart`), so
 * a page opened before the stream comes shows the right time. Null before
 * the run started. `now` is on the clock of the service, as the times of the
 * view and the run row are.
 */
export function workedMs(
  run: ApiRun,
  view: RunView,
  now: number,
): number | null {
  const { startedAt } = fromRowStart(run, view)
  if (startedAt === null) return null
  const ended = run.endedAt === null ? null : Date.parse(run.endedAt)
  return activeMs(startedAt, view.endedAt ?? ended ?? now, view.waits, now)
}

const TRIGGER_NAMES: Record<ApiRun["trigger"]["kind"], string> = {
  manual: "by hand",
  schedule: "schedule",
  webhook: "webhook",
  retry: "retry",
  ticket: "ticket",
  followup: "follow-up",
  reminder: "reminder",
  finding: "finding",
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

// The state in one word, for the facts line of the header.
function shortLead(state: ApiRunState): string {
  switch (state) {
    case "queued":
      return "Queued"
    case "running":
      return "Running"
    case "waiting":
      return "Waiting"
    case "succeeded":
      return "Finished"
    case "failed":
      return "Failed"
    case "cancelled":
      return "Cancelled"
  }
}

const capitalize = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1)

/** The facts of the run header, and of its details panel. */
export type HeadLine = {
  /** "Run finished", "You cancelled the run at step 2". */
  lead: string
  /** "Finished", "Cancelled". */
  short: string
  /** True while the run has not ended. */
  live: boolean
  /** The time that the run worked, or null before it started. */
  worked: string | null
  /**
   * The time beside the state word of the header: the time of the open
   * wait while the run waits for the owner ("Waiting 7m"), else `worked`.
   * The worked time leaves the waits out, so it read "Waiting 0s" for a
   * run that asked at once.
   */
  clock: string | null
  /** The settled spend: "$0.18", or "$0.00" before the first result. */
  cost: string
  /**
   * The most the live run may have spent while a model request is open:
   * the cost plus the worst cost of the open requests ("$3.55"). Null when
   * no request is open.
   */
  costCeiling: string | null
  /** The pool of the run: "plan limits", "API credits". */
  pool: string
  /** The name of the model ("Haiku"), or null when none is known. */
  model: string | null
  effort: string | null
  /** How and when the run started: "By hand, Wed 21:05". */
  start: string
}

/**
 * The facts of the run header: the state, the time, the cost, the model and
 * how the run started.
 */
export function headLine(input: {
  run: ApiRun
  view: RunView
  model: string | null
  now: number
}): HeadLine {
  const { run, view, model, now } = input
  const state = runStateOf(run, view)
  const live = state === "running" || state === "waiting" || state === "queued"
  const ms = workedMs(run, view, now)
  const open = view.waits.findLast((wait) => wait.to === null)
  const { costUsd, heldUsd } = liveTotals(run, view)
  // The settled spend, from the first frame: "$0.00" before the first
  // result. A cost that showed only later moved the facts after it.
  const cost = formatAmount(costUsd)
  const slot = scheduleSlot(run)
  let start = `${capitalize(TRIGGER_NAMES[run.trigger.kind])}, ${timeLabel(run.startedAt ?? run.createdAt, now)}`
  if (slot !== null) {
    start = `Schedule slot ${timeLabel(slot.slotAt, now)}`
    if (slot.late && run.startedAt !== null) {
      const at = new Date(run.startedAt)
      start += `, started late at ${pad(at.getHours())}:${pad(at.getMinutes())}`
    }
  }
  // A live clock rounds down, as the "Working for" line of the transcript
  // does, so the two never differ by a second. `minutesLabel` rounds to the
  // nearest second, and led by 1s in half of each second.
  const worked =
    ms === null ? null : live ? formatLiveDuration(ms) : minutesLabel(ms)
  return {
    lead: leadWords(state, view.cancelledAtStep),
    short: shortLead(state),
    live,
    worked,
    clock:
      state === "waiting" && open !== undefined
        ? formatLiveDuration(Math.max(0, now - open.from))
        : worked,
    cost,
    costCeiling: heldUsd > 0 ? formatAmount(costUsd + heldUsd) : null,
    pool: POOL_WORDS[run.pool],
    // The effort shows with the model, as the router picks both (model pick
    // spec 10).
    model: model === null ? null : modelName(model),
    effort: run.effort,
    start,
  }
}

export type TranscriptInput = {
  run: ApiRun
  view: RunView
  /** Milliseconds, for the day names of the markers and a live turn. */
  now: number
  /** The reminder that started the run (reminders spec 4.9). */
  reminder?: ApiRunReminder | null
}

/** The first line of a wake run: who set its reminder, and its note. */
function reminderMarker(reminder: ApiRunReminder): TranscriptItem {
  const { from } = reminder
  return {
    type: "marker",
    id: "reminder",
    text:
      from === "owner"
        ? "Started by a reminder that you set"
        : from === "gone"
          ? "Started by a reminder from a run that no longer exists"
          : `Started by a reminder from run #${from.number}`,
    ...(typeof from === "string" ? {} : { link: from }),
    ...(reminder.note === null ? {} : { note: reminder.note }),
  }
}

/** The turns of the run, with the steps that stay a line of their own. */
export function runTurns(input: TranscriptInput): Turn[] {
  const { run, now } = input
  // The first turn starts where the run does. Count it from the row, as the
  // header does, so a reply keeps its work time when the page shows its run
  // as an earlier run of a chat (`chatParts`), not as the run of the screen.
  const view = fromRowStart(run, input.view)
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
export type SentFile = ChatFile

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

export function buildTranscript(
  input: TranscriptInput & { turns?: Turn[] },
): TranscriptItem[] {
  const { run, view, now } = input
  const state = runStateOf(run, view)
  const failedStep = state === "failed" ? run.failedStep : null
  const retry = retryDetailOf(run)
  const items: TranscriptItem[] = []
  if (input.reminder) items.push(reminderMarker(input.reminder))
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
  const steers = view.steers
    .filter(
      (s) =>
        s.status === "read" || s.status === "dropped" || s.status === "held",
    )
    .map((s): PlacedItem<TranscriptItem> => ({
      afterStep: s.afterStep,
      item: {
        type: "user",
        id: `steer-${s.id}`,
        text: s.text,
        ...filesField(s.attachments),
        ...(s.status === "dropped"
          ? { note: "Not delivered. The run ended first." }
          : s.status === "held"
            ? { note: "Held. Send now stopped its turn during a tool call." }
            : {}),
      },
    }))
  // A refused model request shows as one line after the turn of its step.
  const refusals = view.refusals.map(
    (r, index): PlacedItem<TranscriptItem> => ({
      afterStep: r.afterStep,
      item: {
        type: "marker",
        id: `refusal-${index}`,
        text: `Model request refused · ${r.message}`,
      },
    }),
  )
  // A start at another network level shows as one line where it started.
  // The line names the level that the run uses from there (M4 6.15).
  const networks = view.networkChanges.map(
    (n, index): PlacedItem<TranscriptItem> => ({
      afterStep: n.afterStep,
      item: {
        type: "marker",
        id: `network-${index}`,
        text: `The network level of this run is now ${n.to}. It was ${n.from}.`,
      },
    }),
  )
  // The run profile of the repository at the first start (run profile spec
  // 3.7).
  const profiles = view.profileNotices.map(
    (p, index): PlacedItem<TranscriptItem> => ({
      afterStep: p.afterStep,
      item: {
        type: "marker",
        id: `profile-${index}`,
        text: profileNoticeText[p.notice],
      },
    }),
  )

  // A file that the agent showed sits after the step of its call.
  const shown = view.shown.map((s, index): PlacedItem<TranscriptItem> => ({
    afterStep: s.afterStep,
    item: {
      type: "shown",
      id: `shown-${index}`,
      file: {
        id: s.file.id,
        name: s.file.name,
        kind: s.file.kind,
        bytes: s.file.bytes,
      },
      caption: s.caption,
    },
  }))

  // A check block sits after the step of its call (run profile spec 3.5).
  const checks = view.checks.map((c, index): PlacedItem<TranscriptItem> => ({
    afterStep: c.afterStep,
    item: {
      type: "check",
      id: `check-${index}`,
      title: `${c.source === "pr.open" ? "Check before pr.open" : "Check"}: ${c.passed ? "passed" : "failed"}`,
      passed: c.passed,
      steps: c.steps.map(checkRow),
    },
  }))

  // A run of agents is one segment with one run of the model, and no
  // session event of its own: its messages are steers.
  const placed = sessionItems<TranscriptItem>({
    segment: { id: run.id, view, items: [] },
    live: state === "running" || state === "waiting",
    now,
    turns: input.turns ?? runTurns(input),
    failedStep,
    item: () => null,
    extra: [
      ...steers,
      ...refusals,
      ...networks,
      ...profiles,
      ...shown,
      ...checks,
    ],
  })
  items.push(...placed)
  const sawFailed = placed.some(
    (item) => item.type === "turn" && item.failedStep !== null,
  )

  if (state === "failed" && !sawFailed && run.failureMessage !== null) {
    items.push({ type: "failure", id: "failure", message: run.failureMessage })
  }
  return items
}

/**
 * The tokens and the cost for the header. The stream leads while the run is
 * live. The run row leads after a result, because the result also counts the
 * side calls of the SDK, which have no step.
 */
export function liveTotals(
  run: ApiRun,
  view: RunView,
): { tokens: number; costUsd: number; heldUsd: number } {
  const stepTokens = view.steps.reduce((sum, s) => sum + tokenSum(s.tokens), 0)
  const live = run.endedAt === null
  return {
    tokens: Math.max(tokenSum(run.tokens), stepTokens),
    // While the run is live, the higher figure is right: a sandbox run gets
    // its live cost from the model proxy (M4 6.11), before the records reach
    // the run row. Both figures only go up. After the end, the run row holds
    // the final cost.
    costUsd: live ? Math.max(run.costUsd, view.totalCostUsd) : run.costUsd,
    // The worst cost of the open model requests. It is not spent, and it
    // drops to 0 between two requests, so the header keeps it apart (live
    // run stability spec 4.5). A run that waits has no open request, even
    // when the last line of its proxy did not reach the log.
    heldUsd: live && runStateOf(run, view) === "running" ? view.heldUsd : 0,
  }
}

/**
 * A cost in dollars. A step of a small model costs less than a tenth of a
 * cent, and that must not read as zero.
 */
export function formatAmount(usd: number): string {
  return usd > 0 && usd < 0.0005 ? "<$0.001" : formatCost(usd)
}
