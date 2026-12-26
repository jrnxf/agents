// The in-process bus of the hub (hub copy spec 5.7), and the pull streams of
// the copy routes. A write of the copy store wakes the streams that read the
// copy: the list streams on each write, and the streams of one thread on a
// write of that thread.
//
// A wake carries no data. A woken stream reads the copy again from its own
// cursor, one page at a time, so the bus never holds a frame for a reader.
//
// A slow reader holds a bound of memory, never more:
// - The body of each copy stream is a pull stream. Bun pulls the next text
//   only when the socket of the reader takes the text before, and the
//   stream reads the next page of the copy only on that pull. A reader that
//   stops reading stops the reads of the copy, with one page held.
// - A wake while the stream waits for a pull only sets a flag. Many wakes
//   are one read.
// - The live frames of a watched thread (deltas and snapshots, which the
//   hub stores nowhere) wait in a queue of each stream, of at most
//   `LIVE_QUEUE_MAX_BYTES`. A push past the bound closes the stream at
//   once, with no wait for a pull: the stream lets go of its watch, so a
//   reader that never reads again does not keep the live text of the
//   runner on. The reader sees the end of the body after the texts that
//   its socket holds, and reads again from its last cursor.

import {
  CLOSED_IDLE_SECONDS,
  type IdleTimeoutServer,
} from "@jrnxf/tiller/chat/server"

import {
  createStreamEncoder,
  pickEncoding,
  type StreamEncoder,
} from "../http/compress"

export type CopyBus = {
  /**
   * A write changed the copy of `thread`, its row in the list or both. It
   * wakes each list stream and each stream of the thread.
   */
  publish(thread: string): void
  /** Calls `wake` after each write. The answer removes it. */
  onList(wake: () => void): () => void
  /**
   * The line of `runner` opened or closed (hub copy issue 13). It writes no
   * copy and takes no `change`: each list stream sends the rows of that
   * runner again, with the new `owner.open`.
   */
  publishLine(runner: string): void
  /** Calls `listener` with the runner of each line that opened or closed. */
  onLine(listener: (runner: string) => void): () => void
  /** Calls `wake` after each write of `thread`. The answer removes it. */
  onThread(thread: string, wake: () => void): () => void
  /**
   * Calls `listener` with the thread of each write, as the push of runner
   * threads needs it (spec 5.11). The answer removes it.
   */
  onWrite(listener: (thread: string) => void): () => void
}

export function createCopyBus(
  log: (message: string) => void = (message) => console.warn(message),
): CopyBus {
  const list = new Set<() => void>()
  const threads = new Map<string, Set<() => void>>()
  const writes = new Set<(thread: string) => void>()
  const lines = new Set<(runner: string) => void>()

  function call(wakes: Iterable<() => void>): void {
    for (const wake of wakes) {
      try {
        wake()
      } catch (error) {
        log(`bus: a wake failed: ${String(error)}`)
      }
    }
  }

  return {
    publish(thread) {
      // A copy, so a wake that removes its listener does not skip the next.
      call([...list])
      call([...(threads.get(thread) ?? [])])
      call([...writes].map((listener) => () => listener(thread)))
    },
    onList(wake) {
      list.add(wake)
      return () => {
        list.delete(wake)
      }
    },
    publishLine(runner) {
      call([...lines].map((listener) => () => listener(runner)))
    },
    onLine(listener) {
      lines.add(listener)
      return () => {
        lines.delete(listener)
      }
    },
    onThread(thread, wake) {
      let set = threads.get(thread)
      if (set === undefined) {
        set = new Set()
        threads.set(thread, set)
      }
      const listeners = set
      listeners.add(wake)
      return () => {
        listeners.delete(wake)
        if (listeners.size === 0 && threads.get(thread) === listeners) {
          threads.delete(thread)
        }
      }
    },
    onWrite(listener) {
      writes.add(listener)
      return () => {
        writes.delete(listener)
      }
    },
  }
}

/**
 * A wake that a stream waits for. Many calls of `wake` before the next wait
 * are one wake.
 */
export type Wake = {
  wake(): void
  /**
   * Resolves with true after a wake, at once when one came since the last
   * wait, or with false after `ms` or at the abort.
   */
  wait(ms: number, signal: AbortSignal): Promise<boolean>
}

export function createWake(): Wake {
  let woken = false
  let resolve: ((woken: boolean) => void) | null = null
  return {
    wake() {
      woken = true
      resolve?.(true)
    },
    async wait(ms, signal) {
      if (woken || signal.aborted) {
        const was = woken
        woken = false
        return was
      }
      const result = await new Promise<boolean>((done) => {
        const timer = setTimeout(() => finish(false), ms)
        const abort = () => finish(false)
        function finish(value: boolean) {
          clearTimeout(timer)
          signal.removeEventListener("abort", abort)
          resolve = null
          done(value)
        }
        resolve = finish
        signal.addEventListener("abort", abort, { once: true })
      })
      woken = false
      return result
    },
  }
}

/** The most bytes of live frames that wait for one reader. */
export const LIVE_QUEUE_MAX_BYTES = 4 * 1024 * 1024

/**
 * The live frames of one stream, as SSE text. A push past the byte bound
 * gives false: the stream then ends.
 */
export type LiveQueue = {
  push(text: string): boolean
  /** Takes each frame, in order. */
  take(): string[]
  readonly size: number
}

export function createLiveQueue(maxBytes = LIVE_QUEUE_MAX_BYTES): LiveQueue {
  let frames: string[] = []
  let bytes = 0
  return {
    push(text) {
      // UTF-16 code units: at least a third of the UTF-8 bytes, and a bound
      // all the same.
      bytes += text.length
      if (bytes > maxBytes) return false
      frames.push(text)
      return true
    },
    take() {
      const taken = frames
      frames = []
      bytes = 0
      return taken
    },
    get size() {
      return frames.length
    },
  }
}

/** One SSE message, with its cursor as `id` when it has one. */
export function sseText(name: string, data: unknown, id?: string): string {
  const line = id === undefined ? "" : `id: ${id}\n`
  return `event: ${name}\n${line}data: ${JSON.stringify(data)}\n\n`
}

export const KEEPALIVE_TEXT = ": keepalive\n\n"

/**
 * The idle timeout of the socket of a live stream, in seconds: a write
 * deadline. A write starts the timer again, so the keepalive of each 15s
 * keeps a good stream open. A reader whose socket takes no bytes for this
 * long loses its stream, as nginx `send_timeout` does.
 */
export const LIVE_IDLE_SECONDS = 60

/**
 * The most text that one pull compresses before it hands its bytes to the
 * socket. A page of the list stream (100 summaries) is about 55 kB.
 */
const COMPRESS_BATCH_BYTES = 64 * 1024

export type PullStream = {
  readonly response: Response
  /** Aborts when the stream closes, for any cause. */
  readonly signal: AbortSignal
  /** Ends the stream. The reader sees the end of the body. */
  close(): void
  /** Runs `callback` when the stream closes, or now if it is closed. */
  onClose(callback: () => void): void
}

/** What a race against the next macrotask gives when the text is not ready. */
const NOT_READY = Symbol("not ready")

function nextTask(): Promise<typeof NOT_READY> {
  return new Promise((resolve) => setImmediate(() => resolve(NOT_READY)))
}

/**
 * An SSE answer that pulls its texts from `frames`. Bun asks for the next
 * text only when the socket takes the text before, so `frames` runs at the
 * pace of the reader. `frames` gets the signal of the stream: it ends at
 * the abort, and each wait in it must end at the abort too. It also gets
 * `close`, to end the stream from a callback with no wait for a pull.
 *
 * A client that takes br or gzip gets the stream compressed, with one
 * context for the whole stream. A pull takes each text that `frames` has
 * ready (a page of a replay), up to `COMPRESS_BATCH_BYTES`, and flushes when
 * the next text is not ready by the next macrotask. So a replay goes out in
 * large blocks that compress about as well as the whole stream, and a live
 * frame goes out at once: a flush after each frame gave 5.6x on a replay of
 * 300 threads, and a flush after each page 8.3x.
 */
export function pullStream(
  request: Request,
  server: IdleTimeoutServer | null,
  frames: (
    signal: AbortSignal,
    close: () => void,
  ) => AsyncGenerator<string, void>,
  onError: (error: unknown) => void,
): PullStream {
  // The stream sets its own deadline, and does not lean on the idle timeout
  // that the server sets for each request (60s today). The timeout stays on:
  // with it off, a reader that never takes a byte again would hold its
  // socket for good.
  server?.timeout(request, LIVE_IDLE_SECONDS)
  const abort = new AbortController()
  const closers: (() => void)[] = []
  const encoder = new TextEncoder()
  const encoding = pickEncoding(request.headers.get("Accept-Encoding"))
  const compressor: StreamEncoder | null =
    encoding === null ? null : createStreamEncoder(encoding)
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  let closed = false
  // The next text of a compressed stream, asked for by a pull that flushed
  // before it was ready.
  let held: Promise<IteratorResult<string, void>> | null = null
  const texts = frames(abort.signal, close)

  function endBody(): void {
    try {
      controller?.close()
    } catch {
      // The reader cancelled the body already.
    }
  }

  function close(): void {
    if (closed) return
    closed = true
    abort.abort()
    request.signal.removeEventListener("abort", close)
    // The short idle timeout comes back. A reader that never reads again
    // holds the end of the body in its socket, and the socket then closes
    // sooner than at the deadline of a live stream.
    server?.timeout(request, CLOSED_IDLE_SECONDS)
    // A generator that waits ends at the abort, and its `finally` runs
    // then. One that has not started never runs.
    void texts.return(undefined).catch(onError)
    if (compressor === null) endBody()
    else {
      // The last bytes end the compressed stream, so the reader sees a
      // whole body and not a cut one. A pull that waits for a flush when
      // the stream closes gives its bytes to these.
      compressor.finish().then(
        (bytes) => {
          try {
            controller?.enqueue(bytes)
          } catch {
            // The reader cancelled the body already.
          }
          endBody()
        },
        (error: unknown) => {
          onError(error)
          endBody()
        },
      )
    }
    for (const callback of closers.splice(0)) {
      try {
        callback()
      } catch (error) {
        onError(error)
      }
    }
  }

  /** Writes the texts that are ready, then flushes them. */
  async function pullCompressed(
    created: ReadableStreamDefaultController<Uint8Array>,
    engine: StreamEncoder,
  ): Promise<void> {
    let next = held ?? texts.next()
    held = null
    let written = 0
    for (;;) {
      const result: IteratorResult<string, void> | typeof NOT_READY =
        written === 0 ? await next : await Promise.race([next, nextTask()])
      if (closed) return
      if (result === NOT_READY) {
        // A rejection waits for the next pull, which reads it.
        next.catch(() => undefined)
        held = next
        break
      }
      if (result.done === true) {
        close()
        return
      }
      const bytes = encoder.encode(result.value)
      engine.write(bytes)
      written += bytes.byteLength
      if (written >= COMPRESS_BATCH_BYTES) break
      next = texts.next()
    }
    const bytes = await engine.flush()
    if (closed) return
    created.enqueue(bytes)
  }

  const body = new ReadableStream<Uint8Array>({
    start(created) {
      controller = created
    },
    async pull(created) {
      if (closed) return
      if (compressor !== null) {
        try {
          await pullCompressed(created, compressor)
        } catch (error) {
          onError(error)
          close()
        }
        return
      }
      let next: IteratorResult<string, void>
      try {
        next = await texts.next()
      } catch (error) {
        onError(error)
        close()
        return
      }
      if (closed) return
      if (next.done === true) {
        close()
        return
      }
      created.enqueue(encoder.encode(next.value))
    },
    cancel: close,
  })
  if (request.signal.aborted) close()
  else request.signal.addEventListener("abort", close, { once: true })

  return {
    response: new Response(body, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        // A reverse proxy must not hold the frames back.
        "X-Accel-Buffering": "no",
        Vary: "Accept-Encoding",
        ...(encoding === null ? {} : { "Content-Encoding": encoding }),
      },
    }),
    signal: abort.signal,
    close,
    onClose(callback) {
      if (closed) callback()
      else closers.push(callback)
    },
  }
}
