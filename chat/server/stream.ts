// The event stream of one session (spec 5.4). It sends the clock and the
// state of the session, replays the stored events after the seq that the
// client saw last, then sends one snapshot of what is open, then `live`,
// then follows the session live until it ends. The frame id is the seq, so
// a client that connects again sends it back as Last-Event-ID. The `id:`
// line is the cursor of the session seam (chat/protocol/session.ts).
//
// The app keeps its own storage. It gives the stream an EventLog: three
// functions over its log and its live notices.

import type {
  ApiClock,
  ApiCommandDelta,
  ApiLive,
  ApiLogged,
  ApiReset,
  ApiRunDelta,
  ApiRunEnd,
  ApiSession,
  ApiSnapshot,
  ApiToolOutput,
  OpenState,
  SessionInfo,
} from "../protocol"
import type { PlatformEvent, StoredEvent } from "../protocol"
import type { SseStream } from "./sse"

/** How a session ended. A session that runs or waits has no end state. */
export type EndState = ApiRunEnd["state"]

/** A stored event and the time that the log took it. */
export type LoggedEvent = { event: StoredEvent; at: Date }

/**
 * A live notice of the session. `at`: the time that the log took a stored
 * event, so a live client gets the same time as a replay. An event with no
 * seq has none. `session`: the state of the session changed.
 */
export type LogNotice =
  | { type: "event"; event: PlatformEvent; at?: Date }
  | { type: "session"; session: SessionInfo }
  | { type: "end"; state: EndState }

export type { OpenBlock, OpenState, OpenToolOutput } from "../protocol"

export type Replay = {
  /**
   * The end state of the session, read before the events. An end state
   * here means the events below are the whole log.
   */
  end: EndState | null
  /** The stored events after the seq, in seq order. */
  events: AsyncIterable<LoggedEvent>
  /**
   * The state of the session, read with the end state. A log with none
   * sends no `session` frame.
   */
  session?: SessionInfo
  /**
   * True when the log no longer holds the seq of the client: the history
   * changed below it. The stream sends `reset` and closes, and the client
   * starts again from 0.
   */
  reset?: true
}

/**
 * The log of one session, as the app stores it. The stream calls `follow`,
 * then `open` in the same turn, then `replay`. What the replay misses, the
 * listener heard, and the stream sends each seq one time.
 */
export type EventLog = {
  /** Calls `listener` with each notice from now on. Returns the stop. */
  follow(listener: (notice: LogNotice) => void): () => void
  /** The open block and the output of each running tool call, now. */
  open(): OpenState
  /** Null when the session does not exist. */
  replay(afterSeq: number): Promise<Replay | null>
}

export type SessionStreamOptions = {
  /** The seq that the client saw last. 0 for a new client. */
  after: number
  /** Adds the fields of the app to a stored event before it goes out. */
  decorate?: (event: StoredEvent) => StoredEvent
}

/**
 * The Last-Event-ID of a request: the header (a browser sets it when it
 * connects again), else the `lastEventId` query parameter (for a client that
 * cannot set a header). 0 when the request has none. Null when the value is
 * not the whole number of an event.
 */
export function lastEventId(request: Request): number | null {
  const raw =
    request.headers.get("Last-Event-ID") ??
    new URL(request.url).searchParams.get("lastEventId")
  if (raw === null || raw === "") return 0
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return null
  return Number(raw)
}

/** Writes the stream of a session that `openSession` found. */
export type SessionWriter = (stream: SseStream) => Promise<void>

/**
 * Opens the stream of one session. It subscribes and buffers, then reads the
 * stored state. The writer sends that state, then the buffer, and follows.
 * What the read missed is in the buffer, and what both have is sent one
 * time.
 *
 * The read of the state comes before the response starts. So a session that
 * does not exist gives null, and the app answers 404. A read that fails
 * throws, and the app answers an error status. After the start, a failure
 * closes the body before an `end` frame, and the client tries again.
 *
 * The caller passes the writer to `sseResponse` at once. Until then, the log
 * buffers its notices.
 */
export async function openSession(
  log: EventLog,
  options: SessionStreamOptions,
): Promise<SessionWriter | null> {
  const buffered: LogNotice[] = []
  let deliver: ((notice: LogNotice) => void) | null = null
  const stop = log.follow((notice) => {
    if (deliver === null) buffered.push(notice)
    else deliver(notice)
  })
  // Read now, in the same turn as the subscribe: no notice can come between.
  const open = log.open()
  let replay: Replay | null
  try {
    // The end state is read after the subscribe: a session that ends
    // between a check of the route and the subscribe still ends this stream.
    replay = await log.replay(options.after)
  } catch (error) {
    stop()
    throw error
  }
  if (replay === null) {
    stop()
    return null
  }
  const found = replay
  return (stream) => {
    stream.onClose(stop)
    if (stream.closed) return Promise.resolve()
    return writeSession(stream, options, found, open, buffered, (handle) => {
      deliver = handle
    })
  }
}

function writeSession(
  stream: SseStream,
  options: SessionStreamOptions,
  replay: Replay,
  { block, toolOutputs }: OpenState,
  buffered: LogNotice[],
  follow: (handle: (notice: LogNotice) => void) => void,
): Promise<void> {
  const decorate = options.decorate ?? ((event: StoredEvent) => event)
  let lastSent = options.after
  // The blocks that the client knows as ended. A delta of such a block is
  // late, and its text is already in the step.end event.
  const ended = new Set<number>()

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
      const data = { ...decorate(event), ...logged }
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
    } else if (event.type === "command.delta") {
      const data: ApiCommandDelta = {
        type: event.type,
        step: event.step,
        toolUseId: event.toolUseId,
        at: event.at,
        text: event.text,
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

  function sendSession(session: SessionInfo): void {
    const data: ApiSession = { type: "session", ...session }
    stream.send({ event: data.type, data })
  }

  function handle(notice: LogNotice): void {
    if (notice.type === "event") sendEvent(notice.event, notice.at)
    else if (notice.type === "session") sendSession(notice.session)
    else end(notice.state)
  }

  const clock: ApiClock = { type: "clock", now: Date.now() }
  stream.send({ event: clock.type, data: clock })

  return (async () => {
    if (replay.reset) {
      const data: ApiReset = { type: "reset" }
      stream.send({ event: data.type, data })
      return stream.close()
    }
    if (replay.session !== undefined) sendSession(replay.session)
    for await (const { event, at } of replay.events) sendEvent(event, at)

    // What is open for a client that connects in the middle of it, as one
    // frame. The replay may have ended a block or a call, and then its text
    // is in the stored events.
    const open: OpenState = {
      block: block !== null && !ended.has(block.step) ? block : null,
      toolOutputs: toolOutputs.filter((output) => !ended.has(output.step)),
    }
    if (open.block !== null || open.toolOutputs.length > 0) {
      const data: ApiSnapshot = { type: "snapshot", open }
      stream.send({ event: data.type, data })
    }
    const live: ApiLive = { type: "live" }
    stream.send({ event: live.type, data: live })

    // No await between the drain and the switch, so nothing slips in. The
    // replay read the state of the session after the subscribe, so only the
    // newest buffered state can be newer than it.
    follow(handle)
    const notices = buffered.splice(0)
    const lastSession = notices.findLast((notice) => notice.type === "session")
    for (const notice of notices) {
      if (notice.type !== "session" || notice === lastSession) handle(notice)
    }
    if (replay.end !== null) end(replay.end)
  })()
}
