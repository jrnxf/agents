// The run commands, for the owner and for a coding session that hands work
// to an agent. A run lives in the service process, so these commands do not
// open the database as the store command does: they call the HTTP API of the
// service that runs now.
//
//   agents runs start <agent> [input]
//   agents runs list
//   agents runs show <run>
//   agents runs watch <run>
//   agents runs cancel <run>
//   agents runs steer <run> <text>
//   agents runs retry <run>
//   agents runs follow-up <run> <text>
//
// platform/cli.ts runs them.

import { parseArgs } from "node:util"

import { efforts } from "../define/run-model"
import { feedFilters } from "./feed"

import type {
  AllRunsResponse,
  ApiError,
  ApiRun,
  RunDetailResponse,
  RunResponse,
  SteerRunResponse,
} from "../http/api-types"

export const runsUsage = `Usage:
  agents runs start <agent> [input] [--repository <owner/name>] [--model <id>] [--effort <level>] [--wait]
  agents runs list [--agent <id>] [--state <state>] [--limit <n>]
  agents runs show <run>
  agents runs watch <run> [--timeout <seconds>]
  agents runs cancel <run>
  agents runs steer <run> <text>
  agents runs retry <run> [--from step|start] [--model <id>] [--effort <level>] [--wait]
  agents runs follow-up <run> <text> [--model <id>] [--effort <level>] [--wait]

Each command takes:
  --url <origin>  The service to call. The default is AGENTS_URL, else the service of LISTEN_HOST and LISTEN_PORT
  --json          Print JSON, one value per line

show prints the transcript so far. watch follows the run to its end, and so does --wait.
A command with --wait also takes --timeout <seconds>.

watch and --wait exit with:
  0  The run succeeded
  1  The run failed or was cancelled
  2  The run waits for your approval. Answer it in the console, then watch the run again
  3  The time of --timeout passed, and the run goes on`

export type RunsCommandDeps = {
  /** The origin of the service, such as http://127.0.0.1:3000. */
  url: string
  /** Prints one line of the answer. */
  out: (line: string) => void
  /** Prints one line of an error. */
  err: (line: string) => void
  /** The wait before a new try of a stream that broke. The default is 1 s. */
  retryMs?: number
}

/** A failure with a message for the owner. The command exits with 1. */
class CommandError extends Error {
  /** The status of the answer. Undefined when no service answered. */
  readonly status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.status = status
  }
}

const options = {
  url: { type: "string" },
  json: { type: "boolean" },
  wait: { type: "boolean" },
  agent: { type: "string" },
  state: { type: "string" },
  limit: { type: "string" },
  repository: { type: "string" },
  model: { type: "string" },
  effort: { type: "string" },
  from: { type: "string" },
  timeout: { type: "string" },
} as const

type Flags = ReturnType<typeof parseArgs<{ options: typeof options }>>["values"]

// The flags that each command takes, besides --url and --json.
const flagsOf: Record<string, readonly (keyof Flags)[]> = {
  start: ["repository", "model", "effort", "wait", "timeout"],
  list: ["agent", "state", "limit"],
  show: [],
  watch: ["timeout"],
  cancel: [],
  steer: [],
  retry: ["from", "model", "effort", "wait", "timeout"],
  "follow-up": ["model", "effort", "wait", "timeout"],
}

/** The exit code of a command. The usage text names each one. */
export type RunsExitCode = 0 | 1 | 2 | 3

const maxStreamTries = 5

/* ------------------------------------------------------------------
   HTTP
------------------------------------------------------------------ */

type Client = {
  get<T>(path: string): Promise<T>
  post<T>(path: string, body?: unknown): Promise<T>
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

function createClient(origin: string): Client {
  // The service checks the Origin of each request that changes state
  // (platform/http/guards.ts). The origin of the service itself passes.
  async function send(path: string, init: RequestInit): Promise<Response> {
    let response: Response
    try {
      response = await fetch(`${origin}${path}`, init)
    } catch {
      throw new CommandError(
        `No service answers at ${origin}. Start it with "agents start", or name it with --url or AGENTS_URL.`,
      )
    }
    if (response.ok) return response
    const text = await response.text()
    let message = `The service answered ${response.status}.`
    try {
      const body: unknown = JSON.parse(text)
      if (isApiError(body)) message = body.error.message
    } catch {
      // Not JSON: the status is the message.
    }
    throw new CommandError(message, response.status)
  }
  return {
    async get<T>(path: string) {
      return (await (await send(path, {})).json()) as T
    },
    async post<T>(path: string, body?: unknown) {
      const response = await send(path, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      })
      return (await response.json()) as T
    },
    stream(path, after, signal) {
      return send(path, {
        signal,
        headers: {
          accept: "text/event-stream",
          ...(after > 0 ? { "last-event-id": String(after) } : {}),
        },
      })
    },
  }
}

/* ------------------------------------------------------------------
   The transcript
------------------------------------------------------------------ */

/** One frame of the run stream (chat/protocol/stream.ts). */
type Frame = { type: string; seq?: number } & Record<string, unknown>

/** The frames of one SSE body, in order. */
async function* framesOf(response: Response): AsyncGenerator<Frame> {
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
type FinalState = (typeof finalStates)[number]

/**
 * Reads the stored events of a run to `onEvent`. With `follow`, it goes on
 * to the end of the run and returns its final state, and a stream that
 * breaks starts again after the last event. A run that waits for the owner
 * does not end, so `follow` returns "waiting" for it, after the events so
 * far. An abort of `signal` returns "timeout". Without `follow`, it stops
 * when the replay is complete, and returns null for a run that goes on.
 */
async function readEvents(
  client: Client,
  runId: string,
  settings: { follow: boolean; retryMs: number; signal?: AbortSignal },
  onEvent: (event: Frame) => void,
): Promise<FinalState | "waiting" | "timeout" | null> {
  let after = 0
  let failures = 0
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
        if (live && waiting) return "waiting"
        // The history changed below the cursor, so it starts again.
        if (frame.type === "reset") after = 0
        if (typeof frame.seq === "number" && frame.seq > after) {
          after = frame.seq
          onEvent(frame)
        }
      }
    } catch (error) {
      if (settings.signal?.aborted === true) return "timeout"
      failures += 1
      // A 4xx, such as an unknown run, does not change on a new try.
      const refused =
        error instanceof CommandError &&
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

function cutText(text: string, maxLines: number, maxChars: number): string {
  const lines = text.split("\n")
  let cut = lines.slice(0, maxLines).join("\n")
  if (cut.length > maxChars) cut = cut.slice(0, maxChars)
  return cut.length < text.length ? `${cut}\n... (cut, --json has it all)` : cut
}

// The SDK names a defined tool mcp__server__tool. The UI shows server.tool.
function toolLabel(name: string): string {
  const match = /^mcp__(.+?)__(.+)$/.exec(name)
  return match ? `${match[1]}.${match[2]}` : name
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n")
}

/** The lines of one stored event, for a person. Null for an event with none. */
export function transcriptLines(event: Frame): string | null {
  switch (event.type) {
    case "step.end":
      return event.kind === "text" && typeof event.text === "string"
        ? `${event.text.trim()}\n`
        : null
    case "tool.input":
      return `> ${toolLabel(String(event.toolName))} ${cutText(JSON.stringify(event.input), 1, 300)}`
    case "tool.result": {
      const output = cutText(String(event.output).trimEnd(), 20, 2000)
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

/* ------------------------------------------------------------------
   The commands
------------------------------------------------------------------ */

function runPath(id: string): string {
  return `/api/runs/${encodeURIComponent(id)}`
}

function runLine(run: ApiRun): string {
  return `${run.id}  ${run.agentId} #${run.number}  ${run.state}  ${run.createdAt}  ${run.title}`
}

function runHead(run: ApiRun): string {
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

function effortOf(flags: Flags) {
  if (flags.effort === undefined) return undefined
  const effort = efforts.find((level) => level === flags.effort)
  if (effort === undefined) {
    throw new CommandError(`--effort must be one of ${efforts.join(", ")}.`)
  }
  return effort
}

function modelFields(flags: Flags) {
  const effort = effortOf(flags)
  return {
    ...(flags.model === undefined ? {} : { model: flags.model }),
    ...(effort === undefined ? {} : { effort }),
  }
}

export async function runRunsCommand(
  args: readonly string[],
  deps: RunsCommandDeps,
): Promise<RunsExitCode> {
  const [command, ...rest] = args
  const allowed = command === undefined ? undefined : flagsOf[command]
  if (allowed === undefined) {
    deps.err(runsUsage)
    return 1
  }
  let flags: Flags
  let positionals: string[]
  try {
    const parsed = parseArgs({
      args: [...rest],
      options,
      allowPositionals: true,
      strict: true,
    })
    flags = parsed.values
    positionals = parsed.positionals
  } catch {
    deps.err(runsUsage)
    return 1
  }
  const extra = Object.keys(flags).filter(
    (name) =>
      name !== "url" &&
      name !== "json" &&
      !allowed.includes(name as keyof Flags),
  )
  if (extra.length > 0) {
    deps.err(runsUsage)
    return 1
  }

  const json = flags.json === true
  const client = createClient((flags.url ?? deps.url).replace(/\/+$/, ""))
  const retryMs = deps.retryMs ?? 1000
  const print = (value: unknown, text: string) =>
    deps.out(json ? JSON.stringify(value) : text)

  /**
   * Follows a run to its end, or to the point where it can go no further
   * without the owner. The exit code is 0 only for a run that passed.
   */
  async function watch(
    runId: string,
    seconds: number | undefined,
  ): Promise<RunsExitCode> {
    const abort = new AbortController()
    const timer =
      seconds === undefined
        ? undefined
        : setTimeout(() => abort.abort(), seconds * 1000)
    let state: Awaited<ReturnType<typeof readEvents>>
    try {
      state = await readEvents(
        client,
        runId,
        { follow: true, retryMs, signal: abort.signal },
        (event) => {
          if (json) return deps.out(JSON.stringify(event))
          const lines = transcriptLines(event)
          if (lines !== null) deps.out(lines)
        },
      )
    } finally {
      clearTimeout(timer)
    }
    const again = `agents runs watch ${runId}`
    if (state === "waiting") {
      print(
        { type: "waiting" },
        `The run waits for your approval. Answer it in the console, then follow the run again: ${again}`,
      )
      return 2
    }
    if (state === "timeout") {
      print(
        { type: "timeout", seconds },
        `The run did not end in ${seconds}s. It goes on. Follow it again: ${again}`,
      )
      return 3
    }
    print({ type: "end", state }, `Run ${state}.`)
    return state === "succeeded" ? 0 : 1
  }

  /** Prints a new run, then follows it when the command has --wait. */
  async function started(
    { run }: RunResponse,
    seconds: number | undefined,
  ): Promise<RunsExitCode> {
    print({ run }, runLine(run))
    return flags.wait === true ? watch(run.id, seconds) : 0
  }

  // The flags are checked before a request, so a bad one starts no run.
  function timeoutSeconds(): number | undefined {
    if (flags.timeout === undefined) return undefined
    if (command !== "watch" && flags.wait !== true) {
      throw new CommandError("--timeout needs --wait.")
    }
    const seconds = Number(flags.timeout)
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new CommandError("--timeout must be a number of seconds above 0.")
    }
    return seconds
  }

  const usage = (): 1 => {
    deps.err(runsUsage)
    return 1
  }
  const [first, second, ...more] = positionals

  try {
    const seconds = timeoutSeconds()
    switch (command) {
      case "start": {
        if (first === undefined || more.length > 0) return usage()
        return await started(
          await client.post<RunResponse>("/api/runs", {
            agentId: first,
            ...(second === undefined ? {} : { input: second }),
            ...(flags.repository === undefined
              ? {}
              : { repository: flags.repository }),
            ...modelFields(flags),
          }),
          seconds,
        )
      }
      case "list": {
        if (first !== undefined) return usage()
        const filter = feedFilters.find((name) => name === flags.state)
        if (flags.state !== undefined && filter === undefined) {
          throw new CommandError(
            `--state must be one of ${feedFilters.join(", ")}.`,
          )
        }
        const query = new URLSearchParams()
        if (flags.agent !== undefined) query.set("agent", flags.agent)
        if (filter !== undefined) query.set("filter", filter)
        query.set("limit", flags.limit ?? "20")
        const page = await client.get<AllRunsResponse>(`/api/runs?${query}`)
        const runs = page.feed.flatMap((entry) =>
          entry.kind === "missed" ? [] : [entry.run],
        )
        print(
          { runs, nextCursor: page.nextCursor },
          runs.length === 0 ? "No runs." : runs.map(runLine).join("\n"),
        )
        return 0
      }
      case "show": {
        if (first === undefined || second !== undefined) return usage()
        const detail = await client.get<RunDetailResponse>(runPath(first))
        const events: Frame[] = []
        await readEvents(client, first, { follow: false, retryMs }, (event) => {
          events.push(event)
        })
        const lines = events.flatMap((event) => transcriptLines(event) ?? [])
        print(
          { ...detail, events },
          [runHead(detail.run), "", ...lines].join("\n").trimEnd(),
        )
        return 0
      }
      case "watch": {
        if (first === undefined || second !== undefined) return usage()
        return await watch(first, seconds)
      }
      case "cancel": {
        if (first === undefined || second !== undefined) return usage()
        const body = await client.post<RunResponse>(`${runPath(first)}/cancel`)
        print(body, runLine(body.run))
        return 0
      }
      case "steer": {
        if (first === undefined || second === undefined || more.length > 0) {
          return usage()
        }
        const body = await client.post<SteerRunResponse>(
          `${runPath(first)}/steer`,
          { text: second },
        )
        print(
          body,
          body.kind === "steer"
            ? "Sent. The agent reads it at its next model call."
            : "Kept as a note for your coming answer.",
        )
        return 0
      }
      case "retry": {
        if (first === undefined || second !== undefined) return usage()
        const from = flags.from ?? "step"
        if (from !== "step" && from !== "start") {
          throw new CommandError("--from must be step or start.")
        }
        return await started(
          await client.post<RunResponse>(`${runPath(first)}/retry`, {
            from,
            ...modelFields(flags),
          }),
          seconds,
        )
      }
      case "follow-up": {
        if (first === undefined || second === undefined || more.length > 0) {
          return usage()
        }
        return await started(
          await client.post<RunResponse>(`${runPath(first)}/follow-up`, {
            text: second,
            ...modelFields(flags),
          }),
          seconds,
        )
      }
      default:
        return usage()
    }
  } catch (error) {
    if (!(error instanceof CommandError)) throw error
    deps.err(error.message)
    return 1
  }
}
