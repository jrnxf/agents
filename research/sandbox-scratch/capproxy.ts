// The model proxy of the scratch test: the bench proxy plus the limits that
// design B needs. It allows only POST /v1/messages (and count_tokens), only
// the listed models, and at most CAP_REQUESTS model requests. It counts the
// tokens of each streamed reply, so a spend cap can work on real numbers.
//
// Usage: bun capproxy.ts <socket dir> <log file>
// Env: CAP_MODELS (comma list), CAP_REQUESTS (number), CAP_STATUS (the HTTP
// status of a refusal for the request cap, 403 if not set).
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const UPSTREAM = "https://api.anthropic.com"
const OAUTH_BETA = "oauth-2025-04-20"
const token = readFileSync(
  join(homedir(), ".config/agents-bench/plan-token"),
  "utf8"
).trim()
const [socketDir, logFile] = process.argv.slice(2)
if (!socketDir || !logFile)
  throw new Error("usage: capproxy.ts <socket dir> <log file>")
const models = new Set(
  (process.env.CAP_MODELS ?? "").split(",").filter(Boolean)
)
const cap = Number(process.env.CAP_REQUESTS ?? 1000)
const capStatus = Number(process.env.CAP_STATUS ?? 403)
let count = 0
const totals = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 }

const DROP = new Set([
  "authorization",
  "x-api-key",
  "proxy-authorization",
  "cookie",
  "host",
  "connection",
  "content-length",
  "accept-encoding",
  "transfer-encoding",
  "keep-alive",
])
const log = (e: Record<string, unknown>) =>
  appendFileSync(
    logFile,
    `${JSON.stringify({ at: new Date().toISOString(), ...e })}\n`
  )
const refuse = (
  status: number,
  message: string,
  e: Record<string, unknown>
) => {
  log({ ...e, status, refused: message })
  return Response.json(
    {
      type: "error",
      error: {
        type: status === 403 ? "permission_error" : "invalid_request_error",
        message,
      },
    },
    { status }
  )
}

async function tally(
  stream: ReadableStream<Uint8Array>,
  entry: Record<string, unknown>
) {
  const text = await new Response(stream).text()
  const u = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 }
  for (const m of text.matchAll(/"usage":\{([^}]*)\}/g)) {
    const get = (k: string) =>
      Number(new RegExp(`"${k}":(\\d+)`).exec(m[1]!)?.[1] ?? 0)
    u.input = Math.max(u.input, get("input_tokens"))
    u.output = Math.max(u.output, get("output_tokens"))
    u.cacheRead = Math.max(u.cacheRead, get("cache_read_input_tokens"))
    u.cacheCreate = Math.max(u.cacheCreate, get("cache_creation_input_tokens"))
  }
  for (const k of Object.keys(totals) as (keyof typeof totals)[])
    totals[k] += u[k]
  log({ ...entry, usage: u, totals })
}

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url)
  // The names of the credential headers that the client sent, never their values.
  const auth = ["authorization", "x-api-key"].filter((h) =>
    request.headers.has(h)
  )
  const e: Record<string, unknown> = {
    method: request.method,
    path: url.pathname,
    auth,
  }
  if (
    request.method !== "POST" ||
    !/^\/v1\/messages(\/count_tokens)?$/.test(url.pathname)
  )
    return refuse(403, "This endpoint is not allowed.", e)
  const body = await request.arrayBuffer()
  let model = ""
  try {
    model =
      (JSON.parse(new TextDecoder().decode(body)) as { model?: string })
        .model ?? ""
  } catch {}
  e.model = model
  if (models.size && !models.has(model))
    return refuse(403, `The model ${model} is not allowed for this run.`, e)
  if (url.pathname === "/v1/messages") {
    count++
    e.n = count
    if (count > cap)
      return refuse(capStatus, `This run used its ${cap} model requests.`, e)
  }
  const headers = new Headers()
  const betas: string[] = []
  request.headers.forEach((v, n) => {
    const l = n.toLowerCase()
    if (DROP.has(l)) return
    if (l === "anthropic-beta")
      return void betas.push(
        ...v
          .split(",")
          .map((b) => b.trim())
          .filter(Boolean)
      )
    headers.set(n, v)
  })
  if (!betas.includes(OAUTH_BETA)) betas.push(OAUTH_BETA)
  headers.set("anthropic-beta", betas.join(","))
  headers.set("authorization", `Bearer ${token}`)
  const up = await fetch(`${UPSTREAM}${url.pathname}${url.search}`, {
    method: "POST",
    headers,
    body,
  })
  const out = new Headers(up.headers)
  for (const h of ["content-encoding", "content-length", "transfer-encoding"])
    out.delete(h)
  e.status = up.status
  if (!up.body || up.status >= 400) {
    const t = await up.text()
    log({ ...e, error: t.replaceAll(token, "<redacted>").slice(0, 500) })
    return new Response(t, { status: up.status, headers: out })
  }
  const [a, b] = up.body.tee()
  void tally(b, e)
  return new Response(a, { status: up.status, headers: out })
}

mkdirSync(socketDir, { recursive: true, mode: 0o755 })
chmodSync(socketDir, 0o755)
const socket = join(socketDir, "proxy.sock")
rmSync(socket, { force: true })
Bun.serve({ unix: socket, idleTimeout: 255, fetch: handle })
chmodSync(socket, 0o666)
console.log(JSON.stringify({ ready: true, socket }))
