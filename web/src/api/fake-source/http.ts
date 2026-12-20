// The HTTP side of the fake thread source: the module contract, the error
// answer and the SSE answer, in the shapes of `runner/server/server.ts`.
import type { FakeStore } from "./store"

/**
 * One path family of the fake source. `handle` answers a request of its
 * family, or returns null for a path it does not serve. The source checks
 * the protocol version first, as the runner does, except for `/v1/info`.
 * A new family is one module plus one line in `./index.ts`.
 */
export type FakeModule = {
  name: string
  handle(
    request: Request,
    url: URL,
    store: FakeStore,
  ): Response | Promise<Response> | null
}

/** An error answer: `{code, message}`. */
export function problem(
  status: number,
  code: string,
  message: string,
): Response {
  return Response.json({ code, message }, { status })
}

/** One SSE message. */
export function sse(name: string, data: unknown, id?: string): string {
  const line = id === undefined ? "" : `id: ${id}\n`
  return `event: ${name}\n${line}data: ${JSON.stringify(data)}\n\n`
}

/** The cursor of a stream: `after=`, else the `Last-Event-ID` header. */
export function cursorOf(request: Request, url: URL): string | null {
  return url.searchParams.get("after") ?? request.headers.get("last-event-id")
}

/**
 * An SSE answer: the `first` messages, then each message that `listen`
 * gives, until the reader leaves. `listen` returns its stop.
 */
export function stream(
  request: Request,
  first: readonly string[],
  listen: (send: (message: string) => void) => () => void,
): Response {
  const encoder = new TextEncoder()
  let stop: (() => void) | null = null
  const close = () => {
    stop?.()
    stop = null
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const message of first) controller.enqueue(encoder.encode(message))
      stop = listen((message) => {
        try {
          controller.enqueue(encoder.encode(message))
        } catch {
          // The reader left between two messages.
          close()
        }
      })
      request.signal.addEventListener(
        "abort",
        () => {
          close()
          try {
            controller.close()
          } catch {
            // The stream has closed already.
          }
        },
        { once: true },
      )
    },
    cancel: close,
  })
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
    },
  })
}
