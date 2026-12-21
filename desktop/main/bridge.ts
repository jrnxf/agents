// The bridge to the runner (desktop shell spec, section 5.3, items 3 to 8,
// and issue 02). The window cannot open the Unix socket of the runner, so
// the `app` scheme passes each request under app://app/runner/ to it. The
// origin check here is the security boundary: a command of the runner can
// run code on the Mac, and only the page of the app may send one.
//
// This file imports no Electron, so a unit test runs it on a socket of its
// own.
//
// AGENTS_DESKTOP_RUNNER_SOCKET sets another socket path, for the hidden
// Electron check and its fake runner (desktop/test/fake-runner.ts).

import {
  BRIDGE_PATH,
  RUNNER_DATA_FOLDER,
  RUNNER_SOCKET_FILE,
} from "@jrnxf/agents/chat/protocol"
import { request as httpRequest, type IncomingMessage } from "node:http"
import { homedir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"

import { APP_ORIGIN } from "../contract"
import { runnerWatch, type RunnerWatch } from "./runner-watch"

/**
 * The socket of the runner in its data folder (runner spec, section 5.7).
 * The runner reads the same parts (runner/launchd/paths.ts).
 */
export const RUNNER_SOCKET = join(
  homedir(),
  ...RUNNER_DATA_FOLDER,
  RUNNER_SOCKET_FILE,
)

/** The socket path that the shell reads: the env override, or the constant. */
export function runnerSocket(): string {
  const override = process.env.AGENTS_DESKTOP_RUNNER_SOCKET
  return override === undefined || override === "" ? RUNNER_SOCKET : override
}

/**
 * The values of `Sec-Fetch-Dest` that may load an answer of the runner: a
 * fetch, an image or a media file. Each other value, such as a page, a
 * frame, a script, a style or a worker, is refused: an answer of the
 * runner, such as an HTML attachment, must never load as one of those in
 * the app origin. An allow-list, so a new value of a later Chromium is
 * refused too. The list matches the load lock (runner-loads.ts).
 */
export const ALLOWED_DESTINATIONS: ReadonlySet<string> = new Set([
  "empty",
  "image",
  "audio",
  "video",
  "track",
])

/**
 * How long the runner has to start its answer. A runner that accepts the
 * connection and then hangs must not hang the window: the bridge answers
 * 504. The timer stops at the first byte of the answer, so a stream stays
 * open for as long as it runs.
 */
export const ANSWER_TIMEOUT_MS = 10_000

/**
 * The headers of each answer under /runner/. `sandbox` gives an HTML answer
 * an opaque origin even if it loads, and `nosniff` keeps a runner answer
 * from running as a script or a style.
 */
export const RUNNER_ANSWER_HEADERS = {
  "Content-Security-Policy": "sandbox",
  "X-Content-Type-Options": "nosniff",
} as const

// The headers of one hop, which the bridge does not pass on (RFC 9110,
// section 7.6.1). `host` names the app origin, not the runner.
const HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
])

// A final status that has no body (the Fetch standard, "null body status").
// Node gives no 1xx status as the answer, so 101 and 103 never come here.
const NO_BODY = new Set([204, 205, 304])

/** The request of `protocol.handle`. Electron adds `initiatorOrigin`. */
type SchemeRequest = Request & { initiatorOrigin?: string }

function problem(
  status: number,
  code: string,
  message: string,
  more: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify({ code, message, ...more }), {
    status,
    headers: { "Content-Type": "application/json", ...RUNNER_ANSWER_HEADERS },
  })
}

/**
 * Why the bridge refuses a request, or null when it may reach the runner.
 * The initiator comes first: a sandboxed frame has the origin `null`, and a
 * request that the browser started itself has none.
 */
export function refusal(request: SchemeRequest): string | null {
  const origin = request.initiatorOrigin
  if (origin !== APP_ORIGIN) {
    return `the initiator is ${origin === undefined ? "absent" : origin}`
  }
  const destination = request.headers.get("sec-fetch-dest")
  if (destination !== null && !ALLOWED_DESTINATIONS.has(destination)) {
    return `the destination is ${destination}`
  }
  return null
}

/**
 * The path of the runner for a URL under /runner/: the raw path less the
 * prefix, with the query. Null when the raw path does not start with the
 * prefix, such as `/runner%2Fv1/info`: the scheme decodes it to a runner
 * path, but the runner would read another one.
 */
export function runnerPath(url: URL): string | null {
  const { pathname, search } = url
  if (pathname === BRIDGE_PATH) return `/${search}`
  if (!pathname.startsWith(`${BRIDGE_PATH}/`)) return null
  return `${pathname.slice(BRIDGE_PATH.length)}${search}`
}

function forwardHeaders(request: Request): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of request.headers) {
    if (!HOP_HEADERS.has(name)) out[name] = value
  }
  return out
}

function answerHeaders(answer: IncomingMessage): Headers {
  const out = new Headers()
  for (const [name, value] of Object.entries(answer.headers)) {
    if (value === undefined || HOP_HEADERS.has(name)) continue
    for (const one of Array.isArray(value) ? value : [value]) {
      out.append(name, one)
    }
  }
  for (const [name, value] of Object.entries(RUNNER_ANSWER_HEADERS)) {
    out.set(name, value)
  }
  return out
}

/**
 * The answer body as a web stream, with no buffer: each chunk of the socket
 * goes on as it comes, so an SSE frame reaches the window when the runner
 * writes it. A cancel of the window destroys the request to the socket.
 */
function streamOf(
  answer: IncomingMessage,
  close: () => void,
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      answer.on("data", (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk))
        // Hold the socket while the window has not read the last chunk.
        if ((controller.desiredSize ?? 0) <= 0) answer.pause()
      })
      answer.on("end", () => {
        controller.close()
        close()
      })
      answer.on("error", (error) => {
        controller.error(error)
        close()
      })
      // The socket closed before the end of the body.
      answer.on("close", () => {
        if (!answer.complete) {
          try {
            controller.error(new Error("The runner closed the answer."))
          } catch {
            // The stream has ended or was canceled.
          }
        }
        close()
      })
    },
    pull() {
      answer.resume()
    },
    cancel() {
      close()
    },
  })
}

/** Passes one allowed request to the socket, and its answer back. */
function forward(
  socketPath: string,
  request: Request,
  path: string,
  timeoutMs: number,
  watch: RunnerWatch,
): Promise<Response> {
  return new Promise((resolve) => {
    const upstream = httpRequest({
      socketPath,
      method: request.method,
      path,
      headers: forwardHeaders(request),
      // One connection for each request: a stream holds its own.
      agent: false,
    })
    let closed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const close = () => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      upstream.destroy()
    }
    request.signal.addEventListener("abort", close, { once: true })

    // Until the first byte of the answer. The answer clears it, so an SSE
    // stream stays open.
    timer = setTimeout(() => {
      console.warn(`[bridge] the runner did not answer in ${timeoutMs}ms`)
      resolve(
        problem(504, "runner_timeout", "The runner did not answer in time.", {
          // A hung runner gets the grace timers too, so the window ends at
          // the banner and not at "Starting the runner…" for good.
          reason: watch.reason(),
        }),
      )
      close()
    }, timeoutMs)

    // Before an answer: the socket is missing or refused the connect, or
    // the window left first. After an answer, the body stream ends it.
    upstream.on("error", (error: NodeJS.ErrnoException) => {
      // Our own close (the window left, or the timeout above) destroys the
      // request, and Node then sends this event. That is no failure of the
      // runner, so it must not start the restart grace of the watch.
      if (closed) {
        resolve(problem(499, "request_closed", "The request closed first."))
        return
      }
      console.warn(
        `[bridge] the runner did not answer: ${error.code ?? error.message}`,
      )
      close()
      // The window reads the state of the runner from the reason (spec
      // 5.5). Each 503 has one, so a stream that drops gets it too.
      resolve(
        problem(
          503,
          "runner_unreachable",
          "The runner does not answer on its socket.",
          { reason: watch.reason() },
        ),
      )
    })
    upstream.on("response", (answer) => {
      clearTimeout(timer)
      watch.answered()
      const status = answer.statusCode ?? 502
      const headers = answerHeaders(answer)
      if (NO_BODY.has(status)) {
        answer.resume()
        answer.on("end", close)
        resolve(new Response(null, { status, headers }))
        return
      }
      resolve(new Response(streamOf(answer, close), { status, headers }))
    })

    if (request.body === null) {
      upstream.end()
      return
    }
    const body = Readable.from(request.body)
    body.on("error", close)
    body.pipe(upstream)
  })
}

/**
 * The handler of the paths under app://app/runner/. It refuses (403) a
 * request that does not come from the page of the app, with no call to the
 * socket, and passes each other one to the runner.
 */
export function runnerBridge(
  socketPath: string,
  options: { answerTimeoutMs?: number; watch?: RunnerWatch } = {},
) {
  const timeoutMs = options.answerTimeoutMs ?? ANSWER_TIMEOUT_MS
  const watch = options.watch ?? runnerWatch()
  return async (raw: Request): Promise<Response> => {
    const request = raw as SchemeRequest
    const why = refusal(request)
    if (why !== null) {
      console.warn(`[bridge] refused ${request.method}: ${why}`)
      return problem(403, "forbidden", "Only the app may call the runner.")
    }
    const path = runnerPath(new URL(request.url))
    if (path === null) return problem(404, "path_unknown", "No such path.")
    return forward(socketPath, request, path, timeoutMs, watch)
  }
}
