import {
  getRun,
  listLiveRuns,
  readEventLog,
  type RunRecord,
} from "../../db/runs"
import { threadOfRun } from "../../db/threads"
import {
  subscribeTicketChanges,
  type TicketChangeKind,
} from "../../tickets/changes"
import { HttpError, type Route, type RouteContext } from "../router"
import { sseResponse, type SseStream } from "../sse"
import { toolLimitSec, toolOutputFormat } from "../tool-output"
import { uuidPattern } from "./runs"

import type { PlatformEvent, StoredEvent } from "@jrnxf/agents/chat/protocol"

import type { Db } from "../../db/pool"
import type { Registry } from "../../registry"
import type { Executor, ExecutorNotice } from "../../runs/executor"
import type {
  LiveBuffer,
  OpenBlock,
  OpenToolOutput,
} from "../../runs/live-buffer"
import type {
  ApiClock,
  ApiLiveFrame,
  ApiLiveRun,
  ApiLogged,
  ApiRunDelta,
  ApiRunEnd,
  ApiStepStart,
  ApiToolInput,
  ApiToolOutput,
} from "../api-types"

export type EventRouteDeps = {
  db: Db
  executor: Executor
  liveBuffer: LiveBuffer
  registry: Registry
  keepaliveMs: number
}

// A page, so a run with a long log does not load into memory at once.
const replayPage = 500

type EndState = ApiRunEnd["state"]

function endState(state: RunRecord["state"]): EndState | null {
  return state === "succeeded" || state === "failed" || state === "cancelled"
    ? state
    : null
}

// The client sends the id of the last event it got. The header is the
// standard way (a browser sets it when it connects again). The query parameter
// is for a client that cannot set a header.
function lastEventId({ request, url }: RouteContext): number {
  const raw =
    request.headers.get("Last-Event-ID") ?? url.searchParams.get("lastEventId")
  if (raw === null || raw === "") return 0
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new HttpError(
      400,
      "bad_request",
      "Last-Event-ID must be the whole number of an event.",
    )
  }
  return Number(raw)
}

type ThreadOf = (
  run: RunRecord,
) => Promise<{ chain: string; title: string; runs: number }>

// The most follow-ups that the cache of the thread of a run holds.
const threadCacheSize = 500

/**
 * The thread of a run, for the live stream. A first run names its own
 * thread. A follow-up reads the title of its first run and its place once:
 * neither changes, so all streams share the answer.
 */
function createThreadOf(db: Db): ThreadOf {
  const cache = new Map<
    string,
    Promise<{ chain: string; title: string; runs: number }>
  >()
  return (run) => {
    if (run.id === run.chain) {
      return Promise.resolve({ chain: run.chain, title: run.title, runs: 1 })
    }
    const kept = cache.get(run.id)
    if (kept !== undefined) return kept
    // A failed or empty read shows the run as its own thread, and the next
    // frame of the run reads again.
    const fallback = { chain: run.chain, title: run.title, runs: 1 }
    const found = threadOfRun(db, run.id).then(
      (thread) => {
        if (thread !== null) return thread
        cache.delete(run.id)
        return fallback
      },
      (error: unknown) => {
        cache.delete(run.id)
        logError("thread read")(error)
        return fallback
      },
    )
    cache.set(run.id, found)
    if (cache.size > threadCacheSize) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    return found
  }
}

async function toApiLiveRun(
  run: RunRecord,
  liveBuffer: LiveBuffer,
  threadOf: ThreadOf,
): Promise<ApiLiveRun> {
  const thread = await threadOf(run)
  return {
    id: run.id,
    agentId: run.agentId,
    number: run.number,
    title: run.title,
    state: run.state,
    step: liveBuffer.step(run.id),
    startedAt: run.startedAt?.toISOString() ?? null,
    createdAt: run.createdAt.toISOString(),
    chain: thread.chain,
    threadTitle: thread.title,
    threadRuns: thread.runs,
    continues: run.continues,
  }
}

function logError(what: string) {
  return (error: unknown) => {
    const text = error instanceof Error ? error.message : String(error)
    console.error(`The ${what} stream failed: ${text}`)
  }
}

// The two streams read in this order: subscribe and buffer, then read the
// stored state, then send it, then send the buffer and follow. What the read
// missed is in the buffer, and what both have is sent one time.
function streamRun(
  deps: EventRouteDeps,
  runId: string,
  after: number,
  stream: SseStream,
): Promise<void> {
  const { db, executor, liveBuffer, registry } = deps
  const buffered: ExecutorNotice[] = []
  let following = false
  let lastSent = after
  // Set from the run row, before the replay sends the first step.start.
  let agentId = ""
  // The blocks that the client knows as ended. A delta of such a block is
  // late, and its text is already in the step.end event.
  const ended = new Set<number>()

  // What the current definition of the tool adds to a frame: the format of
  // a tool step, and the time limit of a call.
  function withFormat(
    event: StoredEvent,
  ): StoredEvent | ApiStepStart | ApiToolInput {
    const agent = registry.getAgent(agentId)
    if (event.type === "step.start" && event.kind === "tool") {
      return { ...event, output: toolOutputFormat(agent, event.toolName) }
    }
    if (event.type === "tool.input") {
      const limitSec = toolLimitSec(agent, event.toolName, event.input)
      return limitSec === undefined ? event : { ...event, limitSec }
    }
    return event
  }

  // `loggedAt`: the time that the log took a stored event. The notice of a
  // live event carries it. The time of the send is only a fallback.
  function sendEvent(event: PlatformEvent, loggedAt?: Date): void {
    if ("seq" in event) {
      if (event.seq <= lastSent) return
      lastSent = event.seq
      if (event.type === "step.end") ended.add(event.step)
      const logged: ApiLogged = {
        loggedAt: (loggedAt ?? new Date()).getTime(),
      }
      const data = { ...withFormat(event), ...logged }
      stream.send({ event: event.type, data, id: event.seq })
    } else if (ended.has(event.step)) {
      return
    } else if (event.type === "tool.output") {
      const data: ApiToolOutput = {
        type: event.type,
        step: event.step,
        toolUseId: event.toolUseId,
        text: event.text,
        ...(event.cut ? { cut: true as const } : {}),
      }
      stream.send({ event: event.type, data })
    } else {
      const data: ApiRunDelta = {
        type: event.type,
        step: event.step,
        text: event.text,
      }
      stream.send({ event: event.type, data })
    }
  }

  function end(state: EndState): void {
    const data: ApiRunEnd = { type: "end", state }
    stream.send({ event: "end", data })
    stream.close()
  }

  function handle(notice: ExecutorNotice): void {
    if (notice.type === "event") {
      if (notice.runId === runId) sendEvent(notice.event, notice.at)
    } else if (notice.type === "state" && notice.run.id === runId) {
      const state = endState(notice.run.state)
      if (state !== null) end(state)
    }
  }

  // All runs, filtered here: the listener also hears the state changes,
  // which the per-run listener does not.
  const stop = executor.subscribeAll((notice) => {
    if (following) handle(notice)
    else buffered.push(notice)
  })
  stream.onClose(stop)
  // The state is read below, after the subscribe: a run that ends between
  // the route's 404 check and the subscribe still ends this stream, because
  // finalAtStart sees it. A row passed in from the route would miss that.
  // Read now, in the same turn as the subscribe: no notice can come between.
  const open: OpenBlock | null = liveBuffer.block(runId)
  const outputs: OpenToolOutput[] = liveBuffer.toolOutputs(runId)

  const clock: ApiClock = { type: "clock", now: Date.now() }
  stream.send({ event: clock.type, data: clock })

  return (async () => {
    const run = await getRun(db, runId)
    if (run === null) return stream.close()
    agentId = run.agentId
    // A final state here means the log is complete when it is read below.
    const finalAtStart = endState(run.state)

    for (;;) {
      const page = await readEventLog(db, runId, {
        afterSeq: lastSent,
        limit: replayPage,
      })
      for (const { event, at } of page) sendEvent(event, at)
      if (page.length < replayPage) break
    }

    // The block of a client that connects in the middle of it. The replay
    // may have ended the block, and then its text is in the step.end event.
    if (open !== null && !ended.has(open.step)) {
      const data: ApiRunDelta = {
        type: open.kind === "text" ? "text.delta" : "thinking.delta",
        step: open.step,
        text: open.text,
        snapshot: true,
      }
      stream.send({ event: data.type, data })
    }
    // The output so far of each tool call that runs now, for the same reason.
    for (const output of outputs) {
      if (ended.has(output.step)) continue
      const data: ApiToolOutput = {
        type: "tool.output",
        step: output.step,
        toolUseId: output.toolUseId,
        text: output.text,
        snapshot: true,
        ...(output.cut ? { cut: true as const } : {}),
      }
      stream.send({ event: data.type, data })
    }

    // No await between the drain and the switch, so nothing slips in.
    following = true
    for (const notice of buffered.splice(0)) handle(notice)
    if (finalAtStart !== null) end(finalAtStart)
  })()
}

function streamLive(
  deps: EventRouteDeps,
  threadOf: ThreadOf,
  stream: SseStream,
): Promise<void> {
  const { db, executor, liveBuffer } = deps
  const buffered: ExecutorNotice[] = []
  let following = false
  // A run frame waits for the thread of its run. Each frame waits for the
  // frame before it, so the client gets them in the order of the notices.
  let last: Promise<void> = Promise.resolve()

  function send(frame: ApiLiveFrame | Promise<ApiLiveFrame>): void {
    last = last
      .then(async () => {
        const ready = await frame
        stream.send({ event: ready.type, data: ready })
      })
      .catch(logError("live"))
  }

  // A buffered change can be older than the snapshot. The buffer holds the
  // changes in order up to the newest, so the client ends on the newest.
  function handle(notice: ExecutorNotice): void {
    if (notice.type === "state") {
      const run = toApiLiveRun(notice.run, liveBuffer, threadOf)
      send(run.then((ready) => ({ type: "run", run: ready })))
    } else if (notice.type === "workspace") {
      send({
        type: "workspace",
        runId: notice.runId,
        agentId: notice.agentId,
      })
    } else if (
      notice.type === "event" &&
      notice.event.type === "step.start" &&
      // A step of a subagent is not the step of the run, as in the buffer.
      notice.event.parentToolUseId === undefined
    ) {
      send({ type: "step", runId: notice.runId, step: notice.event.step })
    }
  }

  stream.onClose(
    executor.subscribeAll((notice) => {
      if (following) handle(notice)
      else buffered.push(notice)
    }),
  )
  // The snapshot is the first frame, so a ticket change waits for it. One
  // frame per kind is enough: the client reads all the tickets again.
  const ticketsBuffered = new Set<TicketChangeKind>()
  stream.onClose(
    subscribeTicketChanges((change) => {
      if (following) send({ type: "tickets", change })
      else ticketsBuffered.add(change)
    }),
  )

  return (async () => {
    const runs = await listLiveRuns(db)
    send({
      type: "snapshot",
      runs: await Promise.all(
        runs.map((run) => toApiLiveRun(run, liveBuffer, threadOf)),
      ),
    })
    following = true
    for (const notice of buffered.splice(0)) handle(notice)
    for (const change of ticketsBuffered) send({ type: "tickets", change })
    ticketsBuffered.clear()
  })()
}

export function eventRoutes(deps: EventRouteDeps): Route[] {
  const threadOf = createThreadOf(deps.db)
  const options = (what: string) => ({
    keepaliveMs: deps.keepaliveMs,
    onError: logError(what),
  })
  return [
    {
      method: "GET",
      path: "/api/runs/:id/events",
      handler: async (context) => {
        const id = context.params.id ?? ""
        const found = uuidPattern.test(id) ? await getRun(deps.db, id) : null
        // Before the stream starts, so the client gets a JSON error.
        if (found === null) {
          throw new HttpError(404, "not_found", `No run with id "${id}".`)
        }
        const after = lastEventId(context)
        return sseResponse(context, options("run"), (stream) =>
          streamRun(deps, id, after, stream),
        )
      },
    },
    {
      method: "GET",
      path: "/api/events",
      handler: (context) =>
        sseResponse(context, options("live"), (stream) =>
          streamLive(deps, threadOf, stream),
        ),
    },
  ]
}
