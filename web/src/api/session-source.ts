// The agents source of the chat session (chat/protocol/session.ts). A chat
// in agents is a chain of runs, and each run has its own stream and its own
// seq. The source gives the whole chain as one session: each run is a
// segment, and the cursor holds the run and its seq. When a run ends, the
// same subscription goes on with the next run of the chain.
import { sseFrames } from "@jrnxf/agents/chat/client"
import { SessionGoneError } from "@jrnxf/agents/chat/protocol"

import { api, ApiRequestError } from "./client"

import type {
  Cursor,
  SessionFrame,
  SessionInfo,
  SessionSource,
} from "@jrnxf/agents/chat/protocol"
import type {
  AnswerApprovalRequest,
  AnswerApprovalResponse,
  CancelRunResponse,
  FollowUpResponse,
  RetryRunRequest,
  RetryRunResponse,
  RunDetailResponse,
  SendNowResponse,
  SteerRunRequest,
  SteerRunResponse,
} from "@platform/http/api-types"

/**
 * The cursor of a chat: the run and the seq of its last event. `missing`
 * names the earlier runs that did not load yet, so a new subscription reads
 * them again.
 */
export function chatCursor(
  runId: string,
  seq: string,
  missing: readonly string[] = [],
): Cursor {
  const head = `${runId}:${seq}`
  return missing.length === 0 ? head : `${missing.join(",")}/${head}`
}

/** The parts of a cursor. Null for a cursor of another form. */
export function parseChatCursor(
  cursor: Cursor,
): { runId: string; seq: string; missing: string[] } | null {
  const slash = cursor.lastIndexOf("/")
  const missing = slash === -1 ? [] : cursor.slice(0, slash).split(",")
  if (missing.includes("")) return null
  const head = cursor.slice(slash + 1)
  const cut = head.lastIndexOf(":")
  if (cut <= 0) return null
  const seq = head.slice(cut + 1)
  if (!/^\d+$/.test(seq)) return null
  return { runId: head.slice(0, cut), seq, missing }
}

/** The runs of a chat, as the page knows them now. */
export type ChainRuns = {
  /** The ids of the runs, in order. */
  runs(): readonly string[]
  /** Resolves when the runs may have changed, or when `signal` aborts. */
  changed(signal: AbortSignal): Promise<void>
}

function eventsUrl(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/events`
}

function runPath(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}`
}

type Frames = typeof sseFrames

/** How the chat reads the runs before the newest. */
export type EarlierOptions = {
  /**
   * An earlier run that sends no frame but the clock for this long is cut.
   * This time holds the wait for a free connection and the replay query.
   */
  connectMs: number
  /** An earlier run that then sends nothing for this long is cut. */
  idleMs: number
  /**
   * How long the subscription goes on after the live mark of the newest run
   * when an earlier run did not load. Then it ends, and the page subscribes
   * again, which reads that run again.
   */
  refillMs: number
  /** How many earlier runs load at the same time. */
  atOnce: number
}

const earlierDefaults: EarlierOptions = {
  connectMs: 10_000,
  idleMs: 5_000,
  refillMs: 5_000,
  atOnce: 3,
}

/**
 * The read of an ended run. "gone" when the service answered a 4xx, which a
 * new try does not change. "failed" for a 5xx, a network error or a cut: a
 * new subscription reads it again.
 */
type EndedRead = SessionFrame[] | "reset" | "gone" | "failed"

/** The whole replay of a run that ended: its frames up to its end. */
async function readEnded(
  frames: Frames,
  runId: string,
  from: string | null,
  signal: AbortSignal,
  options: EarlierOptions,
): Promise<EndedRead> {
  const got: SessionFrame[] = []
  const controller = new AbortController()
  const cut = () => controller.abort()
  signal.addEventListener("abort", cut, { once: true })
  let timer = setTimeout(cut, options.connectMs)
  let answered = false
  try {
    for await (const frame of frames(eventsUrl(runId), {
      from,
      signal: controller.signal,
    })) {
      // The stream sends the clock before the replay query, so the clock
      // does not start the shorter idle time.
      if (frame.type !== "clock") answered = true
      if (answered) {
        clearTimeout(timer)
        timer = setTimeout(cut, options.idleMs)
      }
      if (frame.type === "reset") return "reset"
      got.push(frame)
      if (frame.type === "end") return got
    }
    return "failed"
  } catch (error) {
    return error instanceof SessionGoneError ? "gone" : "failed"
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", cut)
  }
}

/**
 * Reads the frames of one stream now, and keeps them until the caller reads
 * them. A clock frame moves on by the time it waited, so the page gets the
 * clock of the host now.
 */
function readAhead(
  source: AsyncIterable<SessionFrame>,
): AsyncIterable<SessionFrame> {
  const buffer: { frame: SessionFrame; at: number }[] = []
  // Set by the read, which runs on its own.
  const read: {
    done: boolean
    failure: { error: unknown } | null
    wake: (() => void) | null
  } = { done: false, failure: null, wake: null }
  void (async () => {
    try {
      for await (const frame of source) {
        buffer.push({ frame, at: Date.now() })
        read.wake?.()
      }
    } catch (error) {
      read.failure = { error }
    } finally {
      read.done = true
      read.wake?.()
    }
  })()
  return {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const next = buffer.shift()
        if (next !== undefined) {
          const { frame, at } = next
          yield frame.type === "clock"
            ? { ...frame, now: frame.now + (Date.now() - at) }
            : frame
          continue
        }
        if (read.failure !== null) throw read.failure.error
        if (read.done) return
        await new Promise<void>((resolve) => {
          read.wake = resolve
        })
        read.wake = null
      }
    },
  }
}

/**
 * The frames of the chain from a cursor. A frame of a run gets the run as
 * its segment. The state of the session and the end of the replay come only
 * from the newest run: an earlier run has ended, and its state is old.
 *
 * The runs load at the same time, and their frames go out in order, so the
 * page of a run never waits for the sum of the earlier replays. An earlier
 * run that the service no longer has (a 4xx) is left out. An earlier run
 * that fails for a time (a 5xx, a network error, or no answer) does not hold
 * the newer runs: the cursor names it as missing, and the subscription ends
 * a short time after the replay of the newest run, so the page subscribes
 * again and reads it then.
 */
export async function* chainFrames(
  chain: ChainRuns,
  from: Cursor | null,
  signal: AbortSignal,
  frames: Frames = sseFrames,
  earlier: EarlierOptions = earlierDefaults,
): AsyncGenerator<SessionFrame> {
  // The reads of this subscription stop with it, also when the caller
  // subscribes again on the same signal.
  const local = new AbortController()
  const stop = () => local.abort()
  if (signal.aborted) return
  signal.addEventListener("abort", stop, { once: true })
  try {
    yield* framesOfChain(chain, from, local.signal, frames, earlier)
  } finally {
    signal.removeEventListener("abort", stop)
    local.abort()
  }
}

/** Ends a subscription, so the page reads the missing runs again. */
class MissingRunsError extends Error {
  constructor(missing: readonly string[]) {
    super(`An earlier run of the chat did not load: ${missing.join(", ")}.`)
    this.name = "MissingRunsError"
  }
}

async function* framesOfChain(
  chain: ChainRuns,
  from: Cursor | null,
  signal: AbortSignal,
  frames: Frames,
  options: EarlierOptions,
): AsyncGenerator<SessionFrame> {
  const start = from === null ? null : parseChatCursor(from)
  let runId: string | undefined = start?.runId
  while (runId === undefined) {
    runId = chain.runs()[0]
    if (runId !== undefined) break
    await chain.changed(signal)
    if (signal.aborted) return
  }
  const first: string = runId
  const fromOf = (id: string): string | null =>
    id === first ? (start?.seq ?? null) : null
  const nextOf = (id: string): string | null => {
    const runs = chain.runs()
    const at = runs.indexOf(id)
    return at === -1 ? null : (runs[at + 1] ?? null)
  }

  // The runs from the cursor on. Each one before the newest has ended.
  const known = chain.runs()
  const at = known.indexOf(first)
  const todo = at === -1 ? [first] : known.slice(at)
  const ended = todo.slice(0, -1)
  // The earlier runs that a past subscription did not load. Each one comes
  // before the run of the cursor, so its frames do not move the cursor.
  const refill = (start?.missing ?? []).filter((id) => !todo.includes(id))
  const toRead = [
    ...refill.map((id) => ({ id, from: null, refill: true })),
    ...ended.map((id) => ({ id, from: fromOf(id), refill: false })),
  ]
  const reads: Promise<EndedRead>[] = []
  for (const [index, { id, from: after }] of toRead.entries()) {
    const read = () => readEnded(frames, id, after, signal, options)
    const before = reads[index - options.atOnce]
    reads.push(before === undefined ? read() : before.then(read))
  }

  // Cut when the subscription ends to read the missing runs again.
  const refillCut = new AbortController()
  const newestSignal = AbortSignal.any([signal, refillCut.signal])
  let refillTimer: ReturnType<typeof setTimeout> | undefined
  // The last event that went out, and the runs that did not load.
  let head = start === null ? null : { runId: start.runId, seq: start.seq }
  let missing = [...refill]
  const cursorOf = (run: string, seq: string, left = missing): Cursor => {
    head = { runId: run, seq }
    return chatCursor(run, seq, left)
  }

  let current = todo.at(-1) ?? first
  let source = readAhead(
    frames(eventsUrl(current), { from: fromOf(current), signal: newestSignal }),
  )

  try {
    for (const [index, item] of toRead.entries()) {
      const read = (await reads[index]) ?? "failed"
      if (signal.aborted) return
      if (read === "reset") {
        yield { type: "reset" }
        return
      }
      if (read === "gone" || read === "failed") {
        if (read === "gone") missing = missing.filter((id) => id !== item.id)
        else if (!item.refill) missing = [...missing, item.id]
        continue
      }
      const id = item.id
      // A refilled run keeps the cursor on its run. Its last event takes it
      // off the missing runs.
      const left = missing.filter((other) => other !== id)
      const last = read.findLastIndex((frame) => frame.type === "event")
      for (const [at, frame] of read.entries()) {
        switch (frame.type) {
          case "event": {
            const cursor =
              item.refill && head !== null
                ? cursorOf(head.runId, head.seq, at === last ? left : missing)
                : cursorOf(id, frame.cursor)
            yield { ...frame, cursor, segment: id }
            break
          }
          case "delta":
          case "snapshot":
          case "end":
            yield { ...frame, segment: id }
            break
          // The state, the live mark and the clock of an ended run are old.
          case "session":
          case "live":
          case "clock":
          case "reset":
            break
        }
      }
      if (item.refill) missing = left
    }

    let state: SessionInfo["state"] | null = null
    for (;;) {
      let ended = false
      for await (const frame of source) {
        const run = current
        switch (frame.type) {
          case "event":
            yield {
              ...frame,
              cursor: cursorOf(run, frame.cursor),
              segment: run,
            }
            break
          case "delta":
          case "snapshot":
            yield { ...frame, segment: run }
            break
          case "end":
            ended = true
            yield { ...frame, segment: run }
            break
          case "session":
            if (nextOf(run) === null) {
              state = frame.state
              yield frame
            }
            break
          case "live":
            if (nextOf(run) === null) {
              yield { ...frame, segment: run }
              // The page shows the newest run now. The frames go on for a
              // short time, so an end that follows the live mark still
              // comes, and then the page reads the missing runs again.
              if (missing.length > 0 && refillTimer === undefined) {
                refillTimer = setTimeout(
                  () => refillCut.abort(),
                  options.refillMs,
                )
              }
            }
            break
          case "clock":
            yield frame
            break
          case "reset":
            // The run no longer holds the cursor. The page starts again.
            yield frame
            return
        }
      }
      if (refillCut.signal.aborted) break
      // The connection ended before the run did: the page subscribes again
      // from its last cursor.
      if (!ended) return
      let next = nextOf(current)
      // A session that ended takes no new run, so the subscription is over.
      if (next === null && state === "ended") {
        if (missing.length === 0) return
        if (refillTimer === undefined) refillCut.abort()
        await abortOf(newestSignal)
        break
      }
      while (next === null) {
        await chain.changed(newestSignal)
        if (newestSignal.aborted) break
        next = nextOf(current)
      }
      if (next === null) break
      current = next
      source = frames(eventsUrl(current), { from: null, signal: newestSignal })
    }
  } catch (error) {
    if (!refillCut.signal.aborted || signal.aborted) throw error
  } finally {
    clearTimeout(refillTimer)
  }
  if (signal.aborted) return
  throw new MissingRunsError(missing)
}

function abortOf(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener("abort", () => resolve(), { once: true })
  })
}

/** The service refused a follow-up because the run is still live. */
function isNotEnded(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === "not_ended"
}

/** The service refused a steer because the run takes no message now. */
function isNotLive(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === "not_live"
}

/**
 * The session of a chat. `chain` gives the runs. The controls act on the
 * newest run: a message to a live run goes into it (a steer, or a note while
 * it waits), and a message after its end starts a follow-up.
 *
 * The composer, the approval card and the attachments still call the routes
 * themselves. They move to these functions when the transcript parts move to
 * the chat package, so `upload`, `setOption` and `removeQueued` are not here
 * yet. Agents keeps each sent message in the transcript, so it has no queue.
 */
export function chainSource(chain: ChainRuns): SessionSource {
  const newest = (): string => {
    const id = chain.runs().at(-1)
    if (id === undefined) throw new Error("The chat has no run yet.")
    return id
  }
  return {
    subscribe: (from, signal) => chainFrames(chain, from, signal),
    async send(draft, how) {
      const runId = newest()
      const request: SteerRunRequest = {
        text: draft.text,
        ...(draft.attachments === undefined
          ? {}
          : { attachments: draft.attachments.map((file) => file.id) }),
      }
      // The service checks the state of the run with the write, so the page
      // asks for a follow-up and steers only when the run is still live. A
      // read of the state before the write can be old by then.
      const followUp = () =>
        api.post<FollowUpResponse>(`${runPath(runId)}/follow-up`, request)
      try {
        await followUp()
        return
      } catch (error) {
        if (!isNotEnded(error)) throw error
      }
      let sent: SteerRunResponse
      try {
        sent = await api.post<SteerRunResponse>(
          `${runPath(runId)}/steer`,
          request,
        )
      } catch (steerError) {
        // The run ended between the two writes, so the message starts a
        // follow-up. A run that is neither live nor ended (queued, or left
        // with no process) refuses both: the steer says why.
        if (!isNotLive(steerError)) throw steerError
        try {
          await followUp()
          return
        } catch (error) {
          throw isNotEnded(error) ? steerError : error
        }
      }
      // The steer is in the run now. A refused Send now leaves it there, as
      // a steer that waits for its turn, so no other write sends it again.
      if (how === "interrupt") {
        await api.post<SendNowResponse>(
          `${runPath(runId)}/steer/${encodeURIComponent(sent.id)}/now`,
        )
      }
    },
    async cancel() {
      await api.post<CancelRunResponse>(`${runPath(newest())}/cancel`)
    },
    async answerApproval(id, answer, note) {
      const request: AnswerApprovalRequest = {
        decision: answer,
        ...(note === undefined ? {} : { note }),
      }
      await api.post<AnswerApprovalResponse>(
        `/api/approvals/${encodeURIComponent(id)}`,
        request,
      )
    },
    async retry() {
      const runId = newest()
      const { run } = await api.get<RunDetailResponse>(runPath(runId))
      const request: RetryRunRequest = {
        from: run.failedStep === null ? "start" : "step",
      }
      await api.post<RetryRunResponse>(`${runPath(runId)}/retry`, request)
    },
  }
}

/** A chain of one run that never grows: the phone approval screen. */
export function oneRun(runId: string): ChainRuns {
  return {
    runs: () => [runId],
    changed: (signal) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true })
      }),
  }
}
