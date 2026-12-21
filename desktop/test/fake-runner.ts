// A fake runner for the checks of the shell (desktop shell issue 02, item
// 11): a small HTTP server on a Unix socket of mode 0600 in a temp folder of
// mode 0700, as the real runner (runner/server/server.ts) binds its own. It
// logs each request and each closed connection, so a check can prove that a
// refused request never reached the socket.
//
// A later task adds a path in one place: a route in ROUTES below, or the
// `routes` option of one check. Each answer that names a wire shape goes
// through the schema of chat/protocol, so the fake cannot drift from it.

import {
  formatCursor,
  parseCursor,
  PROTOCOL_VERSION,
  readRequestVersion,
  receiptSchema,
  sourceInfoSchema,
  threadSummarySchema,
  type RunnerReason,
  type ThreadSummary,
} from "@jrnxf/agents/chat/protocol"
import { chmod, mkdtemp, rm } from "node:fs/promises"
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http"
import { type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** One request that reached the socket. */
export type FakeRequest = {
  method: string
  /** The path and the query, as the runner got them. */
  path: string
  headers: IncomingMessage["headers"]
  /** The whole body, as text. */
  body: string
  at: number
}

/** One connection that closed, by the path and the headers of its request. */
export type FakeClose = {
  method: string
  path: string
  headers: IncomingMessage["headers"]
  at: number
}

/** What a route gets. */
export type FakeCall = {
  request: FakeRequest
  response: ServerResponse
  /** The match of the path of the route. */
  match: RegExpExecArray
  runner: FakeRunner
}

export type FakeRoute = {
  method: string
  /** Matches the path with no query. */
  path: RegExp
  handle(call: FakeCall): void
}

export type FakeRunner = {
  /** The path of the socket. */
  readonly path: string
  /** Each request that reached the socket, in order. */
  readonly requests: FakeRequest[]
  /** Each connection that closed, in order. */
  readonly closed: FakeClose[]
  /** The threads of `GET /v1/threads`. A check may change them. */
  threads: ThreadSummary[]
  /** The versions that `GET /v1/info` gives. A check may change them. */
  versions: { min: number; max: number }
  /**
   * The cursor of each list frame that the summary script wrote, in order.
   * The last one is the cursor that a reconnect must send.
   */
  readonly written: string[]
  /**
   * The summary script (issue 12, item 8), with the `script` option: puts
   * the summary in `threads`, in place of the one with its id, and writes
   * it as a `thread` frame on each open `GET /v1/threads/events`.
   */
  write(summary: ThreadSummary): void
  /**
   * Ends each open connection and listens again on the same socket, with
   * the same threads. A stream that comes back gets the last set again.
   */
  restart(): Promise<void>
  /**
   * The runner goes away: it ends each open connection and stops listening,
   * and the socket file goes. The threads and the log stay for `up()`.
   */
  down(): Promise<void>
  /** Listens again on the same socket, after `down()`. */
  up(): Promise<void>
  /**
   * A fake reason of the bridge (spec 5.5), for the reasons that the main
   * process gives only from issue 15: each request answers 503 with it, as
   * the bridge does, and each open stream ends. Null serves again.
   */
  setReason(reason: RunnerReason | null): void
  /** Stops the server, ends each open connection and removes the folder. */
  stop(): Promise<void>
}

/** The paths that the thread list of the window reads. */
const THREAD_LIST_PATHS = new Set([
  "/v1/info",
  "/v1/threads",
  "/v1/threads/events",
])

/**
 * Whether a request came from the thread list of the window, not from a
 * check's own `fetch`: a GET on a path of the list, with the `accept` header
 * that the shared core sends. A check that counts its own requests leaves
 * these out. Every other request still counts, and every POST.
 */
export function fromThreadList(request: {
  method: string
  path: string
  headers: IncomingMessage["headers"]
}): boolean {
  if (request.method !== "GET") return false
  const { pathname } = new URL(request.path, "http://runner")
  if (!THREAD_LIST_PATHS.has(pathname)) return false
  return (
    request.headers.accept === "application/json" ||
    request.headers.accept === "text/event-stream"
  )
}

/** The id of the fake runner. */
export const FAKE_RUNNER_ID = "runner-fake"

/** The first thread of the fake runner. */
export const FAKE_THREAD = "00000000-0000-4000-8000-000000000001"

/** The id of the HTML attachment of the fake runner. */
export const HTML_ATTACHMENT = "attachment-html"

/** The gap between two frames of a stream, in ms (issue 02, item 11). */
export const FRAME_GAP_MS = 100

/**
 * The page of the HTML attachment. Its script marks the title and calls the
 * runner. So a check sees it run two ways: the title of the document that
 * shows it, and a request with `from=attachment` in the log.
 */
export const ATTACHMENT_HTML = `<!doctype html>
<title>attachment</title>
<p id="agent">agent html</p>
<script>
document.title = "attachment ran"
fetch("app://app/runner/v1/info?from=attachment")
</script>
`

/** A summary of the fake runner: the first thread, with `more` on top. */
export function fakeSummary(more: Partial<ThreadSummary> = {}): ThreadSummary {
  return threadSummarySchema.parse({
    id: FAKE_THREAD,
    runner: FAKE_RUNNER_ID,
    title: "Fix the login form",
    state: "idle",
    needsYou: false,
    place: { repository: "acme/web", branch: "fix/login" },
    provider: "claude",
    model: "claude-opus-5-5",
    firstAt: Date.UTC(2026, 11, 20, 9),
    lastAt: Date.UTC(2026, 11, 20, 11),
    seq: 12,
    archived: false,
    ...more,
  })
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

function problem(
  response: ServerResponse,
  status: number,
  code: string,
  message: string,
): void {
  json(response, status, { code, message })
}

/** One SSE message, as the real runner writes it. */
export function sse(name: string, data: unknown, id?: string): string {
  const line = id === undefined ? "" : `id: ${id}\n`
  return `event: ${name}\n${line}data: ${JSON.stringify(data)}\n\n`
}

/**
 * Writes one message each FRAME_GAP_MS until the reader leaves. `frame(n)`
 * gives message n, from 1.
 */
function everyGap(
  response: ServerResponse,
  frame: (n: number) => string,
): void {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
  })
  // The head goes out now, so the window gets the answer before frame 1.
  response.flushHeaders()
  let n = 0
  const timer = setInterval(() => {
    n += 1
    response.write(frame(n))
  }, FRAME_GAP_MS)
  response.on("close", () => clearInterval(timer))
}

/**
 * The cursor of a stream, as the runner reads it (runner issue 08, item
 * 3): `after=`, else the `Last-Event-ID` header. Never a `lastEventId`
 * query parameter.
 */
export function cursorOf(request: FakeRequest): string | null {
  const url = new URL(request.path, "http://runner")
  const header = request.headers["last-event-id"]
  return (
    url.searchParams.get("after") ??
    (typeof header === "string" ? header : null)
  )
}

/** The log id of the thread stream of the fake runner. */
const THREAD_LOG = "log-fake"

/**
 * The entries of a thread of the fake runner: its start, with its title,
 * and one message of the owner.
 */
function threadEntries(summary: ThreadSummary): Record<string, unknown>[] {
  return [
    {
      type: "thread.start",
      title: summary.title,
      runner: summary.runner,
      place: summary.place,
      provider: summary.provider,
      model: summary.model,
      permissionMode: "default",
    },
    { type: "user.message", text: "Fix the login form." },
  ]
}

/** The paths of the fake runner. Add a path here. */
export const ROUTES: FakeRoute[] = [
  {
    method: "GET",
    path: /^\/v1\/info$/,
    handle: ({ response, runner }) =>
      json(
        response,
        200,
        sourceInfoSchema.parse({
          kind: "runner",
          id: FAKE_RUNNER_ID,
          name: "Fake Mac",
          versions: runner.versions,
        }),
      ),
  },
  {
    // The log of a thread of `threads`, from its cursor, then `live`. The
    // stream stays open.
    method: "GET",
    path: /^\/v1\/threads\/([^/]+)\/events$/,
    handle: ({ request, response, match, runner }) => {
      const summary = runner.threads.find(({ id }) => id === match[1])
      if (summary === undefined) {
        problem(response, 404, "thread_unknown", "No such thread.")
        return
      }
      const text = cursorOf(request)
      const cursor = text === null ? null : parseCursor(text)
      const from = cursor?.log === THREAD_LOG ? cursor.seq : 0
      const at = summary.firstAt ?? 0
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
      })
      response.write(sse("clock", { type: "clock", now: Date.now() }))
      response.write(
        sse("session", {
          type: "session",
          state: summary.state,
          can: {
            send: { whileBusy: "queue", interrupt: true },
            cancel: false,
            approvals: true,
            attachments: false,
          },
          options: [],
          queued: [],
        }),
      )
      for (const [index, event] of threadEntries(summary).entries()) {
        const seq = index + 1
        if (seq <= from) continue
        response.write(
          sse(
            String(event.type),
            { ...event, seq, loggedAt: at + seq, turnId: "t1" },
            formatCursor({ log: THREAD_LOG, seq }),
          ),
        )
      }
      response.write(sse("live", { type: "live" }))
    },
  },
  {
    method: "GET",
    path: /^\/v1\/threads$/,
    handle: ({ response, runner }) =>
      json(response, 200, { threads: runner.threads, next: null }),
  },
  {
    // A `thread` frame of the first thread each FRAME_GAP_MS, its `seq` one
    // more each time.
    method: "GET",
    path: /^\/v1\/threads\/events$/,
    handle: ({ response, runner }) => {
      const first = runner.threads[0] ?? fakeSummary()
      everyGap(response, (n) =>
        sse(
          "thread",
          { type: "thread", summary: { ...first, seq: first.seq + n } },
          String(n),
        ),
      )
    },
  },
  {
    // Takes any command and accepts it. The check reads the body in the log.
    method: "POST",
    path: /^\/v1\/threads\/([^/]+)\/commands$/,
    handle: ({ request, response }) => {
      let id: unknown
      try {
        id = (JSON.parse(request.body) as { id?: unknown }).id
      } catch {
        problem(response, 400, "body_invalid", "The body is not JSON.")
        return
      }
      json(
        response,
        200,
        receiptSchema.parse({ command: id, state: "accepted" }),
      )
    },
  },
  {
    method: "GET",
    path: /^\/v1\/attachments\/([^/]+)$/,
    handle: ({ response, match }) => {
      if (match[1] !== HTML_ATTACHMENT) {
        problem(response, 404, "attachment_unknown", "No such attachment.")
        return
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      response.end(ATTACHMENT_HTML)
    },
  },
]

/** One change of the summary script, with its number in the log. */
type ScriptChange = { n: number; summary: ThreadSummary }

/**
 * `GET /v1/threads/events` of the summary script, with the cursor rules of
 * the runner list (`runner/core/list.ts`). Each `write()` gets the next
 * number, and its frame the cursor `script:<n>`. With no cursor, or one it
 * does not know, it gives each thread of `threads`; from a cursor, each
 * change after it. Then `live`, then each `write()`.
 */
function scriptRoute(
  streams: Set<ServerResponse>,
  log: ScriptChange[],
): FakeRoute {
  return {
    method: "GET",
    path: /^\/v1\/threads\/events$/,
    handle: ({ request, response, runner }) => {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
      })
      const text = cursorOf(request)
      const after = /^script:(\d+)$/.exec(text ?? "")?.[1]
      const n = after === undefined ? null : Number(after)
      if (n === null || n > log.length) {
        for (const thread of runner.threads) {
          const last = log.findLast(({ summary }) => summary.id === thread.id)
          response.write(
            sse(
              "thread",
              { type: "thread", summary: thread },
              last === undefined ? undefined : `script:${last.n}`,
            ),
          )
        }
      } else {
        for (const change of log.slice(n)) {
          response.write(
            sse(
              "thread",
              { type: "thread", summary: change.summary },
              `script:${change.n}`,
            ),
          )
        }
      }
      response.write(sse("live", { type: "live" }))
      streams.add(response)
      response.on("close", () => streams.delete(response))
    },
  }
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    request.on("error", reject)
  })
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(path, () => {
      server.off("error", reject)
      resolve()
    })
  })
}

/**
 * Starts a fake runner on a socket in a new temp folder. `routes` go before
 * ROUTES, so a check can add a path or answer one of them its own way.
 */
export async function startFakeRunner(
  options: {
    routes?: FakeRoute[]
    /** The threads at the start. */
    threads?: ThreadSummary[]
    /** `GET /v1/threads/events` plays the summary script, not a frame each 100ms. */
    script?: boolean
  } = {},
): Promise<FakeRunner> {
  const streams = new Set<ServerResponse>()
  const log: ScriptChange[] = []
  const routes = [
    ...(options.routes ?? []),
    ...(options.script === true ? [scriptRoute(streams, log)] : []),
    ...ROUTES,
  ]
  // mkdtemp makes the folder with mode 0700.
  const folder = await mkdtemp(join(tmpdir(), "agents-fake-runner-"))
  const path = join(folder, "runner.sock")

  const sockets = new Set<Socket>()
  let reason: RunnerReason | null = null
  const runner: FakeRunner = {
    path,
    requests: [],
    closed: [],
    threads: options.threads ?? [fakeSummary()],
    versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
    written: [],
    write(summary) {
      const parsed = threadSummarySchema.parse(summary)
      const at = runner.threads.findIndex(({ id }) => id === parsed.id)
      if (at === -1) runner.threads.push(parsed)
      else runner.threads[at] = parsed
      const change = { n: log.length + 1, summary: parsed }
      log.push(change)
      const cursor = `script:${change.n}`
      const frame = sse("thread", { type: "thread", summary: parsed }, cursor)
      for (const stream of streams) stream.write(frame)
      if (streams.size > 0) runner.written.push(cursor)
    },
    async restart() {
      await close()
      await listen(server, path)
      await chmod(path, 0o600)
    },
    down: () => close(),
    async up() {
      await listen(server, path)
      await chmod(path, 0o600)
    },
    setReason(next) {
      reason = next
      if (next !== null) for (const socket of sockets) socket.destroy()
    },
    async stop() {
      await close()
      await rm(folder, { recursive: true, force: true })
    },
  }

  async function close(): Promise<void> {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  const server = createServer(async (incoming, response) => {
    const target = incoming.url ?? "/"
    response.on("close", () => {
      runner.closed.push({
        method: incoming.method ?? "GET",
        path: target,
        headers: incoming.headers,
        at: Date.now(),
      })
    })
    const request: FakeRequest = {
      method: incoming.method ?? "GET",
      path: target,
      headers: incoming.headers,
      body: await readBody(incoming),
      at: Date.now(),
    }
    runner.requests.push(request)

    const pathname = new URL(target, "http://runner").pathname
    // As the bridge answers when the socket does not (bridge.ts).
    if (reason !== null) {
      json(response, 503, {
        code: "runner_unreachable",
        message: "The runner does not answer on its socket.",
        reason,
      })
      return
    }
    // As the real runner: `/v1/info` takes any version.
    if (pathname !== "/v1/info") {
      const version = readRequestVersion(
        (incoming.headers["protocol-version"] as string | undefined) ?? null,
        runner.versions,
      )
      if (!version.ok) {
        problem(response, 400, `version_${version.update}`, version.message)
        return
      }
    }
    for (const route of routes) {
      const match = route.path.exec(pathname)
      if (match === null || route.method !== request.method) continue
      route.handle({ request, response, match, runner })
      return
    }
    problem(response, 404, "path_unknown", "No such path.")
  })
  server.on("connection", (socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
  })

  await listen(server, path)
  await chmod(path, 0o600)
  return runner
}
