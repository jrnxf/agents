import { promisify } from "node:util"
import {
  brotliCompress,
  constants,
  createBrotliCompress,
  createGzip,
  gzip,
} from "node:zlib"

const brotliAsync = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

export type Encoding = "br" | "gzip"

// The file name suffix of a file that the web build compressed ahead.
export const encodedSuffix: Record<Encoding, string> = {
  br: ".br",
  gzip: ".gz",
}

// A smaller body gains less than the encoding headers cost.
const MIN_BYTES = 1024

// Quality 5 took under 1 ms for a 104 kB thread list, and gave 18.9 kB
// against 20.9 kB for gzip. A higher quality gave almost nothing more.
const BROTLI_QUALITY = 5

// Picks br, else gzip, from the Accept-Encoding header of the request.
// A coding with q=0 is refused.
export function pickEncoding(header: string | null): Encoding | null {
  if (header === null) return null
  const accepted = new Set<string>()
  for (const part of header.split(",")) {
    const [name = "", ...params] = part.split(";").map((p) => p.trim())
    const q = params.find((p) => p.toLowerCase().startsWith("q="))
    if (q !== undefined && Number(q.slice(2)) === 0) continue
    accepted.add(name.toLowerCase())
  }
  if (accepted.has("br")) return "br"
  if (accepted.has("gzip")) return "gzip"
  return null
}

// Compresses a JSON reply of a route. Every other reply passes as it is: an
// SSE stream compresses itself as it goes (`createStreamEncoder`), and a
// file of an upload is often an image that is compressed already.
export async function compressJson(
  request: Request,
  response: Response,
): Promise<Response> {
  const type = response.headers.get("Content-Type") ?? ""
  if (
    !type.startsWith("application/json") ||
    response.body === null ||
    response.headers.has("Content-Encoding")
  ) {
    return response
  }
  const headers = new Headers(response.headers)
  // Also on a reply that is not compressed, so a cache keeps both apart.
  headers.append("Vary", "Accept-Encoding")
  const init = {
    status: response.status,
    statusText: response.statusText,
    headers,
  }
  const body = new Uint8Array(await response.arrayBuffer())
  const encoding = pickEncoding(request.headers.get("Accept-Encoding"))
  if (encoding === null || body.byteLength < MIN_BYTES) {
    return new Response(body, init)
  }
  const encoded =
    encoding === "br"
      ? await brotliAsync(body, {
          params: {
            [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
            [constants.BROTLI_PARAM_SIZE_HINT]: body.byteLength,
          },
        })
      : await gzipAsync(body)
  headers.set("Content-Encoding", encoding)
  headers.delete("Content-Length")
  return new Response(encoded, init)
}

// A window of 64 KiB: a page of the list stream is about 55 kB, and a larger
// window gave under 1% more on a replay of 300 threads. Quality 5 with this
// window holds about 670 kB of memory for each open stream, and quality 5
// with the default window about 1.5 MB.
const STREAM_BROTLI_WINDOW_BITS = 16

/**
 * The encoder of one compressed stream. It keeps one context for the whole
 * stream, so a frame compresses against the frames before it.
 */
export type StreamEncoder = {
  write(text: Uint8Array): void
  /**
   * Gives each byte of what was written so far, so the reader can decode
   * each frame now.
   */
  flush(): Promise<Uint8Array>
  /** Ends the stream, and gives its last bytes. */
  finish(): Promise<Uint8Array>
}

export function createStreamEncoder(encoding: Encoding): StreamEncoder {
  const engine =
    encoding === "br"
      ? createBrotliCompress({
          params: {
            [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
            [constants.BROTLI_PARAM_LGWIN]: STREAM_BROTLI_WINDOW_BITS,
            [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
          },
        })
      : createGzip()
  const flushKind =
    encoding === "br"
      ? constants.BROTLI_OPERATION_FLUSH
      : constants.Z_SYNC_FLUSH
  let chunks: Uint8Array[] = []
  let failed: unknown = null
  // A flush or a finish that waits fails at an error of the engine. A
  // listener stays on, so an error never goes out as an unhandled event.
  const waits = new Set<(error: unknown) => void>()
  engine.on("data", (chunk: Uint8Array) => chunks.push(chunk))
  engine.on("error", (error: unknown) => {
    failed = error
    for (const fail of waits) fail(error)
    waits.clear()
  })
  function take(): Uint8Array {
    const taken = Buffer.concat(chunks)
    chunks = []
    return taken
  }
  function wait(start: (done: () => void) => void): Promise<Uint8Array> {
    return new Promise<Uint8Array>((resolve, reject) => {
      if (failed !== null) {
        reject(failed)
        return
      }
      waits.add(reject)
      start(() => {
        waits.delete(reject)
        resolve(take())
      })
    })
  }
  return {
    write(text) {
      if (failed === null) engine.write(text)
    },
    flush() {
      return wait((done) => engine.flush(flushKind, done))
    },
    finish() {
      return wait((done) => {
        engine.once("end", done)
        engine.end()
      })
    },
  }
}
