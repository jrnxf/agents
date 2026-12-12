import { createHash, timingSafeEqual } from "node:crypto"

import { changesState, HttpError, type Route } from "./router"

import type { Config } from "../config"

export type GuardPolicy = {
  // Lowercase `host[:port]` values that a Host header may carry.
  hosts: ReadonlySet<string>
  // Origins that a state-changing request may carry.
  origins: ReadonlySet<string>
  // The bearer token of the external status app. With none, no route takes
  // it.
  ticketToken?: string
  // The bearer token of `agents runs` on a machine that is not trusted. With
  // none, no route takes it.
  runsToken?: string
  // The peer addresses that may call every route with no token. Undefined:
  // every peer is trusted. Loopback is always trusted.
  trustedPeers?: ReadonlySet<string>
}

// Spec 5.13 names the configured origin. For local use we also allow the
// loopback names and the listen host on the port that is really bound, so the
// service works at http://127.0.0.1:<port> with no proxy. The port must match,
// so another local service cannot borrow the check. The Host check blocks DNS
// rebinding. The Origin check blocks a page on another origin.
// A browser sends an IPv6 literal in brackets: `[fd00::5]:3000`.
function bracketed(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host
}

// The cap on a declared Content-Length for each route but the upload of a
// file, before the route reads the body. Bun.serve takes the upload
// (MAX_UPLOAD_REQUEST_BYTES), so the other routes keep the old cap of the
// server here. A body with no Content-Length passes this check, so each route
// caps the bytes it reads itself (interactive session spec 8).
const MAX_OTHER_BODY_BYTES = 1024 * 1024

export function guardPolicy(config: Config, boundPort: number): GuardPolicy {
  const publicUrl = new URL(config.publicOrigin)
  const local = new Set<string>()
  for (const name of new Set([
    "localhost",
    "127.0.0.1",
    "[::1]",
    bracketed(config.listenHost.toLowerCase()),
  ])) {
    // A wildcard bind address is not a name a browser sends.
    if (name === "0.0.0.0" || name === "::" || name === "[::]") continue
    local.add(`${name}:${boundPort}`)
  }
  return {
    hosts: new Set([publicUrl.host, ...local]),
    origins: new Set([
      config.publicOrigin,
      ...[...local].map((host) => `http://${host}`),
    ]),
    ticketToken: config.ticketsApiToken,
    runsToken: config.runsApiToken,
    trustedPeers:
      config.trustedPeers === undefined
        ? undefined
        : new Set([
            ...config.trustedPeers,
            config.listenHost.replace(/^\[(.*)\]$/, "$1").toLowerCase(),
          ]),
  }
}

// The address of a peer as one form: lowercase, and an IPv4 address that a
// dual-stack socket gives as `::ffff:10.0.0.5` in its plain form.
function plainAddress(address: string): string {
  const lower = address.toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
  return mapped?.[1] ?? lower
}

function isLoopback(address: string): boolean {
  return address === "::1" || /^127\.\d+\.\d+\.\d+$/.test(address)
}

// True when the peer may call every route with no token: the service trusts
// every peer, or this one is loopback or on the list. A request with no peer
// address is not trusted.
export function isTrustedPeer(
  policy: Pick<GuardPolicy, "trustedPeers">,
  peer: string | null,
): boolean {
  if (policy.trustedPeers === undefined) return true
  if (peer === null) return false
  const address = plainAddress(peer)
  return isLoopback(address) || policy.trustedPeers.has(address)
}

// The token of an `Authorization: Bearer` header, or null for no header and
// for another scheme.
function bearerOf(header: string | null): string | null {
  const match = header === null ? null : /^bearer(?: +(.*))?$/i.exec(header)
  return match ? (match[1] ?? "") : null
}

// Digests have one length, so the compare takes the same time for each value
// and tells nothing about the token.
function sameToken(given: string, token: string): boolean {
  return timingSafeEqual(sha256(given), sha256(token))
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest()
}

function isJson(contentType: string | null): boolean {
  if (contentType === null) return false
  const type = contentType.split(";")[0]?.trim().toLowerCase()
  return type === "application/json"
}

// True for a request that checkRequest let pass by its ticket API token. Call
// it only after checkRequest returned null.
export function provenByTicketToken(
  request: Request,
  route: Pick<Route, "acceptsTicketToken"> | null,
): boolean {
  return (
    route?.acceptsTicketToken === true &&
    bearerOf(request.headers.get("authorization")) !== null
  )
}

// True for a request that checkRequest let pass by its runs token. Call it
// only after checkRequest returned null.
export function provenByRunsToken(
  request: Request,
  route: Pick<Route, "acceptsTicketToken" | "acceptsRunsToken"> | null,
): boolean {
  return (
    route?.acceptsRunsToken === true &&
    route.acceptsTicketToken !== true &&
    bearerOf(request.headers.get("authorization")) !== null
  )
}

const unauthorized = (message: string) =>
  new HttpError(401, "unauthorized", message, { "WWW-Authenticate": "Bearer" })

// Returns the error to send, or null when the request may go on. `route` is
// null when no route matched: such a request gets the strict checks. `peer`
// is the address of the connection, from the server, never from a header.
export function checkRequest(
  request: Request,
  policy: GuardPolicy,
  route: Pick<
    Route,
    "exemptOrigin" | "acceptsTicketToken" | "acceptsRunsToken" | "acceptsBytes"
  > | null,
  peer: string | null,
): HttpError | null {
  const bearer = bearerOf(request.headers.get("authorization"))
  // The caller rule. A peer that is not trusted reaches the run routes alone,
  // and only with the runs token. The Host and Origin checks cannot stop it:
  // it can send the listen address of the service in both.
  if (!isTrustedPeer(policy, peer)) {
    if (route?.acceptsRunsToken !== true || policy.runsToken === undefined) {
      return new HttpError(
        403,
        "forbidden",
        "This address may call only the run routes, with the runs token.",
      )
    }
    if (bearer === null) return unauthorized("This route needs the runs token.")
  }
  const host = request.headers.get("host")?.toLowerCase()
  if (host === undefined || !policy.hosts.has(host)) {
    return new HttpError(403, "forbidden", "This Host is not allowed.")
  }
  // Reads too: a route with no mark must not answer a request with a token
  // (ticket loop spec 8).
  let provenByToken = false
  if (bearer !== null) {
    const tokens = [
      {
        token: policy.ticketToken,
        name: "the ticket API token",
        taken: route?.acceptsTicketToken === true,
      },
      {
        token: policy.runsToken,
        name: "the runs token",
        taken: route?.acceptsRunsToken === true,
      },
    ]
    // A token of another kind than the route takes is refused by name.
    for (const { token, name, taken } of tokens) {
      if (!taken && token !== undefined && sameToken(bearer, token)) {
        return new HttpError(
          403,
          "forbidden",
          `This route does not take ${name}.`,
        )
      }
    }
    const kind = tokens.find(({ taken }) => taken)
    if (kind !== undefined) {
      if (kind.token === undefined) {
        return new HttpError(404, "not_found", "Not found.")
      }
      if (!sameToken(bearer, kind.token)) {
        return unauthorized("This token is not valid.")
      }
      provenByToken = true
    }
  }
  if (!changesState(request.method)) return null

  if (route?.exemptOrigin !== true && !provenByToken) {
    const origin = request.headers.get("origin")
    if (origin === null || !policy.origins.has(origin)) {
      return new HttpError(403, "forbidden", "This Origin is not allowed.")
    }
  }
  if (
    route?.acceptsBytes !== true &&
    Number(request.headers.get("content-length") ?? 0) > MAX_OTHER_BODY_BYTES
  ) {
    return new HttpError(
      413,
      "payload_too_large",
      `The body is larger than ${MAX_OTHER_BODY_BYTES} bytes.`,
    )
  }
  // A body of any other type is how a cross-site form would arrive. A request
  // with no body, such as a cancel, has no type to check. The upload route
  // takes the bytes of a file, so only it skips this rule. The Origin check
  // above stays its first guard (interactive session spec 4.3).
  if (
    request.body !== null &&
    route?.acceptsBytes !== true &&
    !isJson(request.headers.get("content-type"))
  ) {
    return new HttpError(
      415,
      "unsupported_media_type",
      "The body must be application/json.",
    )
  }
  return null
}
