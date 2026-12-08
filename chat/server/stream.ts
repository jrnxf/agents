// The event stream of one session (spec 5.4). It replays the stored events
// after the seq that the client saw last, then sends the text of the open
// block, then follows the session live until it ends. The frame id is the
// seq, so a client that connects again sends it back as Last-Event-ID.
//
// The app keeps its own storage. It gives the stream an EventLog: three
// functions over its log and its live notices.

import type {
  ApiClock,
  ApiLogged,
  ApiRunDelta,
  ApiRunEnd,
  ApiToolOutput,
} from "../../platform/http/api-types"
import type { PlatformEvent, StoredEvent } from "../../platform/runtime/events"
import type { SseStream } from "./sse"

/** How a session ended. A session that runs or waits has no end state. */
export type EndState = ApiRunEnd["state"]

/** A stored event and the time that the log took it. */
export type LoggedEvent = { event: StoredEvent; at: Date }

/**
 * A live notice of the session. `at`: the time that the log took a stored
 * event, so a live client gets the same time as a replay. An event with no
 * seq has none.
 */
export type LogNotice =
  | { type: "event"; event: PlatformEvent; at?: Date }
  | { type: "end"; state: EndState }

/** The block of text or thinking that is open now. */
export type OpenBlock = {
  step: number
  kind: "text" | "thinking"
  /** The text from the start of the block to now. */
  text: string
}

/** The output so far of a tool call that runs now. */
export type OpenToolOutput = {
  step: number
  toolUseId: string
  text: string
  /** True when the start of the output is gone. */
  cut: boolean
}

export type OpenState = {
  block: OpenBlock | null
  /** In step order. */
  toolOutputs: OpenToolOutput[]
}

export type Replay = {
  /**
   * The end state of the session, read before the events. An end state
   * here means the events below are the whole log.
   */
  end: EndState | null
  /** The stored events after the seq, in seq order. */
  events: AsyncIterable<LoggedEvent>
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

// The stream reads in this order: subscribe and buffer, then read the
// stored state, then send it, then send the buffer and follow. What the read
// missed is in the buffer, and what both have is sent one time.
export function streamSession(
  log: EventLog,
  options: SessionStreamOptions,
  stream: SseStream,
): Promise<void> {
  const decorate = options.decorate ?? ((event: StoredEvent) => event)
  const buffered: LogNotice[] = []
  let following = false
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

  function handle(notice: LogNotice): void {
    if (notice.type === "event") sendEvent(notice.event, notice.at)
    else end(notice.state)
  }

  stream.onClose(
    log.follow((notice) => {
      if (following) handle(notice)
      else buffered.push(notice)
    }),
  )
  // Read now, in the same turn as the subscribe: no notice can come between.
  const { block, toolOutputs } = log.open()

  const clock: ApiClock = { type: "clock", now: Date.now() }
  stream.send({ event: clock.type, data: clock })

  return (async () => {
    // The end state is read after the subscribe: a session that ends between
    // a check of the route and the subscribe still ends this stream.
    const replay = await log.replay(lastSent)
    if (replay === null) return stream.close()
    for await (const { event, at } of replay.events) sendEvent(event, at)

    // The block of a client that connects in the middle of it. The replay
    // may have ended the block, and then its text is in the step.end event.
    if (block !== null && !ended.has(block.step)) {
      const data: ApiRunDelta = {
        type: block.kind === "text" ? "text.delta" : "thinking.delta",
        step: block.step,
        text: block.text,
        snapshot: true,
      }
      stream.send({ event: data.type, data })
    }
    // The output so far of each tool call that runs now, for the same reason.
    for (const output of toolOutputs) {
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
    if (replay.end !== null) end(replay.end)
  })()
}
