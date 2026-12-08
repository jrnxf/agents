// The agents source of the chat session (chat/protocol/session.ts). A chat
// in agents is a chain of runs, and each run has its own stream and its own
// seq. The source gives the whole chain as one session: each run is a
// segment, and the cursor holds the run and its seq. When a run ends, the
// same subscription goes on with the next run of the chain.
import { sseFrames } from "@jrnxf/agents/chat/client"

import { api } from "./client"

import type {
  Cursor,
  SessionFrame,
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

/**
 * The frames of the chain from a cursor. A frame of a run gets the run as
 * its segment. The state of the session and the end of the replay come only
 * from the newest run: an earlier run has ended, and its state is old.
 */
export async function* chainFrames(
  chain: ChainRuns,
  from: Cursor | null,
  signal: AbortSignal,
  frames: typeof sseFrames = sseFrames,
): AsyncGenerator<SessionFrame> {
  const start = from === null ? null : parseChatCursor(from)
  let runId: string | undefined = start?.runId
  let after: string | null = start?.seq ?? null
  while (runId === undefined) {
    runId = chain.runs()[0]
    if (runId !== undefined) break
    await chain.changed(signal)
    if (signal.aborted) return
  }
  const nextOf = (id: string): string | null => {
    const runs = chain.runs()
    const at = runs.indexOf(id)
    return at === -1 ? null : (runs[at + 1] ?? null)
  }
  for (;;) {
    let ended = false
    for await (const frame of frames(eventsUrl(runId), {
      from: after,
      signal,
    })) {
      const run: string = runId
      switch (frame.type) {
        case "event":
          after = frame.cursor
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
          if (nextOf(run) === null) yield frame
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
    let next = nextOf(runId)
    while (next === null) {
      await chain.changed(signal)
      if (signal.aborted) return
      next = nextOf(runId)
    }
    runId = next
    after = null
  }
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
      const { run } = await api.get<RunDetailResponse>(runPath(runId))
      const request: SteerRunRequest = {
        text: draft.text,
        ...(draft.attachments === undefined
          ? {}
          : { attachments: draft.attachments.map((file) => file.id) }),
      }
      if (run.state === "running" || run.state === "waiting") {
        const steer = await api.post<SteerRunResponse>(
          `${runPath(runId)}/steer`,
          request,
        )
        if (how === "interrupt") {
          await api.post<SendNowResponse>(
            `${runPath(runId)}/steer/${encodeURIComponent(steer.id)}/now`,
          )
        }
        return
      }
      await api.post<FollowUpResponse>(`${runPath(runId)}/follow-up`, request)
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
        signal.addEventListener("abort", () => resolve())
      }),
  }
}
