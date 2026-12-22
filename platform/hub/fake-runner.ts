// A fake runner that speaks the line of the hub (hub copy issue 03, item 12).
// It opens the WebSocket with a runner credential, as the line client of the
// runner will (hub copy issue 04), and follows the copy rules: after
// `welcome` it sends its `index`, and it answers each `want` and `ack` with
// the next batch of the log (`nextBatch`). A test can also send any frame or
// any text by hand.

import {
  type HubFrame,
  hubFrameSchema,
  type Log,
  nextBatch,
  type ThreadSummary,
} from "@jrnxf/agents/chat/protocol"

/** One thread of the fake runner: its log and its summary. */
export type FakeThread = { log: Log; summary: ThreadSummary }

export type FakeLineOptions = {
  /** The `Authorization` header of the upgrade. */
  authorization: string
  /**
   * The `hello` to send on open. Null sends nothing: the test sends its own
   * first frame.
   */
  hello: Record<string, unknown> | null
  /** The threads to copy. With none, the runner sends no `index`. */
  threads?: readonly FakeThread[]
}

export type FakeLineRunner = {
  /** Each frame from the hub, in order. */
  readonly received: readonly HubFrame[]
  /** Resolves with the close of the line. */
  readonly closed: Promise<{ code: number; reason: string }>
  /** Sends one frame as JSON. */
  send(frame: unknown): void
  /** Sends one text message as it is. */
  sendText(text: string): void
  /** Waits for the first frame from the hub that fits. */
  next<T extends HubFrame["type"]>(
    type: T,
    fits?: (frame: Extract<HubFrame, { type: T }>) => boolean,
  ): Promise<Extract<HubFrame, { type: T }>>
  close(): void
}

/**
 * Opens a line to `url` (a `ws://` URL of the line path). Resolves when the
 * socket is open, or rejects when the hub refuses the upgrade.
 */
export async function connectFakeRunner(
  url: string,
  options: FakeLineOptions,
): Promise<FakeLineRunner> {
  const socket = new WebSocket(url, {
    headers: { Authorization: options.authorization },
  })
  const received: HubFrame[] = []
  const waits = new Set<() => void>()
  const threads = new Map(
    (options.threads ?? []).map((thread) => [thread.summary.id, thread]),
  )
  const { promise: closed, resolve: closedResolve } = Promise.withResolvers<{
    code: number
    reason: string
  }>()

  const send = (frame: unknown) => socket.send(JSON.stringify(frame))
  const batch = (thread: string, after: number) => {
    const held = threads.get(thread)
    const next = held === undefined ? null : nextBatch(thread, held.log, after)
    if (next !== null) send(next)
  }

  socket.addEventListener("message", (event) => {
    const frame = hubFrameSchema.parse(JSON.parse(String(event.data)))
    received.push(frame)
    switch (frame.type) {
      case "welcome":
        if (threads.size > 0) {
          send({
            type: "index",
            threads: [...threads.values()].map(({ log, summary }) => ({
              thread: summary.id,
              log: log.id,
              seq: log.entries.at(-1)?.seq ?? 0,
              summary,
            })),
          })
        }
        break
      case "want":
        batch(frame.thread, frame.seq)
        break
      case "ack":
        batch(frame.thread, frame.seq)
        break
      case "ping":
        send({ type: "pong" })
        break
      default:
        break
    }
    for (const wake of waits) wake()
  })
  socket.addEventListener("close", (event) => {
    closedResolve({ code: event.code, reason: event.reason })
    for (const wake of waits) wake()
  })

  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true })
    socket.addEventListener(
      "error",
      () => reject(new Error("The hub refused the line.")),
      { once: true },
    )
  })
  if (options.hello !== null) send(options.hello)

  return {
    received,
    closed,
    send,
    sendText: (text) => socket.send(text),
    next(type, fits) {
      type Wanted = Extract<HubFrame, { type: typeof type }>
      const find = () =>
        received.find(
          (frame): frame is Wanted =>
            frame.type === type && (fits?.(frame as Wanted) ?? true),
        )
      return new Promise((resolve, reject) => {
        const wake = () => {
          const found = find()
          if (found !== undefined) {
            waits.delete(wake)
            resolve(found)
          } else if (socket.readyState === WebSocket.CLOSED) {
            waits.delete(wake)
            reject(new Error(`The line closed before a ${type} frame.`))
          }
        }
        waits.add(wake)
        wake()
      })
    },
    close: () => socket.close(),
  }
}
