// The source of the event stream of one thread (runner issue 06, item 4):
// the entries after a cursor, then the live frames. The server on the Unix
// socket (runner/server) serves it.
//
// The store is synchronous and the host shows an entry to its readers in
// the same task as its commit. So a reader that subscribes and reads the
// store in one task sees each entry one time, with no gap.
import type {
  DeltaEvent,
  Entry,
  LogCursor,
  OpenState,
  ThreadState,
} from "@jrnxf/agents/chat/protocol"

import type { Store } from "../store/store"
import type { HostFrame, ThreadHost } from "./host"

export type StreamFrame =
  /** The cursor is from another log: the reader starts from the beginning. */
  | { type: "reset" }
  | { type: "entry"; entry: Entry; cursor: LogCursor }
  | { type: "state"; state: ThreadState }
  | { type: "delta"; turn: string; delta: DeltaEvent }
  /**
   * What is open after the replay, for a reader that joins in the middle of
   * a step (protocol 5.4). It replaces the partial text and output.
   */
  | { type: "snapshot"; open: OpenState }
  /** The replay is complete: each frame after it is live. */
  | { type: "live" }
  /** The owner deleted the thread. The stream ends. */
  | { type: "gone" }

export type Follow = {
  frames: AsyncIterable<StreamFrame>
  /** Ends the stream and lets go of the host. */
  close(): void
}

/**
 * The stream of a thread: the state, the entries after the cursor (or the
 * whole log with no cursor), what is open when a step streams, the live
 * mark, then each live frame. Null for a thread that the store does not
 * hold.
 */
export function follow(input: {
  store: Store
  host: ThreadHost
  cursor: LogCursor | null
}): Follow | null {
  const { store, host, cursor } = input
  const pending: StreamFrame[] = []
  let wake: (() => void) | null = null
  let done = false

  function push(frame: StreamFrame) {
    if (done) return
    pending.push(frame)
    if (frame.type === "gone") done = true
    wake?.()
  }

  const log = store.log(host.thread)
  if (log === null) return null
  const id = log.id
  let last = 0
  const replay = cursor === null ? null : store.readAfter(host.thread, cursor)
  const start: StreamFrame[] = []
  let entries: Entry[]
  if (replay === null || replay.kind === "reset") {
    if (replay?.kind === "reset") start.push({ type: "reset" })
    entries = log.entries
  } else {
    entries = replay.entries
    last = cursor?.seq ?? 0
  }
  start.push({ type: "state", state: host.state() })
  for (const entry of entries) {
    start.push({ type: "entry", entry, cursor: { log: id, seq: entry.seq } })
    last = entry.seq
  }
  // Read in the same task as the log and the subscribe, so the next delta
  // goes on from this text.
  const open = host.open()
  if (open !== null) start.push({ type: "snapshot", open })
  start.push({ type: "live" })
  for (const frame of start) push(frame)

  const unsubscribe = host.subscribe((frame: HostFrame) => {
    if (frame.type !== "entry") {
      push(frame)
      return
    }
    if (frame.entry.seq <= last) return
    last = frame.entry.seq
    push({
      type: "entry",
      entry: frame.entry,
      cursor: { log: id, seq: frame.entry.seq },
    })
  })

  function close() {
    done = true
    unsubscribe()
    wake?.()
  }

  async function* frames(): AsyncGenerator<StreamFrame> {
    try {
      while (true) {
        const frame = pending.shift()
        if (frame !== undefined) {
          yield frame
          continue
        }
        if (done) return
        await new Promise<void>((resolve) => {
          wake = resolve
        })
        wake = null
      }
    } finally {
      close()
    }
  }

  return { frames: frames(), close }
}
