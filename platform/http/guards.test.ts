import { describe, expect, test } from "bun:test"

import { loadConfig } from "@/platform/config"

import { guardPolicy } from "./guards"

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
