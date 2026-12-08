// Server-sent events on top of a streaming Response (spec 5.4). A route
// passes `open`, which writes frames to the stream. The stream owns the
// keepalive and the clean-up: each callback that `open` registers with
// `onClose` runs one time, whether the client went away, the route closed
// the stream or `open` failed.

import type { RouteContext } from "./router"

export type SseFrame = {
  /** The `event:` name. */
  event: string
  /** Sent as one JSON line. */
  data: unknown
  /** The `id:` line. The client sends the last one back as Last-Event-ID. */
  id?: number
}

export type SseStream = {
  send(frame: SseFrame): void
  /** Runs `callback` when the stream closes, or now if it is closed. */
  onClose(callback: () => void): void
  /** Ends the stream. The client sees the end of the body. */
  close(): void
  readonly closed: boolean
}

export function formatFrame(frame: SseFrame): string {
  const lines: string[] = []
  if (frame.id !== undefined) lines.push(`id: ${frame.id}`)
  lines.push(`event: ${frame.event}`)
  // JSON.stringify never writes a raw newline, so one data line is enough.
  lines.push(`data: ${JSON.stringify(frame.data)}`)
  return `${lines.join("\n")}\n\n`
}

export type SseOptions = {
  keepaliveMs: number
  /** Called when `open` throws. The stream closes after it. */
  onError?: (error: unknown) => void
}

export function sseResponse(
  context: RouteContext,
  options: SseOptions,
  open: (stream: SseStream) => Promise<void>,
): Response {
  // The server closes a connection that sends nothing for its idle timeout.
  // A stream is quiet between events, so this request gets no timeout.
  context.server.timeout(context.request, 0)

  const encoder = new TextEncoder()
  const closers: (() => void)[] = []
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  let keepalive: ReturnType<typeof setInterval> | undefined
  let closed = false

  function write(text: string): void {
    if (closed) return
    try {
      controller?.enqueue(encoder.encode(text))
    } catch {
      // The body is gone: the client left. Clean up.
      finish()
    }
  }

  function finish(): void {
    if (closed) return
    closed = true
    clearInterval(keepalive)
    for (const callback of closers.splice(0)) {
      try {
        callback()
      } catch (error) {
        console.error("An SSE clean-up failed:", error)
      }
    }
    try {
      controller?.close()
    } catch {
      // Already closed by the cancel of the client.
    }
  }

  const stream: SseStream = {
    send: (frame) => write(formatFrame(frame)),
    onClose(callback) {
      if (closed) callback()
      else closers.push(callback)
    },
    close: finish,
    get closed() {
      return closed
    },
  }

  const body = new ReadableStream<Uint8Array>({
    start(created) {
      controller = created
      // The first bytes send the headers, so the client sees the stream open
      // also when the run has nothing to send yet.
      write(": open\n\n")
      keepalive = setInterval(
        () => write(": keepalive\n\n"),
        options.keepaliveMs,
      )
      context.request.signal.addEventListener("abort", finish, { once: true })
      open(stream).catch((error: unknown) => {
        options.onError?.(error)
        finish()
      })
    },
    cancel: finish,
  })

  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      // A reverse proxy must not hold the frames back.
      "X-Accel-Buffering": "no",
    },
  })
}
