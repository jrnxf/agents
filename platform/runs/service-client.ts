// A client of the HTTP API of the service that runs now. The `agents runs`
// commands use it, so they open no database and load no agents folder.

import type { ApiError, ApiRun } from "../http/api-types"

/** The service refused a request, or no service answered. */
export class ServiceError extends Error {
  /** The status of the answer. Undefined when no service answered. */
  readonly status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.name = "ServiceError"
    this.status = status
  }
}

export type ServiceClient = {
  get<T>(path: string): Promise<T>
  /** A request that changes state, with a JSON body. */
  send<T>(
    method: "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<T>
  /** An SSE stream, from the event after `after`. */
  stream(path: string, after: number, signal?: AbortSignal): Promise<Response>
}

function isApiError(value: unknown): value is ApiError {
  if (typeof value !== "object" || value === null) return false
  const error = (value as { error?: unknown }).error
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { message?: unknown }).message === "string"
  )
}

/**
 * A client of the service at `origin`, such as http://127.0.0.1:3000. With
 * `token`, each request carries it as a bearer token: the runs token, or the
 * ticket token for a route that takes only it (platform/http/guards.ts).
 * Since the sign-in, each command sends one, from loopback too.
 */
export function createClient(origin: string, token?: string): ServiceClient {
  // Another program can answer at the address, such as a web app on the
  // default port that sends HTML. Each read of an answer checks its shape, so
  // the command names the address and not a JSON parse error. The status
  // stays on the error, so readEvents does not try a 4xx again.
  function notAgents(response: Response, what: string): ServiceError {
    return new ServiceError(
      `${origin} does not answer as an agents service (status ${response.status}, ${what}). Name the service with --url or AGENTS_URL.`,
      response.status,
    )
  }
  async function json<T>(response: Response): Promise<T> {
    const text = await response.text()
    try {
      return JSON.parse(text) as T
    } catch {
      throw notAgents(response, "a body that is not JSON")
    }
  }
  // The service checks the Origin of each request that changes state
  // (platform/http/guards.ts). The origin of the service itself passes.
  async function request(path: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers)
    if (token !== undefined) headers.set("authorization", `Bearer ${token}`)
    let response: Response
    try {
      response = await fetch(`${origin}${path}`, { ...init, headers })
    } catch {
      throw new ServiceError(
        `No service answers at ${origin}. Start it with "agents start", or name it with --url or AGENTS_URL.`,
      )
    }
    if (response.ok) return response
    // Each error of the service has the ApiError shape.
    const body = await json<unknown>(response)
    if (!isApiError(body)) throw notAgents(response, "an error with no message")
    throw new ServiceError(body.error.message, response.status)
  }
  return {
    async get<T>(path: string) {
      return json<T>(await request(path, {}))
    },
    async send<T>(
      method: "POST" | "PUT" | "PATCH" | "DELETE",
      path: string,
      body?: unknown,
    ) {
      const response = await request(path, {
        method,
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      })
      return json<T>(response)
    },
    async stream(path, after, signal) {
      const response = await request(path, {
        signal,
        headers: {
          accept: "text/event-stream",
          ...(after > 0 ? { "last-event-id": String(after) } : {}),
        },
      })
      // chat/server/sse.ts sends this type. With another, framesOf would
      // find no frame, and a follow would try again with no end.
      const type = response.headers.get("content-type") ?? ""
      if (!type.toLowerCase().startsWith("text/event-stream")) {
        await response.body?.cancel()
        throw notAgents(response, "not an event stream")
      }
      return response
    },
  }
}

export function runPath(id: string): string {
  return `/api/runs/${encodeURIComponent(id)}`
}

/** One line for a run in a list. */
export function runLine(run: ApiRun): string {
  return `${run.id}  ${run.agentId} #${run.number}  ${run.state}  ${run.createdAt}  ${run.title}`
}

/** The head of a run for a person: its state, cost, result and failure. */
export function runHead(run: ApiRun): string {
  const lines = [
    `${run.agentId} #${run.number}  ${run.state}`,
    `Title: ${run.title}`,
    `Id: ${run.id}`,
    `Trigger: ${run.trigger.kind}`,
    `Model: ${run.model ?? "the model of the agent"}`,
    `Cost: $${run.costUsd.toFixed(4)} (an estimate)`,
    `Created: ${run.createdAt}`,
  ]
  if (run.resultSentence !== null) lines.push(`Result: ${run.resultSentence}`)
  if (run.resultUrl !== null) lines.push(`Link: ${run.resultUrl}`)
  if (run.failureMessage !== null) {
    const step = run.failedStep === null ? "" : ` (step ${run.failedStep})`
    lines.push(`Failure${step}: ${run.failureMessage}`)
  }
  return lines.join("\n")
}

/* ------------------------------------------------------------------
   The event stream of a run
------------------------------------------------------------------ */

/** One frame of an SSE stream (chat/protocol/stream.ts). */
export type Frame = { type: string; seq?: number } & Record<string, unknown>

/** The frames of one SSE body, in order. */
export async function* framesOf(response: Response): AsyncGenerator<Frame> {
  if (response.body === null) return
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return
      buffer += chunk.value
      for (;;) {
        const cut = buffer.indexOf("\n\n")
        if (cut === -1) break
        const message = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        const data = message
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
        if (data.length === 0) continue
        const frame: unknown = JSON.parse(data.join("\n"))
        if (
          typeof frame === "object" &&
          frame !== null &&
          typeof (frame as Frame).type === "string"
        ) {
          yield frame as Frame
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

const finalStates = ["succeeded", "failed", "cancelled"] as const
export type FinalState = (typeof finalStates)[number]

/** How a read of the events of a run ended. Null: a replay with no follow. */
export type ReadOutcome = FinalState | "waiting" | "timeout" | null

const maxStreamTries = 5

/**
 * Reads the stored events of a run to `onEvent`. With `follow`, it goes on
 * to the end of the run and returns its final state, and a stream that
 * breaks starts again after the last event. A run that waits for the answer
 * of an approval does not end, so `follow` returns "waiting" for it, after
 * the events so far. An abort of `signal` returns "timeout". Without `follow`, it stops
 * when the replay is complete, and returns null for a run that goes on.
 */
export async function readEvents(
  client: ServiceClient,
  runId: string,
  settings: { follow: boolean; retryMs: number; signal?: AbortSignal },
  onEvent: (event: Frame) => void,
): Promise<ReadOutcome> {
  let after = 0
  let failures = 0
  // The approvals with no answer. A run stays `waiting` for a moment after
  // the owner answers, until it resumes, so only an open approval means
  // that the run waits for the owner.
  const open = new Set<string>()
  for (;;) {
    // The session frame before the replay gives the state now. The events
    // of the replay come after it, so the answer waits for the `live` frame.
    let live = false
    let waiting = false
    try {
      const response = await client.stream(
        `${runPath(runId)}/events`,
        after,
        settings.signal,
      )
      failures = 0
      for await (const frame of framesOf(response)) {
        if (frame.type === "end") {
          return finalStates.find((state) => state === frame.state) ?? "failed"
        }
        if (frame.type === "live") {
          if (!settings.follow) return null
          live = true
        }
        if (frame.type === "session") waiting = frame.state === "waiting"
        // The history changed below the cursor, so it starts again.
        if (frame.type === "reset") {
          after = 0
          open.clear()
        }
        if (typeof frame.seq === "number" && frame.seq > after) {
          after = frame.seq
          if (typeof frame.id === "string") {
            if (frame.type === "approval") open.add(frame.id)
            if (frame.type === "approval.update") open.delete(frame.id)
          }
          onEvent(frame)
        }
        if (live && waiting && open.size > 0) return "waiting"
      }
    } catch (error) {
      if (settings.signal?.aborted === true) return "timeout"
      failures += 1
      // A 4xx, such as an unknown run, does not change on a new try.
      const refused =
        error instanceof ServiceError &&
        error.status !== undefined &&
        error.status < 500
      if (refused || !settings.follow || failures >= maxStreamTries) {
        throw error
      }
    }
    if (!settings.follow) return null
    if (settings.signal?.aborted === true) return "timeout"
    await new Promise((resolve) => setTimeout(resolve, settings.retryMs))
  }
}

/* ------------------------------------------------------------------
   The transcript
------------------------------------------------------------------ */

/** The text cut to `maxLines` and `maxChars`, with `note` when it is cut. */
export function cutText(
  text: string,
  maxLines: number,
  maxChars: number,
  note: string,
): string {
  const lines = text.split("\n")
  let cut = lines.slice(0, maxLines).join("\n")
  if (cut.length > maxChars) cut = cut.slice(0, maxChars)
  return cut.length < text.length ? `${cut}\n... (cut, ${note})` : cut
}

/** The SDK names a defined tool mcp__server__tool. The UI shows server.tool. */
export function toolLabel(name: string): string {
  const match = /^mcp__(.+?)__(.+)$/.exec(name)
  return match ? `${match[1]}.${match[2]}` : name
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n")
}

/**
 * The lines of one stored event, for a person. Null for an event with none.
 * A long input or output is cut, and `cutNote` says where the rest is.
 */
export function transcriptLines(
  event: Frame,
  cutNote = "--json has it all",
): string | null {
  switch (event.type) {
    case "step.end":
      return event.kind === "text" && typeof event.text === "string"
        ? `${event.text.trim()}\n`
        : null
    case "tool.input":
      return `> ${toolLabel(String(event.toolName))} ${cutText(JSON.stringify(event.input), 1, 300, cutNote)}`
    case "tool.result": {
      const output = cutText(String(event.output).trimEnd(), 20, 2000, cutNote)
      return `${indent(event.isError === true ? `Error: ${output}` : output)}\n`
    }
    case "approval.request":
      return `Asks for your approval of ${toolLabel(String(event.toolName))}.\n`
    case "steer":
    case "note":
      return `You: ${String(event.text)}\n`
    case "result":
      return event.status === "error" &&
        Array.isArray(event.errors) &&
        event.errors.length > 0
        ? `Error: ${event.errors.join("\n")}\n`
        : null
    default:
      return null
  }
}
