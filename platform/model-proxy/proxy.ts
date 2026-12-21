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
// - refuses a server tool, an MCP server and a feature that bills past the
//   price table (blockedFeature),
// - removes every credential header of the sandbox, then adds the
//   credential of the host, which the pool of the agent picks,
// - reads each reply to its end, also when the sandbox stops reading, and
//   prices its token counts with platform/budget/prices.ts,
// - refuses a new model request when the run is at its spend cap, and more
//   than MAX_IN_FLIGHT requests at one time. A request that would pass the
//   cap with the open requests of the run waits for them to end,
// - refuses a body over MAX_BODY_BYTES with 413 `request_too_large`, as the
//   Messages API does over its own cap,
// - writes one record in `model_requests`, once, by a request id that it
//   makes before the send,
// - reads the rate limit headers of a plan-pool reply, as `claude` does, for
//   the plan windows of the budget.
//
// The records are the one source of the cost of a sandbox run (M4 6.11).
// Their insert adds each cost to the run row. Until a record is in the
// database, the proxy keeps its cost in the ledger of the run, and the
// budget counts it from `pending`: the worst cost of an open request, and
// the cost of a record that is not written yet. A record that fails its
// tries waits in one queue for all runs, and the proxy writes it again.
//
// The status of a refusal is measured (M4 3.1, the cap check): with 402
// `claude` sends the request once and shows the message of the proxy. With
// 400 it sends it 5 more times, and with 403 it reports a failed sign-in.
//
// The credential never leaves this module: no log line, no record and no
// reply holds it. An error text of the model API is redacted first.

import { randomUUID } from "node:crypto"
import { chmod, mkdir, rm } from "node:fs/promises"
import { join } from "node:path"

import {
  isModelOf,
  priceOf,
  replyCostUsd,
  resolveModel,
  WEB_SEARCH_USD,
  type ReplyTokens,
} from "../budget/prices"
import {
  insertModelRequest,
  readModelSpend,
  type ModelRefusal,
  type ModelRequestRecord,
} from "../db/model-requests"
import { runModels, type Agent, type Pool } from "../define"
import { MissingCredentialError, type Credentials } from "../runtime/env"
import {
  credentialOf,
  MODEL_API_ORIGIN,
  setCredentialHeaders,
  type ModelCredential,
} from "./credential"

import type {
  RateLimitSampleEvent,
  ServiceLineEvent,
} from "@jrnxf/agents/chat/protocol"

import type { LiveSpend } from "../budget/rules"
import type { Db } from "../db/pool"
import type { NetworkLevel } from "../sandbox/network"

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

/** The folder of a run in `dir`, as the egress proxy names it. */
const SOCKET_DIR = "socket"

// The paths that the proxy forwards. It sends the path of this set, not the
// path of the request.
const PATHS = new Set(["/v1/messages", "/v1/messages/count_tokens"])

// A request body holds the whole prompt, with images. The model API takes
// 32 MB for a messages request.
const MAX_BODY_BYTES = 32 * 1024 * 1024

/**
 * Why a run failed when the proxy refused a request over its body cap
 * (interactive session spec 5.5). The next request of the session would
 * carry the same history, so the chat cannot go on.
 */
export const TOO_LARGE_MESSAGE =
  "The thread is too large for one model request (over 32 MiB). Start a new thread."

// A reply that is not streamed is parsed whole for its usage.
const MAX_PLAIN_REPLY_BYTES = 16 * 1024 * 1024

// The bytes of a reply that wait for a sandbox that does not read. Past
// this, the proxy cuts the reply to the sandbox and reads on alone.
const MAX_QUEUED_BYTES = 16 * 1024 * 1024

// The limit of a Unix socket path on Linux, with its closing zero byte.
const MAX_SOCKET_PATH_BYTES = 107

// A sandbox can send refused requests in a loop. The records of a run stop
// at this count, but the first refusal of each kind is always recorded, so
// a refusal for the cap is never lost.
const MAX_REFUSAL_RECORDS = 100

/**
 * The longest wait of a request for the open requests of its run to end
 * (waitForRoom). `claude` cuts a request after 10m with no answer
 * (API_TIMEOUT_MS), so the wait ends well before that.
 */
export const HOLD_WAIT_MS = 5 * 60 * 1000

// The error text of the model API in a record.
const MAX_ERROR_CHARS = 2000

// A path or a model name of the sandbox in a refusal record or note. A
// sandbox can send a model name of megabytes.
const MAX_NAME_CHARS = 200

/** The tries of one record write, and the wait before the next try. */
const RECORD_TRIES = 3
const RECORD_RETRY_MS = 250

/**
 * The records that wait in the queue for a new write, for all runs. At this
 * count the proxy refuses each new model request (429), so the memory stays
 * bounded: past it, only the requests that are open now can add a record.
 */
export const MAX_UNWRITTEN_RECORDS = 1000

/** The wait before the queue tries again. It doubles after each failure. */
const QUEUE_RETRY_MIN_MS = 1000
const QUEUE_RETRY_MAX_MS = 60_000

// The message of a refusal note, which names the model of the sandbox.
const MAX_NOTE_CHARS = 1000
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
// sandbox, and the headers of one connection. The proxy sends the JSON that
// its rules read, not the bytes of the sandbox, so the encoding and the
// length of the sandbox body no longer hold.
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
  "content-encoding",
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

// The plan windows that a reply of the model API names in its headers, as
// `claude` 2.1.332 reads them: the window name, then the short name of its
// headers, `anthropic-ratelimit-unified-<short>-<field>`. `claude` reads no
// status for the overage window, so it takes the status of the reply.
const PLAN_WINDOWS = [
  ["five_hour", "5h"],
  ["seven_day", "7d"],
  ["seven_day_overage_included", "7d_oi"],
  ["overage", "overage"],
] as const

const UNIFIED = "anthropic-ratelimit-unified-"

function headerNumber(headers: Headers, name: string): number | null {
  const text = headers.get(name)
  if (text === null || text === "") return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

/**
 * The samples of the plan windows in the headers of a reply, as the mapper
 * makes them from the rate limit event of `claude` (map-events.ts): the
 * window that the reply names first, with the status of the reply, then the
 * other windows of the headers.
 */
export function planSamples(headers: Headers): RateLimitSampleEvent[] {
  const samples = new Map<string, RateLimitSampleEvent>()
  const status = headers.get(`${UNIFIED}status`)
  const claim = headers.get(`${UNIFIED}representative-claim`)
  const hasClaim = claim !== null && claim !== ""
  for (const [window, short] of PLAN_WINDOWS) {
    const utilization = headerNumber(headers, `${UNIFIED}${short}-utilization`)
    const resetsAt = headerNumber(headers, `${UNIFIED}${short}-reset`)
    const own =
      window === "overage" ? null : headers.get(`${UNIFIED}${short}-status`)
    if (utilization === null && resetsAt === null && own === null) continue
    samples.set(window, {
      type: "rate_limit.sample",
      window,
      utilization,
      resetsAt,
      // The status of the reply belongs to the claim window alone (below),
      // so a window with no status of its own is not rejected by it. With
      // no claim, the reply status is the best guess for each window.
      status: own ?? (hasClaim ? "allowed" : (status ?? "allowed")),
    })
  }
  if (!hasClaim && status !== null && samples.size === 0) {
    // A rejection that names no window still pauses the run.
    samples.set("", {
      type: "rate_limit.sample",
      window: null,
      utilization: null,
      resetsAt: headerNumber(headers, `${UNIFIED}reset`),
      status,
    })
  }
  if (hasClaim && claim !== null && status !== null) {
    const named = samples.get(claim)
    samples.set(claim, {
      type: "rate_limit.sample",
      window: claim,
      utilization: named?.utilization ?? null,
      resetsAt:
        headerNumber(headers, `${UNIFIED}reset`) ?? named?.resetsAt ?? null,
      status,
    })
  }
  return [...samples.values()]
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
  /**
   * A line for the stream of a run: a refused request that gets a record,
   * the spend of the run when it changes, and a sample of a plan window
   * when it changes. It never holds the credential.
   */
  onLine?: (runId: string, line: ServiceLineEvent) => void
  /**
   * The longest wait of a request for room under the spend cap of its run,
   * before a 429. Default HOLD_WAIT_MS.
   */
  holdWaitMs?: number
}

export type ModelProxyRun = {
  /** The agent of the run. The budget counts the pending spend by agent. */
  agentId: string
  /** The pool of the agent. It picks the credential (M4 6.11, "Sign-in"). */
  pool: Pool
  /**
   * The model of the run first, then the model of the agent and the models
   * of `workspace.models`, as ids or aliases. Each must have a price.
   */
  models: readonly string[]
  /**
   * The spend cap of the run, in USD at API prices: the cap of a ticket
   * retry, else `limits.maxUsd` of the agent.
   */
  maxUsd: number
  /**
   * The network level of this start of the run. Only `full` allows the web
   * search server tool (M4 6.11, D28). Each open reads it again, so a resume
   * at a lower level closes search.
   */
  network: NetworkLevel
}

/**
 * What the proxy of a run of `agent` allows: the model of the run, the model
 * of the agent and the models of its workspace, its pool, its spend cap and
 * its network level.
 * `model` is the stored model of the run, checked with `assertRunModel`.
 * `runMaxUsd` is the cap of the run itself, from a ticket retry. It wins over
 * the cap of the agent (retry from a workspace spec 4.4).
 * Undefined for an agent with no workspace, which has no sandbox and no
 * proxy.
 */
export function modelProxyRun(
  agent: Agent,
  model: string,
  network: NetworkLevel,
  runMaxUsd: number | null,
): ModelProxyRun | undefined {
  const { workspace, limits } = agent
  if (workspace === undefined || limits.maxUsd === undefined) return undefined
  return {
    agentId: agent.id,
    pool: agent.pool,
    models: [...new Set([model, ...runModels(agent)])],
    maxUsd: runMaxUsd ?? limits.maxUsd,
    network,
  }
}

export type OpenModelProxy = {
  /** The host folder that holds `model.sock`. The sandbox mounts it. */
  socketDir: string
  /** The env pairs that `claude` in the sandbox needs. No secret. */
  env: Record<string, string>
}

/** How the socket of a run ended. */
export type ModelProxyEnd = {
  /**
   * True when the proxy refused a model request of this open for the spend
   * cap of the run, and let no later model request through.
   */
  capRefused: boolean
  /**
   * True when the proxy refused a request of this open for its body cap,
   * and let no later model request through. Absent means false.
   */
  tooLarge?: boolean
  /**
   * The spend of the run after its requests ended, as the last `model.spend`
   * line would give it: no request holds its worst cost now. Null when the
   * run had no open socket. The stream of the run has ended at a close, so
   * the caller stores it (M4 6.11).
   */
  spendUsd: number | null
}

export type ModelProxy = {
  /**
   * Opens the socket of a run. A run that has records already, after a
   * restart of the service, keeps its spend, so the cap still holds. An
   * open socket of the same run closes first.
   */
  open(runId: string, run: ModelProxyRun): Promise<OpenModelProxy>
  /**
   * The spend that the run rows do not hold yet, by agent and by pool: the
   * worst cost of each open request, and the cost of each record that is
   * not in the database yet. The budget adds it to the stored sums, so it
   * sees a request while it is open, and a cost whose record waits.
   */
  pending: LiveSpend
  /**
   * Closes the socket of a run. It cuts the replies that are still open,
   * and waits for their records. A run with no socket is a no-op.
   */
  close(runId: string): Promise<ModelProxyEnd>
  /**
   * Tries once more to write the records that wait in memory, before the
   * service stops. It logs the cost of a record that it could not write.
   */
  flush(): Promise<void>
}

// A figure in dollars, to the micro dollar.
function micro(usd: number): number {
  return Math.round(usd * 1e6) / 1e6
}

/**
 * The spend of one run. It outlives the socket while a record of the run
 * waits for its write, so the budget keeps that cost.
 */
type Ledger = {
  runId: string
  agentId: string
  pool: Pool
  /**
   * The cost of the replies that ended: the records in the database at the
   * open, the records that wait, and every reply since.
   */
  spentUsd: number
  /** The worst cost of the requests that are open, held against the cap. */
  heldUsd: number
  /** The open requests that hold their worst cost against the cap. */
  holders: number
  /** The records that are not in the database yet, and their cost. */
  unwritten: number
  unwrittenUsd: number
  /** See ModelProxyEnd. Each open starts it again. */
  capRefused: boolean
  /** See ModelProxyEnd. Each open starts it again. */
  tooLarge: boolean
  /** True while the socket is open. */
  open: boolean
  /** The figures of the last `model.spend` line. */
  reportedSpentUsd: number | null
  reportedHeldUsd: number | null
  /** The last sample of each plan window that went to the stream. */
  samples: Map<string, string>
}

type Live = {
  runId: string
  ledger: Ledger
  credential: ModelCredential
  /** Each allowed model id. */
  models: readonly string[]
  maxUsd: number
  /** True on a run at `full`: the web search server tool passes. */
  search: boolean
  /** Plan-pool replies feed the plan windows. */
  pool: Pool
  inFlight: number
  /** One promise for each request that holds a place. It ends after the record. */
  replies: Set<Promise<void>>
  /** Cuts the requests of the model API when the proxy of the run closes. */
  abort: AbortController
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

/** The largest cache-write counts that the usage of one reply gave. */
type CacheWrites = { total: number; fiveMinutes: number; oneHour: number }

/**
 * Adds one usage object of the model API to `tokens`. The counts of a
 * stream are running totals, so the largest value of each field wins. A
 * cache write with no split counts as a 1-hour write, the dearer kind.
 */
function takeUsage(
  tokens: ReplyTokens,
  writes: CacheWrites,
  usage: unknown,
): void {
  if (typeof usage !== "object" || usage === null) return
  const u = usage as Record<string, unknown>
  const max = (key: keyof ReplyTokens, value: number) => {
    tokens[key] = Math.max(tokens[key], value)
  }
  max("inputTokens", count(u.input_tokens))
  max("outputTokens", count(u.output_tokens))
  max("cacheReadTokens", count(u.cache_read_input_tokens))
  const split = u.cache_creation as Record<string, unknown> | null | undefined
  writes.total = Math.max(writes.total, count(u.cache_creation_input_tokens))
  writes.fiveMinutes = Math.max(
    writes.fiveMinutes,
    count(split?.ephemeral_5m_input_tokens),
  )
  writes.oneHour = Math.max(
    writes.oneHour,
    count(split?.ephemeral_1h_input_tokens),
  )
  // From the largest counts, in any order of the events: the part of the
  // total that no split names counts at the 1-hour rate, so it errs high.
  tokens.cacheWrite5mTokens = writes.fiveMinutes
  tokens.cacheWrite1hTokens = Math.max(
    writes.oneHour,
    writes.total - writes.fiveMinutes,
  )
}

/**
 * Reads the usage of a reply as it passes: the `message_start` and
 * `message_delta` events of a stream, or the `usage` of a plain JSON reply.
 */
class UsageMeter {
  readonly tokens = zeroTokens()
  private readonly writes: CacheWrites = {
    total: 0,
    fiveMinutes: 0,
    oneHour: 0,
  }
  found = false
  /** True when the stream gave message_start, with the usage of the input. */
  started = false
  /** True when the reply gave its final usage. */
  ended = false
  /** The `error.type` of an error event of the stream, or null. */
  errorType: string | null = null
  /** The searches of the web search server tool that the reply ran. */
  searches = 0
  /**
   * The searches that a stream started. A reply that is cut before its
   * final usage is billed for the searches that ran, so this count stands
   * in for it. A failed search is free, so it can err high.
   */
  searchStarts = 0
  /**
   * The bytes of the search results that a stream gave. The model reads
   * them as input, so a cut reply adds them to its estimate. Their content
   * is encrypted and longer than its text, so the estimate errs high.
   */
  searchResultBytes = 0

  /**
   * Adds one usage object. The search count of a stream is a running total
   * too, in `server_tool_use.web_search_requests`.
   */
  private take(usage: unknown): void {
    takeUsage(this.tokens, this.writes, usage)
    const tools = (usage as { server_tool_use?: unknown } | null | undefined)
      ?.server_tool_use as Record<string, unknown> | null | undefined
    this.searches = Math.max(this.searches, count(tools?.web_search_requests))
  }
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
        this.take(body.usage)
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
      content_block?: { type?: unknown; name?: unknown }
      error?: { type?: unknown }
    }
    try {
      event = JSON.parse(line.slice(5))
    } catch {
      return
    }
    if (event.type === "error") {
      // The model API can end a stream with an error event after its
      // status 200, such as overloaded_error.
      const type = event.error?.type
      if (typeof type === "string") this.errorType = type
    } else if (event.type === "message_start") {
      this.take(event.message?.usage)
      this.found = true
      this.started = true
    } else if (event.type === "message_delta") {
      this.take(event.usage)
      this.found = true
      this.ended = true
    } else if (
      event.type === "content_block_start" &&
      event.content_block?.type === "server_tool_use" &&
      event.content_block.name === "web_search"
    ) {
      this.searchStarts += 1
    } else if (
      event.type === "content_block_start" &&
      event.content_block?.type === "web_search_tool_result"
    ) {
      this.searchResultBytes += Buffer.byteLength(
        JSON.stringify(event.content_block),
      )
    } else if (event.type === "content_block_delta") {
      // The text, the tool input or the thinking that the model wrote.
      // The signature of a thinking block is not output, so it is left out.
      for (const [key, value] of Object.entries(event.delta ?? {})) {
        if (
          key !== "type" &&
          key !== "signature" &&
          typeof value === "string"
        ) {
          this.outputBytes += Buffer.byteLength(value)
        }
      }
    }
  }
}

// Tool types that `claude` runs itself, in the sandbox. Every other typed
// tool runs on the model API (web fetch, web search, code execution, an MCP
// toolset): it reaches the network past the egress proxy of the run. The
// proxy refuses them all, except web search on a run at `full` (M4 6.11).
const CLIENT_TOOL_TYPE = /^(custom|(bash|text_editor|computer|memory)_\d{8})$/

// The one server tool that a run at `full` may send (M4 6.11, D28): the
// basic web search, which `claude` 2.1.332 sends with `max_uses: 8`. The
// later versions run code execution on the model API to filter results,
// and code execution stays off, so they are refused.
const WEB_SEARCH_TOOL_TYPE = "web_search_20250305"

// The most searches that one request may allow: the `max_uses` of
// `claude` 2.1.332. The worst cost of a request holds the fee of each one,
// so a larger value from a crafted request could hold the cap of the run,
// and the budget of its pool, for nothing.
const MAX_SEARCH_USES = 8

// The keys of a web search tool that the proxy passes. The fee of another
// key, such as `search_profile`, is not known.
const WEB_SEARCH_KEYS = new Set([
  "type",
  "name",
  "max_uses",
  "allowed_domains",
  "blocked_domains",
  "user_location",
  "cache_control",
])

/** True for a web search tool that a run at `full` may send. */
function allowedSearch(tool: object): boolean {
  const { type, max_uses } = tool as { type?: unknown; max_uses?: unknown }
  return (
    type === WEB_SEARCH_TOOL_TYPE &&
    typeof max_uses === "number" &&
    Number.isInteger(max_uses) &&
    max_uses >= 1 &&
    max_uses <= MAX_SEARCH_USES &&
    Object.keys(tool).every((key) => WEB_SEARCH_KEYS.has(key))
  )
}

/**
 * The most searches that the web search tools of a request allow, from
 * their `max_uses`. A tool with no `max_uses` gets no count: blockedFeature
 * refuses it.
 */
function searchUses(body: Record<string, unknown>): number {
  if (!Array.isArray(body.tools)) return 0
  let uses = 0
  for (const tool of body.tools as unknown[]) {
    if (typeof tool !== "object" || tool === null) continue
    const { type, max_uses } = tool as { type?: unknown; max_uses?: unknown }
    if (type === WEB_SEARCH_TOOL_TYPE) uses += count(max_uses)
  }
  return uses
}

// Beta headers that reach the network from the model API, or that change
// the price of a reply past the price table (a long context, fast mode).
const BLOCKED_BETAS = ["context-1m", "fast-mode", "mcp-client"]

/**
 * The query of a request to the model API. Only `beta`, which `claude`
 * sends, passes. The rules check no other key.
 */
function query(url: URL): string {
  const beta = url.searchParams.get("beta")
  return beta === null ? "" : `?${new URLSearchParams({ beta })}`
}

/**
 * The first feature of a request that the proxy does not allow, or null.
 * These are the body fields and the beta headers that let the model API
 * reach the network for the sandbox, or that bill a reply at a rate that
 * the price table does not hold.
 */
function blockedFeature(
  body: Record<string, unknown>,
  betas: readonly string[],
  search: boolean,
): string | null {
  for (const field of ["mcp_servers", "container"]) {
    if (body[field] !== undefined && body[field] !== null) return field
  }
  const allowedValues: Record<string, readonly unknown[]> = {
    speed: ["standard"],
    inference_geo: ["global"],
    service_tier: ["auto", "standard_only"],
  }
  for (const [field, values] of Object.entries(allowedValues)) {
    const value = body[field]
    if (value !== undefined && value !== null && !values.includes(value)) {
      return `${field} ${JSON.stringify(value)}`
    }
  }
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools as unknown[]) {
      if (typeof tool !== "object" || tool === null) continue
      const type = (tool as { type?: unknown }).type
      if (type === undefined || type === null) continue
      if (search && allowedSearch(tool)) continue
      if (typeof type !== "string" || !CLIENT_TOOL_TYPE.test(type)) {
        return `the tool type ${JSON.stringify(type)}`
      }
    }
  }
  const beta = betas.find((name) =>
    BLOCKED_BETAS.some((blocked) => name.startsWith(blocked)),
  )
  if (beta !== undefined) return `the beta ${beta}`
  const source = remoteSource([body.system, body.messages])
  return source === null ? null : `a content source of type ${source}`
}

// The source types of an image or a document that the request itself
// holds. A `url` source makes the model API fetch the URL, and a `file`
// source reads a file of the host account.
const INLINE_SOURCES = new Set(["base64", "text", "content"])

/**
 * The type of the first content source that the request does not hold
 * itself, or null. It looks at every depth, as a tool result can hold an
 * image too, but not in the input of a tool call.
 */
function remoteSource(roots: unknown[]): string | null {
  const stack = [...roots]
  while (stack.length > 0) {
    const value = stack.pop()
    if (typeof value !== "object" || value === null) continue
    if (Array.isArray(value)) {
      stack.push(...(value as unknown[]))
      continue
    }
    const node = value as Record<string, unknown>
    const source = node.source as { type?: unknown } | null | undefined
    if (
      typeof source === "object" &&
      source !== null &&
      !INLINE_SOURCES.has(source.type as string)
    ) {
      return JSON.stringify(source.type ?? null)
    }
    for (const [key, child] of Object.entries(node)) {
      // The input of a tool call is what the model wrote, not content.
      if (key === "input") continue
      if (typeof child === "object" && child !== null) stack.push(child)
    }
  }
  return null
}

// The body of a request, or null when it passes MAX_BODY_BYTES. A body with
// no Content-Length is read until it passes the cap.
async function readCapped(request: Request): Promise<ArrayBuffer | null> {
  const declared = Number(request.headers.get("content-length") ?? 0)
  if (declared > MAX_BODY_BYTES) return null
  if (request.body === null) return new ArrayBuffer(0)
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of request.body) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) return null
    chunks.push(chunk)
  }
  return Bun.concatArrayBuffers(chunks)
}

// The `error.type` of a JSON error body of the model API: a field, not the
// text. Null for a body that is not one.
export function errorTypeOf(body: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return null
  }
  if (typeof parsed !== "object" || parsed === null) return null
  const error = (parsed as { error?: unknown }).error
  if (typeof error !== "object" || error === null) return null
  const type = (error as { type?: unknown }).type
  return typeof type === "string" ? type.slice(0, MAX_NAME_CHARS) : null
}

function apiError(status: number, type: string, message: string): Response {
  return Response.json(
    { type: "error", error: { type, message } },
    { status, headers: status === 429 ? { "retry-after": "1" } : {} },
  )
}

// A write that the database refuses for its data, as a record whose run is
// gone: SQLSTATE class 22 (data) or 23 (integrity). A later try fails the
// same way, so the record must not wait in the queue.
function isPermanent(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : ""
  return code.startsWith("22") || code.startsWith("23")
}

function describe(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

export function createModelProxy(options: ModelProxyOptions): ModelProxy {
  const { db, credentials, log, onLine } = options
  const holdWaitMs = options.holdWaitMs ?? HOLD_WAIT_MS
  const upstream = (options.upstream ?? MODEL_API_ORIGIN).replace(/\/+$/, "")
  const live = new Map<string, Live>()
  // The spend of each run with an open socket, or with a record that waits.
  const ledgers = new Map<string, Ledger>()
  // The records whose writes failed every try, for all runs, in order. One
  // loop writes them again (M4 6.11).
  const queue: { record: ModelRequestRecord; written: () => void }[] = []
  let queueTimer: ReturnType<typeof setTimeout> | null = null
  // The loop that writes the queue now, or null.
  let draining: Promise<void> | null = null
  // While above 0, the loop stops after its current write and no new one
  // starts: an open reads the records and the queue as one picture.
  let drainHolds = 0
  let queueWaitMs = QUEUE_RETRY_MIN_MS
  // Set by flush(): the database closes next, so no timer may write later.
  let stopped = false
  // The record writes of each run that have not ended. close() waits for
  // them. A write that fails its tries ends when its record is in the queue.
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

  function line(runId: string, body: ServiceLineEvent): void {
    try {
      onLine?.(runId, body)
    } catch (error) {
      log(`A line of the model proxy failed: ${describe(error)}`)
    }
  }

  // The figure of the cap: the replies that ended, and the worst cost of the
  // open requests.
  function spendOf(ledger: Ledger): number {
    return micro(ledger.spentUsd + ledger.heldUsd)
  }

  // The spend on the page of the run. The page shows the replies that ended,
  // and the worst cost of the open requests apart, because that reserve
  // drops to 0 between two requests. A line goes out when a figure changes.
  function report(ledger: Ledger): void {
    const spentUsd = micro(ledger.spentUsd)
    const heldUsd = micro(ledger.heldUsd)
    if (
      spentUsd === ledger.reportedSpentUsd &&
      heldUsd === ledger.reportedHeldUsd
    ) {
      return
    }
    ledger.reportedSpentUsd = spentUsd
    ledger.reportedHeldUsd = heldUsd
    line(ledger.runId, {
      type: "model.spend",
      usd: spendOf(ledger),
      spentUsd,
      heldUsd,
    })
  }

  // A closed run leaves when its last record is in the database.
  function forget(ledger: Ledger): void {
    if (ledger.open || ledger.unwritten > 0 || ledger.holders > 0) return
    if (ledgers.get(ledger.runId) === ledger) ledgers.delete(ledger.runId)
  }

  function pendingOf(match: (ledger: Ledger) => boolean): number {
    let sum = 0
    for (const ledger of ledgers.values()) {
      if (match(ledger)) sum += ledger.heldUsd + ledger.unwrittenUsd
    }
    return sum
  }

  function record(
    run: Live,
    fields: Partial<ModelRequestRecord> & {
      requestId: string
      path: string
      status: number
    },
  ): void {
    const { ledger } = run
    const record: ModelRequestRecord = {
      runId: run.runId,
      pool: run.pool,
      model: null,
      refusal: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      durationMs: 0,
      error: null,
      // The end of the request. The write may come later, and the failure
      // read orders the records by this time, not by the time of the insert.
      at: new Date(),
      ...fields,
    }
    ledger.unwritten += 1
    ledger.unwrittenUsd += record.costUsd
    const written = () => {
      ledger.unwritten -= 1
      ledger.unwrittenUsd =
        ledger.unwritten === 0
          ? 0
          : Math.max(0, ledger.unwrittenUsd - record.costUsd)
      forget(ledger)
    }
    const write = insertWithRetry(record).then(written, (error: unknown) => {
      log(
        `The record of a model request of the run ${run.runId} failed: ${redact(run, describe(error))}`,
      )
      // A record with no cost and no tokens changes no figure.
      if (record.costUsd === 0 && record.inputTokens === 0) {
        written()
        return
      }
      // After the stop, no loop writes the queue again.
      if (isPermanent(error) || stopped) {
        log(
          `The cost of ${record.costUsd} USD of the run ${run.runId} is lost.`,
        )
        written()
        return
      }
      queue.push({ record, written })
      drainLater()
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

  // A brief database error must not lose a cost. A write tries 3 times. The
  // request id makes a second write of a record that the first try wrote
  // add nothing.
  async function insertWithRetry(record: ModelRequestRecord): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await insertModelRequest(db, record)
        return
      } catch (error) {
        if (attempt >= RECORD_TRIES) throw error
        await Bun.sleep(RECORD_RETRY_MS * attempt)
      }
    }
  }

  function drainLater(): void {
    if (stopped || queueTimer !== null || draining !== null) return
    if (drainHolds > 0 || queue.length === 0) return
    queueTimer = setTimeout(() => {
      queueTimer = null
      startDrain()
    }, queueWaitMs)
    queueTimer.unref?.()
  }

  function startDrain(): Promise<void> {
    draining ??= drain().finally(() => {
      draining = null
      drainLater()
    })
    return draining
  }

  // Runs `work` while no queued record is written.
  async function withDrainHeld<T>(work: () => Promise<T>): Promise<T> {
    drainHolds += 1
    try {
      if (draining !== null) await draining
      return await work()
    } finally {
      drainHolds -= 1
      drainLater()
    }
  }

  // Writes the queue in order. The first failure stops the loop, and it
  // waits twice as long before the next try.
  async function drain(): Promise<void> {
    while (queue.length > 0 && drainHolds === 0) {
      const next = queue[0] as (typeof queue)[number]
      try {
        await insertModelRequest(db, next.record)
      } catch (error) {
        // One record that can never be written must not stop the others.
        if (isPermanent(error)) {
          queue.shift()
          log(
            `The cost of ${next.record.costUsd} USD of the run ${next.record.runId} is lost: ${describe(error)}`,
          )
          next.written()
          continue
        }
        queueWaitMs = Math.min(queueWaitMs * 2, QUEUE_RETRY_MAX_MS)
        log(
          `${queue.length} records of model requests wait for the database: ${describe(error)}`,
        )
        return
      }
      queue.shift()
      queueWaitMs = QUEUE_RETRY_MIN_MS
      next.written()
    }
  }

  // At the stop of the service: one last try to write the queue, as the
  // queue lives in memory. A record that still fails is lost, and its cost
  // goes into the log.
  async function flush(): Promise<void> {
    // A write that is in its tries now ends in the database or in the queue.
    // oxlint-disable-next-line unicorn/no-useless-spread -- a snapshot, as the loop changes the map
    for (const runId of [...writes.keys()]) await settled(runId)
    stopped = true
    if (queueTimer !== null) {
      clearTimeout(queueTimer)
      queueTimer = null
    }
    if (draining !== null) await draining
    if (queue.length > 0) await startDrain()
    if (queue.length > 0) {
      const usd = queue.reduce((sum, one) => sum + one.record.costUsd, 0)
      log(
        `${queue.length} records of model requests with ${usd} USD could not be written before the stop, so that cost is lost.`,
      )
    }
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
    note: {
      requestId: string
      reason: ModelRefusal
      status: number
      type: string
      path: string
      model: string | null
    },
    message: string,
    started: number,
  ): Response {
    if (note.reason === "cap") run.ledger.capRefused = true
    const first = !run.refusalKinds.has(note.reason)
    if (first || run.refusalRecords < MAX_REFUSAL_RECORDS) {
      run.refusalKinds.add(note.reason)
      run.refusalRecords += 1
      // The path and the model come from the sandbox, so they are cut.
      record(run, {
        requestId: note.requestId,
        path: note.path.slice(0, MAX_NAME_CHARS),
        model: note.model?.slice(0, MAX_NAME_CHARS) ?? null,
        status: note.status,
        refusal: note.reason,
        errorType: note.type,
        durationMs: performance.now() - started,
      })
      line(run.runId, {
        type: "model.refusal",
        reason: note.reason,
        status: note.status,
        message: message.slice(0, MAX_NOTE_CHARS),
      })
    }
    return apiError(note.status, note.type, message)
  }

  // A plan-pool reply feeds the plan windows. A sample goes to the stream
  // of the run when it differs from the last one of its window.
  function sample(run: Live, headers: Headers): void {
    if (run.pool !== "plan") return
    const fresh = planSamples(headers)
    // A reply that the plan allowed ends a rejection that named no window,
    // as no later sample of a named window can end it.
    if (
      run.ledger.samples.has("") &&
      headers.get(`${UNIFIED}status`) === "allowed" &&
      !fresh.some((one) => one.window === null)
    ) {
      fresh.push({
        type: "rate_limit.sample",
        window: null,
        utilization: null,
        resetsAt: null,
        status: "allowed",
      })
    }
    for (const one of fresh) {
      const key = JSON.stringify(one)
      const window = one.window ?? ""
      if (run.ledger.samples.get(window) === key) continue
      run.ledger.samples.set(window, key)
      line(run.runId, one)
    }
  }

  function allowed(run: Live, model: string | null): boolean {
    if (model === null || priceOf(model) === null) return false
    return run.models.some((id) => isModelOf(model, id))
  }

  async function handle(run: Live, request: Request): Promise<Response> {
    const started = performance.now()
    // The id of the record, made before the send.
    const requestId = randomUUID()
    const url = new URL(request.url)
    const path = url.pathname
    if (request.method !== "POST" || !PATHS.has(path)) {
      return refuse(
        run,
        {
          requestId,
          reason: "endpoint",
          status: 404,
          type: "not_found_error",
          path,
          model: null,
        },
        "The model proxy allows only POST /v1/messages and POST /v1/messages/count_tokens.",
        started,
      )
    }
    // A request takes its place before its body is read, so a sandbox
    // cannot hold more than MAX_IN_FLIGHT bodies in the memory of the
    // service. The place stays taken until the reply of the model API
    // ends, also when the sandbox goes away before that.
    if (run.inFlight >= MAX_IN_FLIGHT) {
      return refuse(
        run,
        {
          requestId,
          reason: "busy",
          status: 429,
          type: "rate_limit_error",
          path,
          model: null,
        },
        `The run has ${MAX_IN_FLIGHT} model requests open. Try again when one ends.`,
        started,
      )
    }
    run.inFlight += 1
    let heldUsd = 0
    let holding = false
    let open = true
    let ended: (() => void) | undefined
    const reply = new Promise<void>((resolve) => {
      ended = resolve
    })
    run.replies.add(reply)
    // Gives the place back. Call it after the record of the request, so
    // that close() finds the write.
    const { ledger } = run
    const release = () => {
      if (!open) return
      open = false
      run.inFlight -= 1
      if (holding) {
        ledger.holders -= 1
        ledger.heldUsd =
          ledger.holders === 0 ? 0 : Math.max(0, ledger.heldUsd - heldUsd)
        report(ledger)
        forget(ledger)
      }
      run.replies.delete(reply)
      ended?.()
    }
    try {
      return await forward(
        run,
        request,
        url,
        requestId,
        started,
        release,
        (usd) => {
          heldUsd = usd
          holding = true
          ledger.holders += 1
          ledger.heldUsd += usd
          // A model request goes through, so a cap or size refusal before
          // it is not the end of the run.
          ledger.capRefused = false
          ledger.tooLarge = false
          report(ledger)
        },
      )
    } catch (error) {
      release()
      throw error
    }
  }

  /**
   * Waits until the cap of the run has room for a request of `worstUsd`
   * next to the open requests, and checks the cap again after each reply
   * that ends. The open replies end by themselves, as the proxy reads each
   * one to its end. A 429 here instead made `claude` back off: after a Send
   * now cut a reply, the next turn waited up to twice as long as the cut
   * reply, and `claude` failed the run when the reply took longer than its
   * 10 tries (about 3m). On "room" it calls `take` in the same step as the
   * check, with no await between, so two requests that wake on the end of
   * one reply cannot both pass the cap. "busy" after `holdWaitMs`, or when
   * the proxy of the run closes. "gone" when the sandbox drops the request.
   */
  async function waitForRoom(
    run: Live,
    worstUsd: number,
    signal: AbortSignal,
    take: () => void,
  ): Promise<"room" | "cap" | "busy" | "full" | "gone"> {
    const { ledger } = run
    const cut = AbortSignal.any([signal, run.abort.signal])
    const deadline = performance.now() + holdWaitMs
    for (;;) {
      if (signal.aborted) return "gone"
      if (ledger.spentUsd >= run.maxUsd) return "cap"
      if (
        ledger.holders === 0 ||
        ledger.spentUsd + ledger.heldUsd + worstUsd <= run.maxUsd
      ) {
        // The memory of the records that wait has a bound. A request that
        // could add one waits until the database takes them.
        if (queue.length >= MAX_UNWRITTEN_RECORDS) return "full"
        take()
        return "room"
      }
      const left = deadline - performance.now()
      if (left <= 0 || cut.aborted) return "busy"
      let timer: ReturnType<typeof setTimeout> | undefined
      let onCut: (() => void) | undefined
      // run.replies holds the promise of this request too. It ends only
      // after this wait, so only the others can make room.
      await Promise.race([
        ...run.replies,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, left)
          onCut = resolve
          cut.addEventListener("abort", onCut, { once: true })
        }),
      ])
      clearTimeout(timer)
      if (onCut !== undefined) cut.removeEventListener("abort", onCut)
    }
  }

  async function forward(
    run: Live,
    request: Request,
    url: URL,
    requestId: string,
    started: number,
    release: () => void,
    hold: (usd: number) => void,
  ): Promise<Response> {
    const path = url.pathname
    const { ledger } = run
    const refused = (
      note: {
        reason: ModelRefusal
        status: number
        type: string
        model: string | null
      },
      message: string,
    ) => {
      const response = refuse(
        run,
        { ...note, requestId, path },
        message,
        started,
      )
      release()
      return response
    }

    const body = await readCapped(request)
    if (body === null) {
      // No refusal reason fits a size, and the CHECK of the records allows
      // no new one. The run fails with the reason at its close.
      ledger.tooLarge = true
      release()
      return apiError(
        413,
        "request_too_large",
        `The request is larger than the ${MAX_BODY_BYTES / 1024 ** 2} MiB cap of the model proxy.`,
      )
    }
    let model: string | null = null
    let maxTokens = 0
    let fields: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(new TextDecoder().decode(body)) as unknown
      if (typeof parsed === "object" && parsed !== null) {
        fields = parsed as Record<string, unknown>
        if (typeof fields.model === "string") model = fields.model
        maxTokens = count(fields.max_tokens)
      }
    } catch {
      // No model: refused below.
    }
    if (!allowed(run, model)) {
      return refused(
        { reason: "model", status: 402, type: "invalid_request_error", model },
        `The model ${model?.slice(0, MAX_NAME_CHARS) ?? "(none)"} is not allowed for this run. It may use: ${run.models.join(", ")}.`,
      )
    }

    // The proxy sends the object that its rules read, not the bytes of the
    // sandbox. A body with a key twice would show the rules one value and
    // could show the model API the other. A whole number past 2^53 loses
    // its last digits, and that cost is taken on purpose.
    const sent = JSON.stringify(fields)

    const headers = new Headers()
    const betas: string[] = []
    for (const [name, value] of request.headers) {
      const key = name.toLowerCase()
      if (DROPPED_HEADERS.has(key)) continue
      if (key === "anthropic-beta") {
        betas.push(
          ...value
            .split(",")
            .map((beta) => beta.trim())
            .filter(Boolean),
        )
        continue
      }
      headers.set(key, value)
    }
    const feature = blockedFeature(fields, betas, run.search)
    if (feature !== null) {
      return refused(
        {
          reason: "feature",
          status: 402,
          type: "invalid_request_error",
          model,
        },
        `The model proxy does not allow ${feature} in a request of this run.`,
      )
    }

    const messages = path === "/v1/messages"
    // The worst cost of this request: the whole body read as input, all of
    // max_tokens as output, and the fee of each search that its web search
    // tool allows (`max_uses`). The open requests hold their worst cost
    // against the cap, so parallel requests cannot pass it together. A
    // request that would pass it with the others waits in the proxy for
    // them to end (waitForRoom). A request alone always goes, and the cap
    // refusal (402) comes only when the spend that ended reaches the cap.
    const worstUsd = messages
      ? replyCostUsd(model as string, {
          ...zeroTokens(),
          inputTokens: estimateTokens(body.byteLength),
          outputTokens: maxTokens,
        }) +
        searchUses(fields) * WEB_SEARCH_USD
      : 0
    const room = messages
      ? await waitForRoom(run, worstUsd, request.signal, () => hold(worstUsd))
      : "room"
    if (room === "gone") {
      // The sandbox dropped the request while it waited: nobody reads a
      // refusal, so none is recorded.
      release()
      return new Response(null, { status: 499 })
    }
    if (room === "cap") {
      return refused(
        { reason: "cap", status: 402, type: "invalid_request_error", model },
        `The run reached its model spend limit of ${run.maxUsd} USD.`,
      )
    }
    if (room === "busy") {
      return refused(
        { reason: "busy", status: 429, type: "rate_limit_error", model },
        "The open model requests of the run may reach its spend limit. Try again when one ends.",
      )
    }
    if (room === "full") {
      return refused(
        { reason: "busy", status: 429, type: "rate_limit_error", model },
        "The service cannot store the cost of model requests now. Try again later.",
      )
    }

    setCredentialHeaders(headers, run.credential, betas)

    // The request of the model API ends with its reply, or when the proxy
    // of the run closes. The sandbox cannot cut it: the model API bills a
    // reply that it goes on to write, so the proxy reads each reply to its
    // final usage.
    // A close of the proxy before the send costs nothing.
    const closedBefore = run.abort.signal.aborted
    let reply: Response
    try {
      reply = await fetch(`${upstream}${path}${query(url)}`, {
        method: "POST",
        headers,
        body: sent,
        signal: run.abort.signal,
      })
    } catch (error) {
      const message = redact(run, describe(error))
      if (!run.abort.signal.aborted) {
        log(
          `The model proxy of the run ${run.runId} could not reach the model API: ${message}`,
        )
      }
      // A request that the close of the proxy cut may have cost its input.
      const inputTokens =
        messages && run.abort.signal.aborted && !closedBefore
          ? estimateTokens(body.byteLength)
          : 0
      const costUsd =
        inputTokens > 0
          ? replyCostUsd(model as string, { ...zeroTokens(), inputTokens })
          : 0
      ledger.spentUsd += costUsd
      record(run, {
        requestId,
        path,
        model,
        status: 502,
        inputTokens,
        costUsd,
        errorType: "api_error",
        durationMs: performance.now() - started,
        error: message.slice(0, MAX_ERROR_CHARS),
      })
      release()
      return apiError(
        502,
        "api_error",
        "The model proxy could not reach the model API.",
      )
    }

    sample(run, reply.headers)
    const upstreamRequestId =
      reply.headers.get("request-id")?.slice(0, MAX_NAME_CHARS) ?? null
    const out = new Headers(reply.headers)
    for (const name of DROPPED_REPLY_HEADERS) out.delete(name)

    if (reply.status >= 400 || reply.body === null) {
      const text = redact(run, await reply.text().catch(() => ""))
      if (reply.status >= 400) {
        log(
          `The model API answered ${reply.status} to a request of the run ${run.runId}: ${text.slice(0, 500)}`,
        )
      }
      record(run, {
        requestId,
        path,
        model,
        status: reply.status,
        errorType: reply.status >= 400 ? errorTypeOf(text) : null,
        upstreamRequestId,
        durationMs: performance.now() - started,
        error: reply.status >= 400 ? text.slice(0, MAX_ERROR_CHARS) : null,
      })
      release()
      return new Response(text, { status: reply.status, headers: out })
    }

    const streamed = (reply.headers.get("content-type") ?? "").includes(
      "text/event-stream",
    )
    const meter = new UsageMeter(streamed)
    const finish = (error: string | null) => {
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
            estimateTokens(body.byteLength),
          )
        }
        tokens.outputTokens = Math.max(
          tokens.outputTokens,
          estimateTokens(meter.outputBytes),
        )
        // The searches that ran, and the results that the model read.
        meter.searches = Math.max(meter.searches, meter.searchStarts)
        tokens.inputTokens += estimateTokens(meter.searchResultBytes)
        if (error === null) {
          log(`A reply of the model API to the run ${run.runId} had no usage.`)
        }
      }
      // The fee of each search comes on top of the tokens (M4 6.11).
      const costUsd = messages
        ? replyCostUsd(model as string, tokens) +
          meter.searches * WEB_SEARCH_USD
        : 0
      ledger.spentUsd += costUsd
      const note = estimated
        ? "The cost is an estimate, because the reply gave no final usage."
        : null
      record(run, {
        requestId,
        path,
        model,
        status: reply.status,
        inputTokens: tokens.inputTokens,
        outputTokens: tokens.outputTokens,
        cacheReadTokens: tokens.cacheReadTokens,
        cacheWriteTokens: tokens.cacheWrite5mTokens + tokens.cacheWrite1hTokens,
        costUsd,
        errorType: meter.errorType,
        upstreamRequestId,
        durationMs: performance.now() - started,
        error:
          error === null ? note : note === null ? error : `${error} ${note}`,
      })
      release()
    }

    // The proxy reads the reply at the pace of the model API, not of the
    // sandbox, and passes each chunk on while the sandbox reads. When the
    // sandbox goes away, the proxy reads on to the final usage.
    let sandbox: ReadableStreamDefaultController<Uint8Array> | null = null
    const passed = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          sandbox = controller
        },
        cancel() {
          sandbox = null
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: 0 }),
    )
    const toSandbox = (
      send: (c: ReadableStreamDefaultController<Uint8Array>) => void,
    ) => {
      if (sandbox === null) return
      try {
        send(sandbox)
      } catch (error) {
        const cut = sandbox
        sandbox = null
        try {
          cut.error(error)
        } catch {
          // The stream to the sandbox has ended already.
        }
      }
    }
    const reader = reply.body.getReader()
    void (async () => {
      let cut: string | null = null
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          meter.push(value)
          toSandbox((c) => {
            c.enqueue(value)
            if ((c.desiredSize ?? 0) < -MAX_QUEUED_BYTES) {
              throw new Error("The sandbox does not read the reply.")
            }
          })
        }
      } catch (error) {
        cut = redact(run, `The reply was cut: ${describe(error)}`)
      }
      // Outside the try, so a reply is charged once.
      finish(cut)
      if (cut === null) toSandbox((c) => c.close())
      else
        toSandbox((c) =>
          c.error(new Error("The reply of the model API was cut.")),
        )
    })()
    return new Response(passed, { status: reply.status, headers: out })
  }

  async function closeNow(runId: string): Promise<ModelProxyEnd> {
    const run = live.get(runId)
    if (run === undefined) {
      await settled(runId)
      return { capRefused: false, tooLarge: false, spendUsd: null }
    }
    live.delete(runId)
    const { ledger } = run
    try {
      // Cuts the replies that are still open, and waits for their records.
      run.abort.abort()
      await run.server.stop(true)
      await Promise.all(run.replies)
      await rm(run.socket, { force: true })
      await settled(runId)
    } finally {
      ledger.open = false
      forget(ledger)
    }
    return {
      capRefused: ledger.capRefused,
      tooLarge: ledger.tooLarge,
      spendUsd: spendOf(ledger),
    }
  }

  // The open and close calls of one run, in order. So two calls cannot
  // both start a server on the same socket, and a close cannot pass an
  // open that has not started its server yet.
  const queues = new Map<string, Promise<unknown>>()

  function inOrder<T>(runId: string, step: () => Promise<T>): Promise<T> {
    const before = queues.get(runId) ?? Promise.resolve()
    const next = before.catch(() => undefined).then(step)
    queues.set(runId, next)
    const forget = () => {
      if (queues.get(runId) === next) queues.delete(runId)
    }
    next.then(forget, forget)
    return next
  }

  return {
    open: (runId, input) => inOrder(runId, () => openNow(runId, input)),
    pending: {
      agent: (agentId) => pendingOf((ledger) => ledger.agentId === agentId),
      pool: (pool) => pendingOf((ledger) => ledger.pool === pool),
    },
    close: (runId) => inOrder(runId, () => closeNow(runId)),
    flush,
  }

  async function openNow(
    runId: string,
    input: ModelProxyRun,
  ): Promise<OpenModelProxy> {
    // A reopen closes the old server first, also when a check below
    // refuses the new input.
    await closeNow(runId)
    const dir = folder(runId)
    const socketDir = join(dir, SOCKET_DIR)
    const socket = join(socketDir, MODEL_SOCKET)
    if (Buffer.byteLength(socket) > MAX_SOCKET_PATH_BYTES) {
      throw new Error(
        `The socket path of the model proxy of the run ${runId} is longer than ${MAX_SOCKET_PATH_BYTES} bytes. Use a shorter DATA_DIR.`,
      )
    }
    const value =
      input.pool === "plan" ? credentials.planToken : credentials.apiKey
    if (value === undefined || value === "") {
      throw new MissingCredentialError(
        input.pool,
        input.pool === "plan" ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY",
      )
    }
    if (!(Number.isFinite(input.maxUsd) && input.maxUsd > 0)) {
      throw new Error(
        `The spend cap of the run ${runId} must be a number above 0, not ${input.maxUsd}.`,
      )
    }
    const models = [...new Set(input.models.map(resolveModel))]
    if (models.length === 0) {
      throw new Error(`The run ${runId} names no model for its proxy.`)
    }
    for (const model of models) {
      if (priceOf(model) === null) {
        throw new Error(
          `The model ${model} has no price in platform/budget/prices.ts, so the model proxy cannot allow it.`,
        )
      }
    }

    // A record of the run that waits for its write counts with the records
    // in the database. No queued record is written during the two reads, so
    // each one counts once. The close before waited for the other writes.
    const before = ledgers.get(runId)
    const { usd, waitingUsd } = await withDrainHeld(async () => ({
      usd: (await readModelSpend(db, runId)).usd,
      waitingUsd: before?.unwrittenUsd ?? 0,
    }))
    const ledger: Ledger = before ?? {
      runId,
      agentId: input.agentId,
      pool: input.pool,
      spentUsd: 0,
      heldUsd: 0,
      holders: 0,
      unwritten: 0,
      unwrittenUsd: 0,
      capRefused: false,
      tooLarge: false,
      open: false,
      reportedSpentUsd: null,
      reportedHeldUsd: null,
      samples: new Map(),
    }
    ledger.agentId = input.agentId
    ledger.pool = input.pool
    ledger.spentUsd = usd + waitingUsd
    ledger.capRefused = false
    ledger.tooLarge = false
    ledger.reportedSpentUsd = null
    ledger.reportedHeldUsd = null
    ledger.samples.clear()

    // The folder of the run is the account's alone. The relay of the
    // sandbox runs as another user, so it must pass the socket folder.
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await mkdir(socketDir, { recursive: true, mode: 0o755 })
    await chmod(socketDir, 0o755)
    await rm(socket, { force: true })

    const run: Live = {
      runId,
      ledger,
      pool: input.pool,
      credential: credentialOf(input.pool, value),
      models,
      maxUsd: input.maxUsd,
      search: input.network === "full",
      inFlight: 0,
      replies: new Set(),
      abort: new AbortController(),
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
      // Bun answers a body over its own cap with an empty 413 before the
      // handler runs. The handler reads the body with MAX_BODY_BYTES, so
      // the sandbox gets the error of the Messages API. Bun reads no byte
      // ahead of the handler: on Bun 1.4.4 a 200 MiB body that the handler
      // stopped at 32 MiB raised the memory of the server by 8 MiB.
      maxRequestBodySize: Number.MAX_SAFE_INTEGER,
      ...noIdleTimeout,
      fetch: (request) => handle(run, request),
      error: (error) => {
        log(
          `The model proxy of the run ${runId} failed on a request: ${redact(run, describe(error))}`,
        )
        return apiError(500, "api_error", "The model proxy failed.")
      },
    })
    // Live before the chmod, so a failed chmod cannot leave a server that
    // holds the credential with nothing to close it.
    live.set(runId, run)
    ledger.open = true
    ledgers.set(runId, ledger)
    try {
      await chmod(socket, 0o666)
    } catch (error) {
      await closeNow(runId)
      throw error
    }
    return {
      socketDir,
      env: {
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${MODEL_RELAY_PORT}`,
        ANTHROPIC_API_KEY: MODEL_PLACEHOLDER,
      },
    }
  }
}
