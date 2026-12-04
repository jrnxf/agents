// The model proxy of a sandbox (M4 6.11, decision 0003). `claude` runs in
// the sandbox of its run, and the sandbox must not hold the model
// credential. So the service gives each run one Unix socket, `model.sock`,
// in the socket folder of the run beside `proxy.sock` of the egress proxy.
// A relay in the container gives `claude` an address on its loopback, and
// `ANTHROPIC_BASE_URL` names it. The runner mounts the folder and starts the
// relay. This module reads no stream of the run.
//
// For each request the proxy:
// - allows `POST /v1/messages` and `POST /v1/messages/count_tokens` only,
// - allows the models of the run only, and only a model with a price,
// - removes every credential header of the sandbox, then adds the
//   credential of the host, which the pool of the agent picks,
// - reads the token counts of the reply, also of a streamed one, and prices
//   them with platform/budget/prices.ts,
// - refuses a new model request when the run is at its spend cap, and more
//   than MAX_IN_FLIGHT requests at one time,
// - writes one record in `model_requests`.
//
// The status of a refusal is measured (M4 3.1, the cap check): with 402
// `claude` sends the request once and shows the message of the proxy. With
// 400 it sends it 5 more times, and with 403 it reports a failed sign-in.
//
// The credential never leaves this module: no log line, no record and no
// reply holds it. An error text of the model API is redacted first.

import { chmod, mkdir, rm } from "node:fs/promises"
import { join } from "node:path"

import {
  isModelOf,
  priceOf,
  replyCostUsd,
  resolveModel,
  type ReplyTokens,
} from "../budget/prices"
import {
  insertModelRequest,
  readModelSpend,
  type ModelRefusal,
  type ModelRequestRecord,
  type ModelSpend,
} from "../db/model-requests"
import type { Db } from "../db/pool"
import type { Agent, Pool } from "../define"
import { MissingCredentialError, type Credentials } from "../runtime/env"

/** The file name of the socket of the model proxy in the socket folder. */
export const MODEL_SOCKET = "model.sock"

/** The port of the relay for `model.sock` on the loopback of the container. */
export const MODEL_RELAY_PORT = 3129

/**
 * What `claude` holds where it expects a credential, so that it starts. A
 * fixed word, not a secret. The proxy drops it.
 */
export const MODEL_PLACEHOLDER = "proxy-managed"

/** The most requests of one run at one time. No data supports 4 (M4 6.11). */
export const MAX_IN_FLIGHT = 4

/** The beta header that a plan token needs (M4 3.1). */
export const OAUTH_BETA = "oauth-2025-04-20"

const UPSTREAM = "https://api.anthropic.com"

/** The folder of a run in `dir`, as the egress proxy names it. */
const SOCKET_DIR = "socket"

// The paths that the proxy forwards. It sends the path of this set, not the
// path of the request.
const PATHS = new Set(["/v1/messages", "/v1/messages/count_tokens"])

// A request body holds the whole prompt, with images. The model API takes
// 32 MB for a messages request.
const MAX_BODY_BYTES = 32 * 1024 * 1024

// A reply that is not streamed is parsed whole for its usage.
const MAX_PLAIN_REPLY_BYTES = 16 * 1024 * 1024

// The limit of a Unix socket path on Linux, with its closing zero byte.
const MAX_SOCKET_PATH_BYTES = 107

// A sandbox can send refused requests in a loop. The records of a run stop
// at this count, but the first refusal of each kind is always recorded, so
// a refusal for the cap is never lost.
const MAX_REFUSAL_RECORDS = 100

// The error text of the model API in a record.
const MAX_ERROR_CHARS = 2000
/**
 * The bytes of text in one token, for an estimate when a reply has no
 * usage. The Anthropic docs give about 3.5 characters of English text for
 * each token, so 3 errs high.
 */
const BYTES_PER_TOKEN = 3

/** An estimate of the tokens in a number of bytes of text. It errs high. */
function estimateTokens(bytes: number): number {
  return Math.ceil(bytes / BYTES_PER_TOKEN)
}

// Headers that the proxy never forwards: the credential headers of the
// sandbox, and the headers of one connection.
const DROPPED_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "proxy-authorization",
  "cookie",
  "host",
  "connection",
  "keep-alive",
  "proxy-connection",
  "upgrade",
  "te",
  "trailer",
  "transfer-encoding",
  "content-length",
  "accept-encoding",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
])

// Headers of the reply that the proxy does not pass on. Bun decodes the
// body, so its encoding and its length no longer hold.
const DROPPED_REPLY_HEADERS = [
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "set-cookie",
]

// A run id becomes a folder name, as in the egress proxy.
const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/

/** A refused request, for one line in the transcript of the run. */
export type ModelRefusalNote = {
  reason: ModelRefusal
  status: number
  /** The message that the sandbox got. */
  message: string
  path: string
  model: string | null
}

export type ModelProxyOptions = {
  /**
   * The host folder that holds a folder for each run, the same folder as
   * the `dir` of the egress proxy. The socket goes in `<dir>/<run>/socket`.
   */
  dir: string
  db: Db
  /** From the config. The proxy reads the one that the pool of a run picks. */
  credentials: Credentials
  /** The origin of the model API. Default: https://api.anthropic.com. */
  upstream?: string
  /** A line for the log of the service. It never holds the credential. */
  log: (message: string) => void
  /** Called for each refused request that gets a record. */
  onRefusal?: (runId: string, note: ModelRefusalNote) => void
}

export type ModelProxyRun = {
  /** The pool of the agent. It picks the credential (M4 6.11, "Sign-in"). */
  pool: Pool
  /**
   * The model of the agent and the models of `workspace.models`, as ids or
   * aliases. Each must have a price.
   */
  models: readonly string[]
  /** The spend cap of the run, in USD at API prices (`limits.maxUsd`). */
  maxUsd: number
}

/**
 * What the proxy of a run of `agent` allows: the model of the agent and the
 * models of its workspace, its pool and its spend cap. Undefined for an
 * agent with no workspace, which has no sandbox and no proxy.
 */
export function modelProxyRun(agent: Agent): ModelProxyRun | undefined {
  const { workspace, limits } = agent
  if (workspace === undefined || limits.maxUsd === undefined) return undefined
  return {
    pool: agent.pool,
    models: [agent.model, ...workspace.models],
    maxUsd: limits.maxUsd,
  }
}

export type OpenModelProxy = {
  /** The host folder that holds `model.sock`. The sandbox mounts it. */
  socketDir: string
  /** The env pairs that `claude` in the sandbox needs. No secret. */
  env: Record<string, string>
}

export interface ModelProxy {
  /**
   * Opens the socket of a run. A run that has records already, after a
   * restart of the service, keeps its spend, so the cap still holds. An
   * open socket of the same run closes first.
   */
  open(runId: string, run: ModelProxyRun): Promise<OpenModelProxy>
  /**
   * The spend of a run from its records. It waits for the records of the
   * replies that have ended.
   */
  spend(runId: string): Promise<ModelSpend>
  /**
   * Closes the socket of a run. It cuts the replies that are still open,
   * and waits for their records. A run with no socket is a no-op.
   */
  close(runId: string): Promise<void>
}

type Live = {
  runId: string
  credential: { header: "authorization" | "x-api-key"; value: string }
  /** Each allowed model id. */
  models: readonly string[]
  maxUsd: number
  spentUsd: number
  /** The worst cost of the requests that are open, held against the cap. */
  heldUsd: number
  inFlight: number
  refusalRecords: number
  refusalKinds: Set<ModelRefusal>
  server: ReturnType<typeof Bun.serve>
  socket: string
}

const zeroTokens = (): ReplyTokens => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWrite5mTokens: 0,
  cacheWrite1hTokens: 0,
})

/** A whole number of tokens from a field of a usage object. */
function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0
}

/**
 * Adds one usage object of the model API to `tokens`. The counts of a
 * stream are running totals, so the largest value of each field wins. A
 * cache write with no split counts as a 1-hour write, the dearer kind.
 */
function takeUsage(tokens: ReplyTokens, usage: unknown): void {
  if (typeof usage !== "object" || usage === null) return
  const u = usage as Record<string, unknown>
  const max = (key: keyof ReplyTokens, value: number) => {
    tokens[key] = Math.max(tokens[key], value)
  }
  max("inputTokens", count(u.input_tokens))
  max("outputTokens", count(u.output_tokens))
  max("cacheReadTokens", count(u.cache_read_input_tokens))
  const split = u.cache_creation as Record<string, unknown> | null | undefined
  const fiveMinutes = count(split?.ephemeral_5m_input_tokens)
  const oneHour = count(split?.ephemeral_1h_input_tokens)
  const total = count(u.cache_creation_input_tokens)
  if (fiveMinutes + oneHour > 0) {
    max("cacheWrite5mTokens", fiveMinutes)
    max("cacheWrite1hTokens", Math.max(oneHour, total - fiveMinutes))
  } else {
    max("cacheWrite1hTokens", total)
  }
}

/**
 * Reads the usage of a reply as it passes: the `message_start` and
 * `message_delta` events of a stream, or the `usage` of a plain JSON reply.
 */
class UsageMeter {
  readonly tokens = zeroTokens()
  found = false
  /** True when the stream gave message_start, with the usage of the input. */
  started = false
  /** True when the reply gave its final usage. */
  ended = false
  /**
   * The bytes of output that passed: the text of the deltas of a stream, or
   * the whole of a plain reply.
   */
  outputBytes = 0
  private readonly decoder = new TextDecoder()
  private text = ""

  constructor(private readonly streamed: boolean) {}

  push(chunk: Uint8Array): void {
    if (!this.streamed) {
      this.outputBytes += chunk.byteLength
      if (this.outputBytes <= MAX_PLAIN_REPLY_BYTES) {
        this.text += this.decoder.decode(chunk, { stream: true })
      }
      return
    }
    this.text += this.decoder.decode(chunk, { stream: true })
    let end = this.text.indexOf("\n")
    while (end !== -1) {
      this.line(this.text.slice(0, end))
      this.text = this.text.slice(end + 1)
      end = this.text.indexOf("\n")
    }
  }

  finish(): void {
    if (this.streamed) {
      this.line(this.text)
      return
    }
    // A reply over the limit was not kept whole, and has no usage.
    if (this.outputBytes > MAX_PLAIN_REPLY_BYTES) return
    try {
      const body = JSON.parse(this.text) as { usage?: unknown }
      if (body.usage !== undefined) {
        takeUsage(this.tokens, body.usage)
        this.found = true
        this.started = true
        this.ended = true
      }
    } catch {
      // A cut reply has no usage. The proxy estimates its cost.
    }
  }

  private line(raw: string): void {
    const line = raw.trimEnd()
    if (!line.startsWith("data:")) return
    let event: {
      type?: unknown
      message?: { usage?: unknown }
      usage?: unknown
      delta?: Record<string, unknown>
    }
    try {
      event = JSON.parse(line.slice(5))
    } catch {
      return
    }
    if (event.type === "message_start") {
      takeUsage(this.tokens, event.message?.usage)
      this.found = true
      this.started = true
    } else if (event.type === "message_delta") {
      takeUsage(this.tokens, event.usage)
      this.found = true
      this.ended = true
    } else if (event.type === "content_block_delta") {
      // The text, the tool input or the thinking that the model wrote.
      for (const [key, value] of Object.entries(event.delta ?? {})) {
        if (key !== "type" && typeof value === "string") {
          this.outputBytes += value.length
        }
      }
    }
  }
}

function apiError(status: number, type: string, message: string): Response {
  return Response.json(
    { type: "error", error: { type, message } },
    { status, headers: status === 429 ? { "retry-after": "1" } : {} }
  )
}

function describe(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

export function createModelProxy(options: ModelProxyOptions): ModelProxy {
  const { db, credentials, log, onRefusal } = options
  const upstream = (options.upstream ?? UPSTREAM).replace(/\/+$/, "")
  const live = new Map<string, Live>()
  // The record writes of each run that have not ended. close() and spend()
  // wait for them.
  const writes = new Map<string, Set<Promise<void>>>()

  function folder(runId: string): string {
    if (!RUN_ID.test(runId)) {
      throw new Error(`The run id ${JSON.stringify(runId)} is not valid.`)
    }
    return join(options.dir, runId)
  }

  function redact(run: Live, text: string): string {
    return text.replaceAll(run.credential.value, "<redacted>")
  }

  function record(
    run: Live,
    fields: Partial<ModelRequestRecord> & { path: string; status: number }
  ): void {
    const write = insertModelRequest(db, {
      runId: run.runId,
      model: null,
      refusal: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      durationMs: 0,
      error: null,
      ...fields,
    }).catch((error: unknown) => {
      log(
        `The record of a model request of the run ${run.runId} failed: ${redact(run, describe(error))}`
      )
    })
    let set = writes.get(run.runId)
    if (set === undefined) {
      set = new Set()
      writes.set(run.runId, set)
    }
    const pending = set
    pending.add(write)
    void write.finally(() => {
      pending.delete(write)
      if (pending.size === 0 && writes.get(run.runId) === pending) {
        writes.delete(run.runId)
      }
    })
  }

  async function settled(runId: string): Promise<void> {
    for (;;) {
      const pending = writes.get(runId)
      if (pending === undefined || pending.size === 0) return
      await Promise.all(pending)
    }
  }

  function refuse(
    run: Live,
    note: Omit<ModelRefusalNote, "message"> & { type: string },
    message: string,
    started: number
  ): Response {
    const first = !run.refusalKinds.has(note.reason)
    if (first || run.refusalRecords < MAX_REFUSAL_RECORDS) {
      run.refusalKinds.add(note.reason)
      run.refusalRecords += 1
      record(run, {
        path: note.path,
        model: note.model,
        status: note.status,
        refusal: note.reason,
        durationMs: performance.now() - started,
      })
      try {
        onRefusal?.(run.runId, {
          reason: note.reason,
          status: note.status,
          message,
          path: note.path,
          model: note.model,
        })
      } catch (error) {
        log(`The note of a refused model request failed: ${describe(error)}`)
      }
    }
    return apiError(note.status, note.type, message)
  }

  function allowed(run: Live, model: string | null): boolean {
    if (model === null || priceOf(model) === null) return false
    return run.models.some((id) => isModelOf(model, id))
  }

  async function handle(run: Live, request: Request): Promise<Response> {
    const started = performance.now()
    const url = new URL(request.url)
    const path = url.pathname
    if (request.method !== "POST" || !PATHS.has(path)) {
      return refuse(
        run,
        {
          reason: "endpoint",
          status: 404,
          type: "not_found_error",
          path,
          model: null,
        },
        "The model proxy allows only POST /v1/messages and POST /v1/messages/count_tokens.",
        started
      )
    }

    const body = await request.arrayBuffer()
    let model: string | null = null
    let maxTokens = 0
    try {
      const parsed = JSON.parse(new TextDecoder().decode(body)) as unknown
      if (typeof parsed === "object" && parsed !== null) {
        const fields = parsed as { model?: unknown; max_tokens?: unknown }
        if (typeof fields.model === "string") model = fields.model
        maxTokens = count(fields.max_tokens)
      }
    } catch {
      // No model: refused below.
    }
    if (!allowed(run, model)) {
      return refuse(
        run,
        {
          reason: "model",
          status: 402,
          type: "invalid_request_error",
          path,
          model,
        },
        `The model ${model ?? "(none)"} is not allowed for this run. It may use: ${run.models.join(", ")}.`,
        started
      )
    }
    const messages = path === "/v1/messages"
    if (messages && run.spentUsd >= run.maxUsd) {
      return refuse(
        run,
        {
          reason: "cap",
          status: 402,
          type: "invalid_request_error",
          path,
          model,
        },
        `The run reached its model spend limit of ${run.maxUsd} USD.`,
        started
      )
    }
    // The worst cost of this request: the whole body read as input, and
    // all of max_tokens as output. The open requests hold their worst cost
    // against the cap, so parallel requests cannot pass it together. A
    // request that would pass it waits (429) for the others to end, and the
    // cap refusal (402) comes only when the spend that ended reaches it.
    const worstUsd = messages
      ? replyCostUsd(model as string, {
          ...zeroTokens(),
          inputTokens: estimateTokens(body.byteLength),
          outputTokens: maxTokens,
        })
      : 0
    if (
      messages &&
      run.inFlight > 0 &&
      run.spentUsd + run.heldUsd >= run.maxUsd
    ) {
      return refuse(
        run,
        { reason: "busy", status: 429, type: "rate_limit_error", path, model },
        "The open model requests of the run may reach its spend limit. Try again when one ends.",
        started
      )
    }
    if (run.inFlight >= MAX_IN_FLIGHT) {
      return refuse(
        run,
        { reason: "busy", status: 429, type: "rate_limit_error", path, model },
        `The run has ${MAX_IN_FLIGHT} model requests open. Try again when one ends.`,
        started
      )
    }

    const headers = new Headers()
    const betas: string[] = []
    request.headers.forEach((value, name) => {
      const key = name.toLowerCase()
      if (DROPPED_HEADERS.has(key)) return
      if (key === "anthropic-beta") {
        betas.push(
          ...value
            .split(",")
            .map((beta) => beta.trim())
            .filter(Boolean)
        )
        return
      }
      headers.set(key, value)
    })
    if (run.credential.header === "authorization") {
      if (!betas.includes(OAUTH_BETA)) betas.push(OAUTH_BETA)
      headers.set("authorization", `Bearer ${run.credential.value}`)
    } else {
      headers.set("x-api-key", run.credential.value)
    }
    if (betas.length > 0) headers.set("anthropic-beta", betas.join(","))

    run.inFlight += 1
    run.heldUsd += worstUsd
    let open = true
    const release = () => {
      if (open) {
        open = false
        run.inFlight -= 1
        run.heldUsd = Math.max(0, run.heldUsd - worstUsd)
      }
    }

    let reply: Response
    try {
      reply = await fetch(`${upstream}${path}${url.search}`, {
        method: "POST",
        headers,
        body,
        signal: request.signal,
      })
    } catch (error) {
      release()
      const message = redact(run, describe(error))
      if (!request.signal.aborted) {
        log(
          `The model proxy of the run ${run.runId} could not reach the model API: ${message}`
        )
      }
      record(run, {
        path,
        model,
        status: 502,
        durationMs: performance.now() - started,
        error: message.slice(0, MAX_ERROR_CHARS),
      })
      return apiError(
        502,
        "api_error",
        "The model proxy could not reach the model API."
      )
    }

    const out = new Headers(reply.headers)
    for (const name of DROPPED_REPLY_HEADERS) out.delete(name)

    if (reply.status >= 400 || reply.body === null) {
      const text = redact(run, await reply.text().catch(() => ""))
      release()
      if (reply.status >= 400) {
        log(
          `The model API answered ${reply.status} to a request of the run ${run.runId}: ${text.slice(0, 500)}`
        )
      }
      record(run, {
        path,
        model,
        status: reply.status,
        durationMs: performance.now() - started,
        error: reply.status >= 400 ? text.slice(0, MAX_ERROR_CHARS) : null,
      })
      return new Response(text, { status: reply.status, headers: out })
    }

    const streamed = (reply.headers.get("content-type") ?? "").includes(
      "text/event-stream"
    )
    const meter = new UsageMeter(streamed)
    const reader = reply.body.getReader()
    let done = false
    const finish = (error: string | null) => {
      if (done) return
      done = true
      release()
      meter.finish()
      const tokens = messages ? meter.tokens : zeroTokens()
      // A reply that was cut, or that gave no final usage, still cost what
      // the model wrote. The model API bills those tokens, so the proxy
      // estimates them from the bytes, and errs high.
      const estimated = messages && !meter.ended
      if (estimated) {
        if (!meter.started) {
          tokens.inputTokens = Math.max(
            tokens.inputTokens,
            estimateTokens(body.byteLength)
          )
        }
        tokens.outputTokens = Math.max(
          tokens.outputTokens,
          estimateTokens(meter.outputBytes)
        )
        if (error === null) {
          log(`A reply of the model API to the run ${run.runId} had no usage.`)
        }
      }
      const costUsd = messages ? replyCostUsd(model as string, tokens) : 0
      run.spentUsd += costUsd
      const note = estimated
        ? "The cost is an estimate, because the reply gave no final usage."
        : null
      record(run, {
        path,
        model,
        status: reply.status,
        inputTokens: tokens.inputTokens,
        outputTokens: tokens.outputTokens,
        cacheReadTokens: tokens.cacheReadTokens,
        cacheWriteTokens: tokens.cacheWrite5mTokens + tokens.cacheWrite1hTokens,
        costUsd,
        durationMs: performance.now() - started,
        error:
          error === null ? note : note === null ? error : `${error} ${note}`,
      })
    }

    const passed = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { value, done: ended } = await reader.read()
          if (ended) {
            finish(null)
            controller.close()
            return
          }
          meter.push(value)
          controller.enqueue(value)
        } catch (error) {
          finish(redact(run, `The reply was cut: ${describe(error)}`))
          controller.error(error)
        }
      },
      async cancel(reason) {
        finish("The sandbox closed the reply before its end.")
        await reader.cancel(reason).catch(() => undefined)
      },
    })
    return new Response(passed, { status: reply.status, headers: out })
  }

  async function close(runId: string): Promise<void> {
    const run = live.get(runId)
    if (run !== undefined) {
      live.delete(runId)
      await run.server.stop(true)
      await rm(run.socket, { force: true })
    }
    await settled(runId)
  }

  // The open calls of one run, in order, so two calls cannot both start a
  // server on the same socket.
  const opening = new Map<string, Promise<unknown>>()

  return {
    open(runId, input) {
      const before = opening.get(runId) ?? Promise.resolve()
      const next = before
        .catch(() => undefined)
        .then(() => openNow(runId, input))
      opening.set(runId, next)
      const forget = () => {
        if (opening.get(runId) === next) opening.delete(runId)
      }
      next.then(forget, forget)
      return next
    },

    async spend(runId) {
      await settled(runId)
      return readModelSpend(db, runId)
    },

    close,
  }

  async function openNow(
    runId: string,
    input: ModelProxyRun
  ): Promise<OpenModelProxy> {
    const dir = folder(runId)
    const socketDir = join(dir, SOCKET_DIR)
    const socket = join(socketDir, MODEL_SOCKET)
    if (Buffer.byteLength(socket) > MAX_SOCKET_PATH_BYTES) {
      throw new Error(
        `The socket path of the model proxy of the run ${runId} is longer than ${MAX_SOCKET_PATH_BYTES} bytes. Use a shorter DATA_DIR.`
      )
    }
    const value =
      input.pool === "plan" ? credentials.planToken : credentials.apiKey
    if (value === undefined || value === "") {
      throw new MissingCredentialError(
        input.pool,
        input.pool === "plan" ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY"
      )
    }
    if (!(Number.isFinite(input.maxUsd) && input.maxUsd > 0)) {
      throw new Error(
        `The spend cap of the run ${runId} must be a number above 0, not ${input.maxUsd}.`
      )
    }
    const models = [...new Set(input.models.map(resolveModel))]
    if (models.length === 0) {
      throw new Error(`The run ${runId} names no model for its proxy.`)
    }
    for (const model of models) {
      if (priceOf(model) === null) {
        throw new Error(
          `The model ${model} has no price in platform/budget/prices.ts, so the model proxy cannot allow it.`
        )
      }
    }

    await close(runId)
    const { usd } = await readModelSpend(db, runId)

    // The folder of the run is the account's alone. The relay of the
    // sandbox runs as another user, so it must pass the socket folder.
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await mkdir(socketDir, { recursive: true, mode: 0o755 })
    await chmod(socketDir, 0o755)
    await rm(socket, { force: true })

    const run: Live = {
      runId,
      credential:
        input.pool === "plan"
          ? { header: "authorization", value }
          : { header: "x-api-key", value },
      models,
      maxUsd: input.maxUsd,
      spentUsd: usd,
      heldUsd: 0,
      inFlight: 0,
      refusalRecords: 0,
      refusalKinds: new Set(),
      socket,
      server: undefined as unknown as Live["server"],
    }
    // The model can think for minutes between two events of a stream,
    // and the idle timeout of Bun (10s by default) cuts the reply. The
    // types of Bun leave idleTimeout out of a Unix socket server, but Bun
    // 1.4.4 obeys it there. server.timeout() in fetch does not cover the
    // body of the reply.
    const noIdleTimeout = { idleTimeout: 0 } as object
    run.server = Bun.serve({
      unix: socket,
      maxRequestBodySize: MAX_BODY_BYTES,
      ...noIdleTimeout,
      fetch: (request) => handle(run, request),
      error: (error) => {
        log(
          `The model proxy of the run ${runId} failed on a request: ${redact(run, describe(error))}`
        )
        return apiError(500, "api_error", "The model proxy failed.")
      },
    })
    await chmod(socket, 0o666)
    live.set(runId, run)
    return {
      socketDir,
      env: {
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${MODEL_RELAY_PORT}`,
        ANTHROPIC_API_KEY: MODEL_PLACEHOLDER,
      },
    }
  }
}
