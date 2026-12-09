// The runs of a chat as one transcript (interactive session spec 5.1). A
// chat is a list of runs: the first run, then each follow-up and each retry.
// The run screen shows the runs up to its own run, in the order of the chain,
// with a marker at each follow-up and each retry.

import {
  timeLabel,
  type RunView,
  type StreamStep,
} from "@jrnxf/agents/chat/client"
import { SessionGoneError } from "@jrnxf/agents/chat/protocol"

import { ApiRequestError } from "./client"
import {
  buildTranscript,
  type ChatPullRequest,
  type RunLink,
  type TranscriptItem,
} from "./transcript"

import type { ApiChainRun, ApiRun } from "@platform/http/api-types"

/** One run of the chat: its row and its transcript. */
export type ChatPart = {
  run: ApiRun
  items: TranscriptItem[]
  /** The steps of its stream, for the pull request card. */
  steps: readonly StreamStep[]
}

const pullUrl = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)$/
const pullUrlIn = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/

/**
 * The result link of a run when it names a pull request that the run made.
 * A run with no workspace makes no pull request: its link may name one that
 * it only read.
 */
function resultPull(run: ApiRun): string | null {
  if (run.workspace === null || run.resultUrl === null) return null
  return pullUrl.test(run.resultUrl) ? run.resultUrl : null
}

function pullNumber(url: string | null): number | null {
  const number = url === null ? undefined : pullUrl.exec(url)?.[1]
  return number === undefined ? null : Number(number)
}

function linkOf(run: ApiRun): RunLink {
  return { runId: run.id, number: run.number }
}

/** The `pr.open` calls that ended well, with the URL that each one gave. */
function prCalls(steps: readonly StreamStep[]) {
  return steps.flatMap((step) => {
    // A retry copies the steps before its start. A copy changed nothing.
    if (step.toolName !== "pr.open" || step.status !== "done" || step.reused) {
      return []
    }
    const url = step.output === null ? undefined : pullUrlIn.exec(step.output)
    const input = step.input
    const title =
      input !== null &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      typeof input.title === "string"
        ? input.title
        : null
    return [{ url: url?.[0] ?? null, title }]
  })
}

/**
 * The pull request of the chat. The workspace row of each run names it, so
 * the newest run that names one gives its number and branch. A live run that
 * just opened it has only the result of its `pr.open` call so far, and an
 * old run has only its result link.
 */
export function chatPullRequest(
  parts: readonly ChatPart[],
): ChatPullRequest | null {
  let found: Omit<ChatPullRequest, "title" | "openedIn" | "updatedIn"> | null =
    null
  for (const { run, steps } of parts) {
    if (run.pullRequest !== null) {
      found = { ...run.pullRequest }
      continue
    }
    const url =
      prCalls(steps).findLast((call) => call.url !== null)?.url ??
      resultPull(run)
    const number = pullNumber(url)
    if (url !== null && number !== null) {
      found = { number, url, branch: found?.branch ?? null }
    }
  }
  if (found === null) return null
  // The run that opened it is the first one that names it, or that opened
  // one whose URL is not known yet. A run that names another pull request did
  // not open it. A follow-up copies the record of its chat, so each later run
  // with a `pr.open` call updated it.
  const { number } = found
  const opener = parts.find(({ run, steps }) => {
    const calls = prCalls(steps)
    return (
      calls.some((c) => c.url === null || pullNumber(c.url) === number) ||
      run.pullRequest?.number === number ||
      pullNumber(resultPull(run)) === number
    )
  })
  if (opener === undefined) return null
  const title =
    parts.flatMap(({ steps }) => prCalls(steps)).find((c) => c.title !== null)
      ?.title ?? null
  const updatedIn = parts
    .filter((part) => part !== opener && prCalls(part.steps).length > 0)
    .map((part) => linkOf(part.run))
  return { ...found, title, openedIn: linkOf(opener.run), updatedIn }
}

/**
 * The divider above a follow-up: "Follow-up · Run #43 · Tue 15:37". A run
 * number counts the runs of the agent in all its threads, so the numbers of
 * one thread can skip. The divider names no run above. A follow-up that the
 * service did not make yet has no number.
 */
export function followUpMarker(
  run: {
    number: number | null
    startedAt: string | null
    createdAt: string
  },
  now: number,
): string {
  return [
    "Follow-up",
    ...(run.number === null ? [] : [`Run #${run.number}`]),
    timeLabel(run.startedAt ?? run.createdAt, now),
  ].join(" · ")
}

/** "You cancelled run #43", "Run #43 failed · the reason", or null. */
function endMarker(run: ApiRun): string | null {
  if (run.state === "cancelled") return `You cancelled run #${run.number}`
  if (run.state !== "failed") return null
  const at = run.failedStep === null ? "" : ` at step ${run.failedStep}`
  return [`Run #${run.number} failed${at}`, run.failureMessage]
    .filter((part) => part !== null && part !== "")
    .join(" · ")
}

/**
 * The items of an earlier run, as history: no card of it takes an action,
 * and its ids get the run id, so they differ from the ids of the run of the
 * screen. A retry shows below the run that it retries, so it leaves out the
 * task and the steps that it copied from that run.
 */
function pastItems(part: ChatPart, retriedAbove: boolean): TranscriptItem[] {
  const { run } = part
  const prefix = `${run.id}:`
  const items: TranscriptItem[] = []
  for (const item of part.items) {
    if (retriedAbove && item.type === "user" && item.id === "task") continue
    if (item.type === "failure") continue
    if (item.type === "turn") {
      if (retriedAbove && item.turn.steps.every((s) => s.reused)) continue
      // The turn id is the message id and the key of its anchors, so it
      // gets the prefix too.
      items.push({
        ...item,
        id: prefix + item.id,
        turn: { ...item.turn, id: prefix + item.turn.id },
        failedStep: null,
        past: true,
      })
      continue
    }
    items.push({ ...item, id: prefix + item.id })
  }
  const end = endMarker(run)
  if (end !== null) {
    items.push({
      type: "marker",
      id: `${prefix}end`,
      text: end,
      link: linkOf(run),
    })
  }
  return items
}

/**
 * An earlier run of the chat with no part yet: it loads now, or it failed to
 * load after its tries. A run that the service no longer has is in neither.
 */
export type MissingRun = "loading" | "failed"

/**
 * The transcript of the run of the screen with the runs of its chat before
 * it. `chain` lists the runs of the chat in the order of creation, and `parts`
 * holds the row and the items of each run up to the run of the screen. A run
 * of the chain with no part holds its place by its state in `missing`: a
 * skeleton while it loads, or a line that says it could not load. A run in
 * neither is left out.
 */
export function chatTranscript(input: {
  chain: readonly ApiChainRun[]
  /** The run that takes the next follow-up, from the API. */
  tip: string | null
  runId: string
  parts: ReadonlyMap<string, ChatPart>
  missing?: ReadonlyMap<string, MissingRun>
  now: number
}): TranscriptItem[] {
  const { chain, tip, runId, parts, missing, now } = input
  const current = parts.get(runId)
  if (current === undefined) return []
  const at = chain.findIndex((entry) => entry.id === runId)
  // A run from before the chain, or a chain that the API did not send.
  if (at === -1) return current.items
  const before = chain.slice(0, at + 1)
  const shown = before.flatMap((entry) => parts.get(entry.id) ?? [])
  const pr = chatPullRequest(shown)
  const items: TranscriptItem[] = []
  for (const entry of before) {
    const part = parts.get(entry.id)
    if (part === undefined) {
      const state = missing?.get(entry.id)
      if (state === "loading") {
        items.push({ type: "loading", id: `${entry.id}:loading` })
      } else if (state === "failed") {
        items.push({
          type: "marker",
          id: `${entry.id}:missing`,
          text: `Run #${entry.number} could not load. Reload to try again.`,
          link: { runId: entry.id, number: entry.number },
        })
      }
      continue
    }
    const { run } = part
    const own = run.id === runId
    if (items.length > 0 && run.trigger.kind === "followup") {
      items.push({
        type: "marker",
        id: own ? "followup" : `${run.id}:followup`,
        text: followUpMarker(run, now),
        ...(own ? {} : { link: linkOf(run) }),
      })
    }
    // A retried run that still loads holds the copied steps back too, so
    // they do not show and then go when it loads.
    const retriedAbove =
      run.retryOf !== null &&
      (shown.some((other) => other.run.id === run.retryOf) ||
        missing?.get(run.retryOf) === "loading")
    if (own) {
      items.push(
        ...part.items.filter(
          (item) =>
            !retriedAbove ||
            !(
              (item.type === "user" && item.id === "task") ||
              (item.type === "turn" && item.turn.steps.every((s) => s.reused))
            ),
        ),
      )
    } else {
      items.push(...pastItems(part, retriedAbove))
    }
    if (pr !== null && pr.openedIn.runId === run.id) {
      items.push({ type: "pr", id: own ? "pr" : `${run.id}:pr`, pr })
    }
  }
  // The chat goes on in a later run. A run after the tip that ended with no
  // step of its own does not count.
  const next = chain.findIndex((entry) => entry.id === tip)
  const goesOn = chain[next]
  if (next > at && goesOn !== undefined) {
    items.push({
      type: "marker",
      id: "chat-goes-on",
      text: `The thread goes on in run #${goesOn.number}`,
      link: { runId: goesOn.id, number: goesOn.number },
    })
  }
  return items
}

/** The ids of the runs of the chain before the run of the screen, in order. */
export function earlierRuns(
  chain: readonly ApiChainRun[],
  runId: string,
): string[] {
  const at = chain.findIndex((entry) => entry.id === runId)
  return at === -1 ? [] : chain.slice(0, at).map((entry) => entry.id)
}

/**
 * What the page has of an earlier run, from the read of its row and the read
 * of its events: both, or why it has no part. "gone" when the service no
 * longer has the run (a 4xx), so the run is left out. Each read tries again
 * a few times by itself, so an error here is final until a reload.
 */
export function earlierRunOf(
  row: { data: ApiRun | undefined; error: unknown },
  events: { data: RunView | undefined; error: unknown },
): { run: ApiRun; view: RunView } | MissingRun | "gone" {
  if (row.data !== undefined && events.data !== undefined) {
    return { run: row.data, view: events.data }
  }
  const rowGone =
    row.error instanceof ApiRequestError &&
    row.error.status >= 400 &&
    row.error.status < 500
  if (rowGone || events.error instanceof SessionGoneError) return "gone"
  return row.error != null || events.error != null ? "failed" : "loading"
}

const pastParts = new WeakMap<RunView, ChatPart>()

/** The parts of a chat: each earlier run with its stream, and the run of the screen. */
export function chatParts(
  earlier: ReadonlyMap<string, { run: ApiRun; view: RunView }>,
  current: ChatPart,
  now: number,
): Map<string, ChatPart> {
  const parts = new Map<string, ChatPart>()
  for (const [id, { run, view }] of earlier) {
    // An earlier run has ended, so its view and its row stay the same
    // objects, and its transcript is built once, not at each tick.
    const cached = pastParts.get(view)
    const part =
      cached?.run === run
        ? cached
        : { run, items: buildTranscript({ run, view, now }), steps: view.steps }
    pastParts.set(view, part)
    parts.set(id, part)
  }
  parts.set(current.run.id, current)
  return parts
}
