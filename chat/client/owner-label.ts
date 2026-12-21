// The owner label (thread screens spec 5.8, issue 04): who owns the next step
// of a thread, in a few words, with its actions. One pure function gives it,
// so the thread panel, the phone rows and the rows of the shell never
// disagree (spec rule 5). Later screens import it and copy no table.
import {
  turnFailed,
  type Entry,
  type RateLimitSampleEvent,
  type ResultEvent,
  type SessionState,
} from "../protocol"
import { formatDuration } from "./duration"
import {
  isApprovalEvent,
  isApprovalUpdateEvent,
  openCardOf,
  type OpenCard,
} from "./open-card"

// --- The pull request view model --------------------------------------------

/**
 * The state of one check of a pull request. A check that waits to start
 * counts as `running`.
 */
export type PullRequestCheckState = "passed" | "failed" | "running"

export type PullRequestCheck = {
  name: string
  state: PullRequestCheckState
  /** When the check started, in ms, or null when the source does not say. */
  startedAt: number | null
  /** When the check ended, in ms, or null while it runs. */
  endedAt: number | null
}

/**
 * A pull request of a thread, with its checks and who fixes a failed check.
 * No source fills it yet: the pull request tools of the tools for threads
 * spec bring it (spec 5.14). Until then each caller passes an empty list.
 */
export type PullRequestView = {
  number: number
  title: string
  state: "open" | "merged" | "closed"
  checks: PullRequestCheck[]
  /** `agent` while an agent fixes a failed check, or null when none does. */
  fixer: "agent" | null
  /** The tries of an agent to fix a failed check. 0 when none tried. */
  tries: number
  /** The most tries an agent gets, or null when the source names none. */
  triesLimit: number | null
  /** "Merge when green" is set on the pull request. */
  mergeWhenGreen?: boolean
}

/** The state of a pull request, from its checks: the worst one wins. */
export function pullRequestStatus(
  pr: PullRequestView,
): "failed" | "running" | "ready" {
  if (pr.checks.some((check) => check.state === "failed")) return "failed"
  if (pr.checks.some((check) => check.state === "running")) return "running"
  return "ready"
}

// --- The input --------------------------------------------------------------

/** The last `result` of a thread, with the `run.cancel` of its turn. */
export type LastResult = {
  status: ResultEvent["status"]
  subtype: string
  /** The turn of the result has a `run.cancel`: the owner stopped it, or "Send now" cut it. */
  cancelled?: boolean
}

/** The last `rate_limit.sample` with the status `rejected` in the turn of the last result. */
export type LimitStop = Pick<RateLimitSampleEvent, "window" | "resetsAt">

/** The last answer of the owner to a card, in the turn of the last result. */
export type CardAnswer = {
  answer: "approve" | "deny"
  /** The tool of the card, as `pr.open`, or null when it is not known. */
  toolName: string | null
}

/**
 * What `ownerOf` reads. Each field but the state is optional: a row with no
 * stream has only the state, the last `seq` and the seen mark (spec 5.8, the
 * fallback table), and the rows of the table that need more do not hold.
 */
export type OwnerInput = {
  state: SessionState
  /** The last `seq` of the thread. */
  lastSeq?: number
  /** The seen mark: the last `seq` that the owner saw. Absent: 0. */
  seenSeq?: number
  openCard?: OpenCard | null
  lastResult?: LastResult | null
  limit?: LimitStop | null
  lastCardAnswer?: CardAnswer | null
  /** The pull requests of the thread. A closed or merged one is left out. */
  pullRequests?: readonly PullRequestView[]
  /** The time now, in ms, for the time of a running check. Absent: no time. */
  now?: number
  /** The time zone of a reset time, as `Europe/Berlin`. Absent: the local one. */
  timeZone?: string
}

// --- The output -------------------------------------------------------------

export type OwnerWho = "you" | "agent" | "ci" | "ready" | "none"

/** The row of the table of spec 5.8 that gave the label. */
export type OwnerCase =
  | "approval"
  | "question"
  | "waiting"
  | "cut-turn"
  | "limit"
  | "failed-check-unseen"
  | "failed-unseen"
  | "failed"
  | "agent-fixing"
  | "agent-working"
  | "stopped"
  | "failed-check"
  | "ready"
  | "ci"
  | "done"

/** A command of the thread that an action sends, with no id and no thread. */
export type OwnerCommand =
  | {
      type: "approval.answer"
      approval: string
      answer: "approve" | "deny" | { option: string }
    }
  | {
      type: "question.answer"
      question: string
      answer: { answers: [{ labels: [string] }] }
    }
  | { type: "message.send"; text: string }
  | { type: "turn.retry" }
  | { type: "turn.cancel" }

/**
 * One button of the owner label. `command` is the command of the thread that
 * it sends, or null for an action that opens the thread or acts on GitHub.
 * A choice of a card of more than one question opens the thread too: one
 * choice cannot answer the others.
 */
export type OwnerAction = {
  kind:
    | "approve"
    | "deny"
    | "option"
    | "answer"
    | "open"
    | "retry"
    | "ask-to-fix"
    | "merge"
    | "merge-when-green"
  label: string
  primary: boolean
  command: OwnerCommand | null
  /** The pull request that the action names, for the merge and fix actions. */
  pullRequest?: number
  /** The choice of a question card, for `answer`. */
  choice?: string
}

export type OwnerLabel = {
  who: OwnerWho
  label:
    | "Needs you"
    | "Failed"
    | "Agent fixing"
    | "Agent working"
    | "Stopped"
    | "Ready for you"
    | "Waiting for CI"
    | "Done"
  /** One line of text. */
  text: string
  actions: OwnerAction[]
  case: OwnerCase
}

// --- The cut turn and the limit ---------------------------------------------

/** The cut turns that wait for the owner to type (spec 5.9). */
const CUT_WAITS = new Map([
  [
    "runner_restart_approval",
    "The runner restarted while this turn waited for you.",
  ],
  [
    "runner_restart_limit",
    "The runner restarted 3 times in this turn, so it waits for you.",
  ],
  [
    "runner_restart_setting",
    "The runner restarted. 'Resume a cut turn' is off.",
  ],
])

/**
 * The line of a turn that a restart of the runner cut (spec 5.9), by the
 * subtype of its `result`, or null for a subtype with no line.
 */
export function cutTurnLine(subtype: string): string | null {
  if (subtype === "runner_restart_resume") {
    return "The runner restarted. The agent continues from where it stopped."
  }
  if (subtype === "runner_restart_no_session") {
    return "The runner restarted and could not continue this turn."
  }
  return CUT_WAITS.get(subtype) ?? null
}

/**
 * The name of a limit window in the UI (spec 5.3): "5h" for `five_hour`,
 * "weekly" for a window that starts with `seven_day`, else the raw name, or
 * null for no window.
 */
export function limitWindowName(window: string | null): string | null {
  if (window == null) return null
  if (window === "five_hour") return "5h"
  if (window.startsWith("seven_day")) return "weekly"
  return window
}

/**
 * "18:00", the time of a limit reset: 24 hours, in `timeZone`, else in the
 * local zone. The owner label and the limit line of a turn share it.
 */
export function resetClockTime(unixSeconds: number, timeZone?: string): string {
  const format = (zone: string | undefined): string =>
    new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      ...(zone === undefined ? {} : { timeZone: zone }),
    }).format(new Date(unixSeconds * 1000))
  try {
    return format(timeZone)
  } catch {
    // An unknown zone throws a RangeError: fall back to the local zone.
    return format(undefined)
  }
}

function limitText(limit: LimitStop, timeZone: string | undefined): string {
  const name = limitWindowName(limit.window)
  const head = name === null ? "Usage" : name === "weekly" ? "Weekly" : name
  const reset =
    limit.resetsAt === null
      ? ""
      : ` · resets ${resetClockTime(limit.resetsAt, timeZone)}`
  return `${head} limit${reset}`
}

// --- The actions ------------------------------------------------------------

const OPEN: OwnerAction = {
  kind: "open",
  label: "Open",
  primary: false,
  command: null,
}

const RETRY: OwnerAction = {
  kind: "retry",
  label: "Retry",
  primary: true,
  command: { type: "turn.retry" },
}

function failedCheckName(pr: PullRequestView): string {
  return pr.checks.find((check) => check.state === "failed")?.name ?? "check"
}

/** The message of "Ask to fix #33": it names the check and the pull request. */
export function askToFixCommand(pr: PullRequestView): {
  type: "message.send"
  text: string
} {
  return {
    type: "message.send",
    text: `Fix the failed ${failedCheckName(pr)} check on #${pr.number}.`,
  }
}

/** "Ask to fix #33": a message to the agent that names the check and the pull request. */
function askToFix(pr: PullRequestView): OwnerAction {
  return {
    kind: "ask-to-fix",
    label: `Ask to fix #${pr.number}`,
    primary: true,
    command: askToFixCommand(pr),
    pullRequest: pr.number,
  }
}

function merge(pr: PullRequestView, primary: boolean): OwnerAction {
  return {
    kind: "merge",
    label: `Merge #${pr.number}`,
    primary,
    command: null,
    pullRequest: pr.number,
  }
}

/** The text of a failed check that no agent fixes: two forms, as round 12 writes it. */
function stuckText(pr: PullRequestView): string {
  if (pr.tries > 0) {
    const tries = pr.tries === 1 ? "1 try" : `${pr.tries} tries`
    return `The agent gave up on #${pr.number} after ${tries}`
  }
  return `${failedCheckName(pr)} failed on #${pr.number}`
}

function cardActions(card: OpenCard): OwnerAction[] {
  if (card.kind === "question") {
    // A choice answers the first question (spec 5.12). The question event
    // needs one reply for each of its questions.
    const one = card.questions.length <= 1
    return card.choices.map((choice, index) => ({
      kind: "answer",
      label: choice,
      primary: index === 0,
      command: one
        ? {
            type: "question.answer",
            question: card.id,
            answer: { answers: [{ labels: [choice] }] },
          }
        : null,
      choice,
    }))
  }
  const { options } = card
  if (options === undefined) {
    return [
      {
        kind: "approve",
        label: "Approve",
        primary: true,
        command: {
          type: "approval.answer",
          approval: card.id,
          answer: "approve",
        },
      },
      {
        kind: "deny",
        label: "Deny",
        primary: false,
        command: { type: "approval.answer", approval: card.id, answer: "deny" },
      },
    ]
  }
  // The first `allow_once` option is primary (spec 5.4).
  const primary = options.find((option) => option.kind === "allow_once")
  return options.map((option) => ({
    kind: "option",
    label: option.label,
    primary: option === primary,
    command: {
      type: "approval.answer",
      approval: card.id,
      answer: { option: option.id },
    },
  }))
}

/** A row of the table that gives `you` and "Needs you". */
function needsYou(
  text: string,
  actions: OwnerAction[],
  which: OwnerCase,
): OwnerLabel {
  return { who: "you", label: "Needs you", text, actions, case: which }
}

// --- The function -----------------------------------------------------------

/**
 * Who owns the next step of a thread: the first case of the table of spec
 * 5.8 that holds wins. It never throws.
 */
export function ownerOf(input: OwnerInput): OwnerLabel {
  const { state } = input
  const result = input.lastResult ?? null
  const card = input.openCard ?? null
  const answer = input.lastCardAnswer ?? null
  const prs = (input.pullRequests ?? []).filter((pr) => pr.state === "open")
  const unseen = (input.lastSeq ?? 0) > (input.seenSeq ?? 0)
  // `ended` takes no more messages, so it gets only the Done row.
  const noTurnRuns = state === "idle" || state === "failed"

  // The rules of a failed turn (spec 5.8): a source that sets no `failed`
  // (an older runner, a hub copy) leaves it to the last result, by the rule
  // that the runner uses to set it.
  const cutLine =
    noTurnRuns && result !== null ? CUT_WAITS.get(result.subtype) : undefined
  const cutWaits = cutLine !== undefined
  const limit = noTurnRuns ? (input.limit ?? null) : null
  const denied = answer?.answer === "deny" && result?.status === "error"
  const resultFailed =
    result !== null &&
    turnFailed({
      status: result.status,
      subtype: result.subtype,
      cancelled: result.cancelled === true,
      denied,
      // `failed` below checks the limit itself.
      limited: false,
    })
  // A cancel or a deny of an older turn never hides a real `failed` state.
  const failed =
    !cutWaits &&
    limit === null &&
    (state === "failed" || (noTurnRuns && resultFailed))

  const failedPrs = prs.filter((pr) => pullRequestStatus(pr) === "failed")
  const fixing = failedPrs.find((pr) => pr.fixer === "agent")
  const stuck = failedPrs.find((pr) => pr.fixer !== "agent")
  const ready = prs.find((pr) => pullRequestStatus(pr) === "ready")
  const ci = prs.find((pr) => pullRequestStatus(pr) === "running")

  if (state === "waiting" && card?.kind === "approval") {
    return needsYou(card.question, cardActions(card), "approval")
  }
  if (state === "waiting" && card?.kind === "question") {
    return needsYou(card.question, cardActions(card), "question")
  }
  if (state === "waiting") return needsYou("Waits for you", [OPEN], "waiting")
  if (cutLine !== undefined) return needsYou(cutLine, [OPEN], "cut-turn")
  if (limit !== null) {
    return needsYou(limitText(limit, input.timeZone), [OPEN], "limit")
  }
  if (failed && unseen && stuck !== undefined) {
    return needsYou(
      stuckText(stuck),
      [askToFix(stuck), OPEN],
      "failed-check-unseen",
    )
  }
  if (failed && unseen)
    return needsYou("The run failed", [RETRY], "failed-unseen")
  if (failed && stuck === undefined) {
    return {
      who: "none",
      label: "Failed",
      text: "The run failed",
      actions: [RETRY],
      case: "failed",
    }
  }

  const alsoMerge = ready === undefined ? [] : [merge(ready, false)]
  if (state === "running" && fixing !== undefined) {
    const of = fixing.triesLimit === null ? "" : ` of ${fixing.triesLimit}`
    const tries = fixing.tries > 0 ? ` · try ${fixing.tries}${of}` : ""
    return {
      who: "agent",
      label: "Agent fixing",
      text: `${failedCheckName(fixing)} on #${fixing.number}${tries}`,
      actions: alsoMerge,
      case: "agent-fixing",
    }
  }
  if (state === "running") {
    return {
      who: "agent",
      label: "Agent working",
      text: "Nothing for you yet",
      actions: alsoMerge,
      case: "agent-working",
    }
  }
  if (denied) {
    return {
      who: "none",
      label: "Stopped",
      text: `You denied ${answer?.toolName ?? "the step"}`,
      actions: [],
      case: "stopped",
    }
  }
  if (stuck !== undefined && state !== "ended") {
    return needsYou(stuckText(stuck), [askToFix(stuck)], "failed-check")
  }
  if (ready !== undefined) {
    return {
      who: "ready",
      label: "Ready for you",
      text: prs.length > 1 ? `${prs.length} PRs open` : "Checks pass",
      actions: [merge(ready, true)],
      case: "ready",
    }
  }
  if (ci !== undefined) {
    const check = ci.checks.find((c) => c.state === "running")
    const started = check?.startedAt ?? null
    const time =
      started === null || input.now === undefined
        ? ""
        : ` · ${formatDuration((input.now - started) / 1000)}`
    return {
      who: "ci",
      label: "Waiting for CI",
      text: `${check?.name ?? "checks"} runs on #${ci.number}${time}`,
      actions: [
        {
          kind: "merge-when-green",
          label:
            ci.mergeWhenGreen === true
              ? "Merges when green"
              : "Merge when green",
          primary: false,
          command: null,
          pullRequest: ci.number,
        },
      ],
      case: "ci",
    }
  }
  return {
    who: "none",
    label: "Done",
    text: "Nothing left to do",
    actions: [],
    case: "done",
  }
}

/**
 * The "needs you" rule of spec 5.8: `ownerOf` gives `you`, and the thread is
 * not snoozed. The shared core holds the snooze; `ownerOf` does not read it.
 */
export function countsAsNeedsYou(owner: OwnerLabel, snoozed: boolean): boolean {
  return owner.who === "you" && !snoozed
}

// --- The input from the stream ----------------------------------------------

function isResultEvent(event: { type: string }): event is ResultEvent {
  return event.type === "result"
}

function isRateLimitSample(event: {
  type: string
}): event is RateLimitSampleEvent {
  return event.type === "rate_limit.sample"
}

/**
 * The part of the input of `ownerOf` that the entries of a thread give: the
 * open card, the last `seq`, the last `result` with the `run.cancel` of its
 * turn, the limit that stopped that turn, and the last answer of the owner
 * to a card in it. The caller adds the state, the seen mark and the pull
 * requests.
 */
export function ownerFactsOf(
  entries: readonly Entry[],
): Pick<
  OwnerInput,
  "openCard" | "lastSeq" | "lastResult" | "limit" | "lastCardAnswer"
> {
  const lastSeq = entries.at(-1)?.seq ?? 0
  const openCard = openCardOf(entries)

  let at = -1
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (entries[index]?.event.type === "result") {
      at = index
      break
    }
  }
  const resultEntry = entries[at]
  if (resultEntry === undefined || !isResultEvent(resultEntry.event)) {
    return {
      openCard,
      lastSeq,
      lastResult: null,
      limit: null,
      lastCardAnswer: null,
    }
  }
  const result = resultEntry.event

  // The entries of the turn of the result: by its `turn` id, which a stopped
  // turn keeps after the next turn starts. With no id, the entries after the
  // result before it.
  const { turn } = resultEntry
  let start = 0
  if (turn === undefined) {
    for (let index = at - 1; index >= 0; index -= 1) {
      if (entries[index]?.event.type === "result") {
        start = index + 1
        break
      }
    }
  }
  const inTurn = (entry: Entry, index: number): boolean =>
    turn === undefined ? index >= start && index <= at : entry.turn === turn

  const tools = new Map<string, string>()
  let cancelled = false
  let limit: LimitStop | null = null
  let lastCardAnswer: CardAnswer | null = null
  for (const [index, entry] of entries.entries()) {
    const { event } = entry
    if (isApprovalEvent(event)) tools.set(event.id, event.toolName)
    if (!inTurn(entry, index)) continue
    if (event.type === "run.cancel") cancelled = true
    if (index < at && isRateLimitSample(event) && event.status === "rejected") {
      limit = { window: event.window, resetsAt: event.resetsAt }
    }
    if (
      isApprovalUpdateEvent(event) &&
      (event.state === "approved" || event.state === "denied")
    ) {
      lastCardAnswer = {
        answer: event.state === "approved" ? "approve" : "deny",
        toolName: tools.get(event.id) ?? null,
      }
    }
  }

  return {
    openCard,
    lastSeq,
    lastResult: { status: result.status, subtype: result.subtype, cancelled },
    limit,
    lastCardAnswer,
  }
}
