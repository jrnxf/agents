import { describe, expect, test } from "bun:test"

import { checkRequest, guardPolicy } from "./guards"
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
