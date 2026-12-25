// The read loop of the live runs stream (`/api/events`): a `fetch` and its
// SSE body, as the thread list reads its streams. A body that ends or fails
// is read again after a wait that doubles from 1s up to 15s. The wait starts
// at 1s again once a request gives a message, so after a body that ends at
// once the wait still doubles. The stream sends no cursor: each new
// request starts with a snapshot.
import {
  sseMessages,
  type Connection,
  type Fetch,
} from "@jrnxf/agents/chat/client"

const firstRetryMs = 1000
const maxRetryMs = 15_000

/** Waits `ms`, or less when `signal` aborts. */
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
 * Follows the stream at `url` until the cleanup runs or `onFrame` gives
 * "stop". Gives the cleanup.
 */
export function followLive(options: {
  fetch: Fetch
  url: string
  onFrame: (name: string, event: { data: string }) => "continue" | "stop"
  onConnection: (connection: Connection) => void
}): () => void {
  const { fetch, url, onFrame, onConnection } = options
  const controller = new AbortController()
  const { signal } = controller

  async function run(): Promise<void> {
    let delay = firstRetryMs
    while (!signal.aborted) {
      try {
        const response = await fetch(url, {
          headers: { accept: "text/event-stream" },
          cache: "no-store",
          signal,
        })
        if (response.ok && response.body !== null) {
          onConnection("open")
          for await (const message of sseMessages(response.body)) {
            if (signal.aborted) return
            delay = firstRetryMs
            if (onFrame(message.event, { data: message.data }) === "stop") {
              controller.abort()
              onConnection("closed")
              return
            }
          }
        } else {
          await response.body?.cancel().catch(() => undefined)
        }
      } catch {
        // A network error or a cut body: the next try reads it again.
      }
      if (signal.aborted) return
      onConnection("connecting")
      await wait(delay, signal)
      delay = Math.min(delay * 2, maxRetryMs)
    }
  }

  void run()
  return () => controller.abort()
}
