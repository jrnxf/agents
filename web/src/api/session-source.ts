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

/** The cursor of a chat: the run, and the seq of its last event. */
export function chatCursor(runId: string, seq: string): Cursor {
  return `${runId}:${seq}`
}

/** The run and the seq of a cursor. Null for a cursor of another form. */
export function parseChatCursor(
  cursor: Cursor,
): { runId: string; seq: string } | null {
  const cut = cursor.lastIndexOf(":")
  if (cut <= 0) return null
  const seq = cursor.slice(cut + 1)
  if (!/^\d+$/.test(seq)) return null
  return { runId: cursor.slice(0, cut), seq }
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
  /** An earlier run that sends nothing for this long is cut. */
  idleMs: number
  /** How many times the chat reads an earlier run before it leaves it out. */
  tries: number
  /** The wait between two tries. */
  retryMs: number
  /** How many earlier runs load at the same time. */
  atOnce: number
}

const earlierDefaults: EarlierOptions = {
  idleMs: 5_000,
  tries: 2,
  retryMs: 1_000,
  atOnce: 3,
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}

/**
 * The whole replay of a run that ended: its frames up to its end. Null when
 * the run did not load, so the chat leaves it out. "reset" when the run no
 * longer holds the cursor.
 */
async function readEnded(
  frames: Frames,
  runId: string,
  from: string | null,
  signal: AbortSignal,
  options: EarlierOptions,
): Promise<SessionFrame[] | "reset" | null> {
  const got: SessionFrame[] = []
  let after = from
  for (let attempt = 0; attempt < options.tries; attempt++) {
    if (attempt > 0) await wait(options.retryMs, signal)
    if (signal.aborted) return null
    const controller = new AbortController()
    const cut = () => controller.abort()
    signal.addEventListener("abort", cut, { once: true })
    let timer = setTimeout(cut, options.idleMs)
    try {
      for await (const frame of frames(eventsUrl(runId), {
        from: after,
        signal: controller.signal,
      })) {
        clearTimeout(timer)
        timer = setTimeout(cut, options.idleMs)
        if (frame.type === "reset") return "reset"
        if (frame.type === "event") after = frame.cursor
        got.push(frame)
        if (frame.type === "end") return got
      }
    } catch (error) {
      // A 4xx will not change on a new try.
      if (error instanceof SessionGoneError) return null
    } finally {
      clearTimeout(timer)
      signal.removeEventListener("abort", cut)
    }
  }
  return null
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
 * run that fails to load is left out: it never holds the newer runs.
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
  const reads: Promise<SessionFrame[] | "reset" | null>[] = []
  for (const [index, id] of ended.entries()) {
    const read = () => readEnded(frames, id, fromOf(id), signal, options)
    const before = reads[index - options.atOnce]
    reads.push(before === undefined ? read() : before.then(read))
  }
  let current = todo.at(-1) ?? first
  let source = readAhead(
    frames(eventsUrl(current), { from: fromOf(current), signal }),
  )

  for (const [index, id] of ended.entries()) {
    const read = await reads[index]
    if (signal.aborted) return
    if (read === "reset") {
      yield { type: "reset" }
      return
    }
    // A run that did not load is left out.
    if (read === null || read === undefined) continue
    for (const frame of read) {
      switch (frame.type) {
        case "event":
          yield { ...frame, cursor: chatCursor(id, frame.cursor), segment: id }
          break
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
            cursor: chatCursor(run, frame.cursor),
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
          if (nextOf(run) === null) yield { ...frame, segment: run }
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
    // The connection ended before the run did: the page subscribes again
    // from its last cursor.
    if (!ended) return
    let next = nextOf(current)
    // A session that ended takes no new run, so the subscription is over.
    if (next === null && state === "ended") return
    while (next === null) {
      await chain.changed(signal)
      if (signal.aborted) return
      next = nextOf(current)
    }
    current = next
    source = frames(eventsUrl(current), { from: null, signal })
  }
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
