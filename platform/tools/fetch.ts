// The built-in `fetch` tool (spec 6). It reads one http or https URL. It has
// a read effect, a size limit and a time limit.

import { z } from "zod"

import { defineTool } from "../define"
import { createGuardedFetch, type Resolver } from "./address-guard"

// The limits of one call. They live here and nowhere else.
export const fetchLimits = {
  /** Bytes of the body that the tool returns. The rest is cut. */
  maxBytes: 1024 * 1024,
  timeoutMs: 15_000,
} as const

/** The fetch function. The default is the global fetch. */
export type FetchFunction = (
  url: string,
  init: { signal: AbortSignal; redirect?: "manual" },
) => Promise<Response>

export type FetchToolOptions = {
  /** The fetch function. The default is the global fetch. */
  fetch?: FetchFunction
  /** Returns every address of a host name. The default asks the system. */
  resolve?: Resolver
  /**
   * Host names and IP addresses that the tool may read although they are
   * private or loopback. The default allows none.
   */
  allowHosts?: readonly string[]
  maxBytes?: number
  timeoutMs?: number
}

const url = z
  .url({ protocol: /^https?$/ })
  .describe("The http or https URL to read.")

// Reads at most `maxBytes` of the body, then cancels the rest of the stream.
export async function readBody(
  response: Response,
  maxBytes: number,
): Promise<{ body: string; truncated: boolean }> {
  if (response.body === null) return { body: "", truncated: false }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let truncated = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (size + value.length > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - size))
      size = maxBytes
      truncated = true
      await reader.cancel()
      break
    }
    chunks.push(value)
    size += value.length
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return { body: new TextDecoder().decode(bytes), truncated }
}

export function createFetchTool(options: FetchToolOptions = {}) {
  const maxBytes = options.maxBytes ?? fetchLimits.maxBytes
  const timeoutMs = options.timeoutMs ?? fetchLimits.timeoutMs
  const doFetch = createGuardedFetch({
    tool: "web.fetch",
    fetch: options.fetch,
    resolve: options.resolve,
    allowHosts: options.allowHosts,
  })
  return defineTool({
    name: "web.fetch",
    description: `Read one web page or file with a GET request. It returns the status, the content type and the body. It cuts the body at ${maxBytes} bytes.`,
    effect: "read",
    input: z.object({ url }),
    // Errors go back to the model, which can then try another URL.
    returnErrors: true,
    handler: async (input) => {
      // One signal covers the headers and the body.
      const signal = AbortSignal.timeout(timeoutMs)
      try {
        const response = await doFetch(input.url, { signal })
        const { body, truncated } = await readBody(response, maxBytes)
        return {
          status: response.status,
          contentType: response.headers.get("content-type"),
          body,
          truncated,
        }
      } catch (error) {
        if (signal.aborted) {
          throw new Error(
            `${input.url} did not answer within ${timeoutMs} ms.`,
            { cause: error },
          )
        }
        throw error
      }
    },
  })
}

export const fetchPage = createFetchTool()
