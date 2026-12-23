// The fake hub of the hidden Electron checks: HTTPS on loopback, with a
// self-signed certificate that the app trusts through AGENTS_DESKTOP_HUB_CA.
// It pairs a device, makes a runner pairing, and serves any other path that
// a device credential reads.

import {
  matchesArchived,
  PROTOCOL_VERSION,
  readArchived,
  type ThreadSummary,
} from "@jrnxf/agents/chat/protocol"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { type ServerResponse } from "node:http"
import { createServer, type Server } from "node:https"
import { join } from "node:path"

import { sse } from "./fake-runner"

/** The code of the pairing of the kind runner that the fake hub makes. */
export const RUNNER_CODE = "R4NN3RC0D3XY"

export type HubCall = {
  method: string
  path: string
  authorization: string | null
}

export type FakeHub = {
  url: string
  /** The CA file of the self-signed certificate of the hub. */
  ca: string
  /** The codes of the open device pairings. */
  codes: Set<string>
  /** Each device credential that a redeem gave, in order. */
  issued: string[]
  /** The public id of each of those credentials, in the same order. */
  ids: string[]
  /** Each request that reached the hub, in order. */
  calls: HubCall[]
  stop(): Promise<void>
}

/** One answer of the fake hub, JSON when it has a body. */
function answer(
  response: ServerResponse,
  status: number,
  body: unknown,
  more: Record<string, string>,
): void {
  response.writeHead(status, {
    ...(body === undefined ? {} : { "content-type": "application/json" }),
    ...more,
  })
  response.end(body === undefined ? undefined : JSON.stringify(body))
}

/**
 * A hub on loopback with a certificate of its own, for one check. With
 * `threads`, it serves the thread list of the hub copy (hub copy spec 5.1):
 * `GET /v1/threads` on one page and `GET /v1/threads/events`. With none,
 * those paths answer as every other path: `{ path }`.
 */
export async function startFakeHub(
  folder: string,
  options: { threads?: ThreadSummary[] } = {},
): Promise<FakeHub> {
  const key = join(folder, "hub-key.pem")
  const ca = join(folder, "hub-cert.pem")
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      key,
      "-out",
      ca,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost",
    ],
    { stdio: "ignore" },
  )
  const codes = new Set<string>()
  const issued: string[] = []
  const ids: string[] = []
  const live = new Set<string>()
  const calls: HubCall[] = []
  const threads = options.threads ?? null
  let url = ""
  const server: Server = createServer(
    { key: readFileSync(key), cert: readFileSync(ca) },
    (request, response) => {
      const send = (status: number, body?: unknown, more = {}) =>
        answer(response, status, body, more)
      const chunks: Buffer[] = []
      request.on("data", (chunk: Buffer) => chunks.push(chunk))
      request.on("end", () => {
        const path = request.url ?? "/"
        const authorization = request.headers.authorization ?? null
        calls.push({ method: request.method ?? "GET", path, authorization })
        const bearer = authorization?.replace(/^Bearer /, "") ?? ""
        const signedIn = live.has(bearer)
        const route = `${request.method} ${path}`
        const url = new URL(path, "https://hub")
        const list = `${request.method} ${url.pathname}`
        if (route === "GET /v1/info") {
          send(200, {
            kind: "hub",
            id: "hub-fake",
            name: "fake-hub",
            versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
          })
        } else if (route === "POST /v1/pair/redeem") {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            code: string
            kind: string
          }
          if (body.kind !== "device" || !codes.delete(body.code)) {
            send(400, { error: { code: "pairing_invalid", message: "No." } })
            return
          }
          const credential = `agd_${randomUUID()}`
          const id = randomUUID()
          issued.push(credential)
          ids.push(id)
          live.add(credential)
          send(200, { id, kind: "device", credential })
        } else if (!signedIn) {
          send(401, { error: { code: "signin_required", message: "No." } })
        } else if (route === "POST /v1/pairings") {
          send(201, {
            id: randomUUID(),
            kind: "runner",
            code: RUNNER_CODE,
            link: `${url}/pair#${RUNNER_CODE}`,
            expiresAt: Date.now() + 600_000,
          })
        } else if (route === "DELETE /v1/devices/current") {
          live.delete(bearer)
          send(204)
        } else if (
          request.method === "POST" &&
          path.startsWith("/api/attachments?")
        ) {
          // As the upload of the hub (platform/http/routes/attachments.ts).
          if (request.headers["content-length"] === undefined) {
            send(411, { error: { code: "length_required", message: "No." } })
            return
          }
          send(201, { bytes: Buffer.concat(chunks).length })
        } else if (route === "GET /v1/redirect") {
          send(302, undefined, { location: "https://example.com/" })
        } else if (threads !== null && list === "GET /v1/threads") {
          send(200, { threads: listed(threads, url), next: null })
        } else if (threads !== null && list === "GET /v1/threads/events") {
          response.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-store",
          })
          for (const [index, summary] of listed(threads, url).entries()) {
            response.write(
              sse("thread", { type: "thread", summary }, String(index + 1)),
            )
          }
          response.write(sse("live", { type: "live" }))
        } else {
          send(200, { path })
        }
      })
    },
  )
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (address === null || typeof address === "string") {
    throw new Error("The fake hub has no port.")
  }
  url = `https://localhost:${address.port}`
  return {
    url,
    ca,
    codes,
    issued,
    ids,
    calls,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

/** The threads of a list request that match its archived filter. */
function listed(threads: ThreadSummary[], url: URL): ThreadSummary[] {
  const filter = readArchived(url.searchParams.get("archived")) ?? "exclude"
  return threads.filter((summary) => matchesArchived(summary, filter))
}
