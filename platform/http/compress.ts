import { promisify } from "node:util"
import { brotliCompress, constants, gzip } from "node:zlib"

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

// Compresses a JSON reply of a route. Every other reply passes as it is:
// an SSE stream must reach the client one event at a time, and a file of an
// upload is often an image that is compressed already.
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
