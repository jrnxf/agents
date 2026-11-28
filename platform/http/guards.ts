import type { Config } from "@/platform/config"

import { changesState, HttpError, type Route } from "./router"

export type GuardPolicy = {
  // Lowercase `host[:port]` values that a Host header may carry.
  hosts: ReadonlySet<string>
  // Origins that a state-changing request may carry.
  origins: ReadonlySet<string>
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
  }
}

function isJson(contentType: string | null): boolean {
  if (contentType === null) return false
  const type = contentType.split(";")[0]?.trim().toLowerCase()
  return type === "application/json"
}

// Returns the error to send, or null when the request may go on. `route` is
// null when no route matched: such a request gets the strict checks.
export function checkRequest(
  request: Request,
  policy: GuardPolicy,
  route: Pick<Route, "exemptOrigin"> | null
): HttpError | null {
  const host = request.headers.get("host")?.toLowerCase()
  if (host === undefined || !policy.hosts.has(host)) {
    return new HttpError(403, "forbidden", "This Host is not allowed.")
  }
  if (!changesState(request.method)) return null

  if (route?.exemptOrigin !== true) {
    const origin = request.headers.get("origin")
    if (origin === null || !policy.origins.has(origin)) {
      return new HttpError(403, "forbidden", "This Origin is not allowed.")
    }
  }
  // A body of any other type is how a cross-site form would arrive. A request
  // with no body, such as a cancel, has no type to check.
  if (request.body !== null && !isJson(request.headers.get("content-type"))) {
    return new HttpError(
      415,
      "unsupported_media_type",
      "The body must be application/json."
    )
  }
  return null
}
