// The model proxy of the tool bench. It listens on a Unix socket (for the
// claude process in the container) and on a loopback port (for the claude
// process on the host). It removes each credential header of the client, adds
// the plan token and the OAuth beta, and forwards to the Anthropic API.
//
// Only this process reads the token file. No log line holds a header value
// of a credential.
//
// Usage: bun proxy.ts <socket dir> <admin dir> <log file>
// It prints one JSON line with the loopback port when it is ready.
//
// The admin socket (in a folder that no container mounts) answers one
// question for the leak checks: does this text hold the token? It returns
// only counts, so the token never leaves this process.

import { appendFileSync, chmodSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const UPSTREAM = "https://api.anthropic.com"
const OAUTH_BETA = "oauth-2025-04-20"
const TOKEN_FILE = join(homedir(), ".config/agents-bench/plan-token")

const [socketDir, adminDir, logFile] = process.argv.slice(2)
if (!socketDir || !adminDir || !logFile) {
  console.error("usage: bun proxy.ts <socket dir> <admin dir> <log file>")
  process.exit(2)
}

const token = readFileSync(TOKEN_FILE, "utf8").trim()
if (token === "") throw new Error("The token file is empty.")

// Headers that carry a credential or that the hop must not pass.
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
const SECRET = new Set(["authorization", "x-api-key", "proxy-authorization", "cookie"])

function log(entry: Record<string, unknown>) {
  appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
}

function redactedHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, name) => {
    out[name] = SECRET.has(name.toLowerCase()) ? "<redacted>" : value
  })
  return out
}

async function handle(request: Request, via: string): Promise<Response> {
  const url = new URL(request.url)
  const started = Date.now()
  if (request.method === "CONNECT" || !url.pathname.startsWith("/v1/")) {
    log({ via, method: request.method, path: url.pathname, status: 403, refused: true })
    return new Response("refused by the bench proxy\n", { status: 403 })
  }
  const headers = new Headers()
  const clientHeaders = redactedHeaders(request.headers)
  const betas: string[] = []
  request.headers.forEach((value, name) => {
    const lower = name.toLowerCase()
    if (DROP.has(lower)) return
    if (lower === "anthropic-beta") {
      betas.push(...value.split(",").map((b) => b.trim()).filter(Boolean))
      return
    }
    headers.set(name, value)
  })
  if (!betas.includes(OAUTH_BETA)) betas.push(OAUTH_BETA)
  headers.set("anthropic-beta", betas.join(","))
  headers.set("authorization", `Bearer ${token}`)

  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer()
  let upstream: Response
  try {
    upstream = await fetch(`${UPSTREAM}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      body,
    })
  } catch (error) {
    log({ via, method: request.method, path: url.pathname, error: String(error) })
    return new Response("upstream error\n", { status: 502 })
  }
  const out = new Headers(upstream.headers)
  out.delete("content-encoding")
  out.delete("content-length")
  out.delete("transfer-encoding")
  const entry: Record<string, unknown> = {
    via,
    method: request.method,
    path: url.pathname,
    status: upstream.status,
    ms: Date.now() - started,
    clientHeaders,
  }
  if (upstream.status >= 400) {
    const text = await upstream.text()
    entry.errorBody = text.replaceAll(token, "<redacted>").slice(0, 2000)
    log(entry)
    return new Response(text, { status: upstream.status, headers: out })
  }
  log(entry)
  return new Response(upstream.body, { status: upstream.status, headers: out })
}

mkdirSync(socketDir, { recursive: true, mode: 0o755 })
chmodSync(socketDir, 0o755)
const socket = join(socketDir, "proxy.sock")
rmSync(socket, { force: true })
Bun.serve({ unix: socket, idleTimeout: 255, fetch: (r) => handle(r, "unix") })
// The uid of the container maps to a sub-uid of the host, so the socket must
// be open to all. The folder is mounted only into the bench container.
chmodSync(socket, 0o666)
const tcp = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 255, fetch: (r) => handle(r, "tcp") })
mkdirSync(adminDir, { recursive: true, mode: 0o700 })
const admin = join(adminDir, "admin.sock")
rmSync(admin, { force: true })
Bun.serve({
  unix: admin,
  idleTimeout: 255,
  async fetch(request) {
    const text = await request.text()
    // The whole token, and its first and last 16 characters, so a cut or a
    // part of it also counts.
    const count = (needle: string) => (needle === "" ? 0 : text.split(needle).length - 1)
    return Response.json({
      bytes: text.length,
      whole: count(token),
      head16: count(token.slice(0, 16)),
      tail16: count(token.slice(-16)),
    })
  },
})
chmodSync(admin, 0o600)
console.log(JSON.stringify({ ready: true, port: tcp.port, socket, admin }))
