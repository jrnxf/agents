// The agents source of the chat session (chat/protocol/session.ts). A chat
// in agents is a chain of runs, and each run has its own stream and its own
// seq. The session follows the chain from its newest run: each run is a
// segment, and the cursor holds the run and its seq. When a run ends, the
// same subscription goes on with the next run of the chain.
//
// The runs before the newest have ended, so their events no longer change.
// The page reads each one apart from the session, once, as a query
// (`readEndedRun`). So a slow or failing earlier run never holds the stream
// of the newest run, and a failed read starts again from nothing.
import {
  initialSessionView,
  reduceSessionView,
  segmentOf,
  sseFrames,
  type SessionSegment,
} from "@jrnxf/agents/chat/client"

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

/** The cursor of a chat: the run and the seq of its last event. */
export function chatCursor(runId: string, seq: string): Cursor {
  return `${runId}:${seq}`
}

/** The parts of a cursor. Null for a cursor of another form. */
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

/**
 * The frames of the chain from a cursor, or from its newest run. A frame of
 * a run gets the run as its segment. The state of the session and the live
 * mark come only from the newest run: an earlier run has ended, and its
 * state is old.
 */
export async function* chainFrames(
  chain: ChainRuns,
  from: Cursor | null,
  signal: AbortSignal,
  frames: Frames = sseFrames,
): AsyncGenerator<SessionFrame> {
  const start = from === null ? null : parseChatCursor(from)
  let current: string | undefined = start?.runId
  while (current === undefined) {
    current = chain.runs().at(-1)
    if (current !== undefined) break
    await chain.changed(signal)
    if (signal.aborted) return
  }
  const nextOf = (id: string): string | null => {
    const runs = chain.runs()
    const at = runs.indexOf(id)
    return at === -1 ? null : (runs[at + 1] ?? null)
  }

  let after: string | null = start?.seq ?? null
  let state: SessionInfo["state"] | null = null
  for (;;) {
    const run: string = current
    let ended = false
    for await (const frame of frames(eventsUrl(run), { from: after, signal })) {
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
    let next = nextOf(run)
    // A session that ended takes no new run, so the subscription is over.
    if (next === null && state === "ended") return
    while (next === null) {
      await chain.changed(signal)
      if (signal.aborted) return
      next = nextOf(run)
    }
    current = next
    after = null
  }
}

/** The time limits of the read of an ended run. */
export type EndedReadOptions = {
  /**
   * A read that sends no event and no end for this long is cut. This time
   * holds the wait for a free connection, the read of the run before the
   * response, and the read of the first page of events.
   */
  connectMs: number
  /** A read that then sends nothing for this long is cut. */
  idleMs: number
}

const endedReadDefaults: EndedReadOptions = {
  connectMs: 10_000,
  idleMs: 5_000,
}

/**
 * The segment of a run that ended: its whole replay, read from nothing up to
 * its end. Each read builds a new view, so a read that fails in the middle
 * leaves nothing behind, and the next one shows no item twice. Throws
 * `SessionGoneError` when the service no longer has the run: it answers a
 * 4xx before the stream starts. Any other failure (a 5xx, a network error, a
 * cut, or a stream that closes before the end, also after only the clock)
 * throws an `Error`, and a new read can work.
 */
export async function readEndedRun(
  runId: string,
  signal: AbortSignal,
  frames: Frames = sseFrames,
  options: EndedReadOptions = endedReadDefaults,
): Promise<SessionSegment> {
  const controller = new AbortController()
  let cut = false
  const stop = () => controller.abort()
  const timeOut = () => {
    cut = true
    controller.abort()
  }
  signal.addEventListener("abort", stop, { once: true })
  let timer = setTimeout(timeOut, options.connectMs)
  let answered = false
  let view = initialSessionView()
  const apply = (frame: SessionFrame) => {
    view = reduceSessionView(view, { type: "frame", frame, at: Date.now() })
  }
  try {
    for await (const frame of frames(eventsUrl(runId), {
      from: null,
      signal: controller.signal,
    })) {
      // The service reads the first page of events after the clock and the
      // state, so only an event or the end starts the shorter idle time.
      if (frame.type === "event" || frame.type === "end") answered = true
      if (answered) {
        clearTimeout(timer)
        timer = setTimeout(timeOut, options.idleMs)
      }
      switch (frame.type) {
        case "event":
        case "delta":
        case "snapshot":
          apply({ ...frame, segment: runId })
          break
        case "end": {
          apply({ ...frame, segment: runId })
          const segment = segmentOf(view, runId)
          if (segment !== undefined) return segment
          break
        }
        case "clock":
          apply(frame)
          break
        // The state and the live mark of an ended run are old.
        case "session":
        case "live":
          break
        case "reset":
          throw new Error(`The history of run ${runId} changed in its read.`)
      }
    }
  } catch (error) {
    if (cut && !signal.aborted) {
      throw new Error(`The read of run ${runId} was cut.`, { cause: error })
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", stop)
  }
  // The service closes the body before the end when a read fails after the
  // stream started, or when it stops.
  throw new Error(`The read of run ${runId} ended before the run did.`)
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
      // A run that waits takes the message as a note, which goes in with the
      // answer: no turn runs to cut, and Send now has no note to send.
      if (how === "interrupt" && sent.kind === "steer") {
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
