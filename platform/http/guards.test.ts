import { describe, expect, test } from "bun:test"

import { checkRequest, guardPolicy, isTrustedPeer } from "./guards"
import { defaultRoutes } from "./server"
import { loadConfig } from "@/platform/config"

function policyFor(listenHost: string) {
  const config = loadConfig({
    DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
    PUBLIC_ORIGIN: "https://agents.example.com",
    LISTEN_HOST: listenHost,
  })
  return guardPolicy(config, 3000)
}

describe("guardPolicy", () => {
  test("brackets an IPv6 listen host, as a browser sends it", () => {
    const policy = policyFor("fd00::5")
    expect(policy.hosts.has("[fd00::5]:3000")).toBe(true)
    expect(policy.hosts.has("fd00::5:3000")).toBe(false)
    expect(policy.origins.has("http://[fd00::5]:3000")).toBe(true)
  })

  test("keeps a host that has brackets, and skips the wildcards", () => {
    expect(policyFor("[fd00::5]").hosts.has("[fd00::5]:3000")).toBe(true)
    for (const wildcard of ["::", "0.0.0.0"]) {
      const hosts = [...policyFor(wildcard).hosts]
      expect(hosts.some((host) => host.startsWith(`${wildcard}:`))).toBe(false)
      expect(hosts.some((host) => host.startsWith(`[${wildcard}]`))).toBe(false)
    }
  })
})

// Bugs: a service with no token, or a wrong token, lets a machine answer a
// ticket list. A service with no token also locks the console out.
describe("the ticket API token", () => {
  const token = "0123456789abcdef".repeat(4)
  const base = {
    DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
    PUBLIC_ORIGIN: "https://agents.example.com",
  }
  const answer = (headers: Record<string, string>, ticketToken?: string) =>
    checkRequest(
      new Request("https://agents.example.com/api/ticket-lists/1/answer", {
        method: "POST",
        headers: {
          host: "agents.example.com",
          "content-type": "application/json",
          ...headers,
        },
        body: "{}",
      }),
      guardPolicy(
        loadConfig({ ...base, TICKETS_API_TOKEN: ticketToken }),
        3000,
      ),
      { acceptsTicketToken: true },
      "127.0.0.1",
    )?.status

  test("takes only the token that is set, in place of the Origin", () => {
    expect(answer({ authorization: `Bearer ${token}` }, token)).toBeUndefined()
    expect(answer({ authorization: `bearer ${token}` }, token)).toBeUndefined()
    expect(answer({ authorization: `Bearer ${token}0` }, token)).toBe(401)
    expect(answer({ authorization: "Bearer" }, token)).toBe(401)
    expect(answer({ authorization: `Basic ${token}` }, token)).toBe(403)
    expect(answer({}, token)).toBe(403)
  })

  test("with no token set, a bearer request gets 404 and the console goes on", () => {
    expect(answer({ authorization: `Bearer ${token}` })).toBe(404)
    expect(answer({ origin: "https://agents.example.com" })).toBeUndefined()
  })
})

// The caller rule. Bugs: a walled machine that reaches the port of the
// service gets every route, owner controls included, because it can send the
// listen address of the service as its Host and its Origin. The runs token
// reaches an owner control. The console through the proxy breaks once the
// list of trusted peers is set.
describe("the caller rule and the runs token", () => {
  const runsToken = "fedcba9876543210".repeat(4)
  const listen = "10.0.3.5"
  const proxy = "10.0.1.20"
  const stranger = "10.0.2.9"
  const config = loadConfig({
    DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
    PUBLIC_ORIGIN: "https://agents.example.com",
    LISTEN_HOST: listen,
    RUNS_API_TOKEN: runsToken,
    TRUSTED_PEERS: proxy,
  })
  const policy = guardPolicy(config, 3000)
  const routes = defaultRoutes(
    { registry: {} as never, db: {} as never, executor: {} as never },
    config,
    // No handler runs here.
    { liveBuffer: undefined as never, keepaliveMs: 1 },
  )
  const id = "00000000-0000-4000-8000-000000000000"

  // A request as a walled machine would send it: the listen address of the
  // service in Host and Origin.
  function status(
    route: (typeof routes)[number] | null,
    path: string,
    method: string,
    peer: string,
    headers: Record<string, string> = {},
  ) {
    return checkRequest(
      new Request(`http://${listen}:3000${path}`, {
        method,
        headers: {
          host: `${listen}:3000`,
          origin: `http://${listen}:3000`,
          "content-type": "application/json",
          ...headers,
        },
        body: method === "GET" ? undefined : "{}",
      }),
      policy,
      route,
      peer,
    )?.status
  }

  const pathOf = (path: string) =>
    path
      .replaceAll(":steerId", id)
      .replaceAll(":id", id)
      .replaceAll(":owner", "acme")
      .replaceAll(":name", "shop")
      .replaceAll(":chain", id)
      .replaceAll(":agent", "coder")

  test("a peer that is not trusted reaches the run, reminder, outcome, finding and proposal routes alone, and only with the token", () => {
    const taken = routes
      .filter(
        (route) =>
          status(route, pathOf(route.path), route.method, stranger, {
            authorization: `Bearer ${runsToken}`,
          }) === undefined,
      )
      .map((route) => `${route.method} ${route.path}`)
    expect(taken.toSorted()).toEqual([
      "DELETE /api/reminders/:id",
      "GET /api/agents/:id/outcomes",
      "GET /api/findings",
      "GET /api/findings/:id",
      "GET /api/outcomes",
      "GET /api/reminders",
      "GET /api/runs",
      "GET /api/runs/:id",
      "GET /api/runs/:id/events",
      "PATCH /api/findings/:id",
      "PATCH /api/reminders/:id",
      "POST /api/reminders",
      "POST /api/runs",
      "POST /api/runs/:id/cancel",
      "POST /api/runs/:id/follow-up",
      "POST /api/runs/:id/retry",
      "POST /api/runs/:id/steer",
      "POST /api/ticket-lists",
    ])
    for (const route of routes) {
      const path = pathOf(route.path)
      expect(status(route, path, route.method, stranger)).toBeOneOf([401, 403])
      expect(
        status(route, path, route.method, `::ffff:${stranger}`, {
          authorization: `Bearer ${runsToken}0`,
        }),
      ).toBeOneOf([401, 403])
    }
    // A path with no route, such as a page of the console.
    expect(status(null, "/", "GET", stranger)).toBe(403)
  })

  test("the runs token reaches no owner control, from a trusted peer too", () => {
    for (const route of routes.filter((each) => !each.acceptsRunsToken)) {
      const path = pathOf(route.path)
      const headers = { authorization: `Bearer ${runsToken}` }
      // 404 for a ticket route: no ticket token is set here.
      expect(status(route, path, route.method, proxy, headers)).toBeOneOf([
        403, 404,
      ])
    }
  })

  test("the proxy, loopback and the service itself keep every route", () => {
    const answer = routes.find(
      (route) => route.path === "/api/approvals/:id" && route.method === "POST",
    )
    expect(answer).toBeDefined()
    const path = `/api/approvals/${id}`
    for (const peer of [proxy, `::ffff:${proxy}`, "127.0.0.1", "::1", listen]) {
      expect(status(answer ?? null, path, "POST", peer)).toBeUndefined()
    }
    // With no list, every peer is trusted, as before.
    const open = guardPolicy({ ...config, trustedPeers: undefined }, 3000)
    expect(isTrustedPeer(open, stranger)).toBe(true)
  })
})
