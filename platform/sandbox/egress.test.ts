// The config that the egress proxy of a run gets (M4 6.8, decision 0002).
// `bun run test:sandbox` probes the same rules through a real Envoy.
//
// The bugs these tests catch: "the proxy connects to an address that the
// address guard of web.fetch refuses", "one entry on an egress list opens
// the proxy to every host or to another port", and "an agent with no egress
// list gets a way out".

import { describe, expect, test } from "bun:test"
import ipaddr from "ipaddr.js"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  blockedV4Ranges,
  blockedV6Ranges,
  isBlockedAddress,
} from "../tools/address-guard"
import { createEgress, envoyConfig } from "./egress"

import type { EgressNetwork } from "./network"

type Json = Record<string, unknown>

/** Every object in the config, at any depth, that has the key. */
function find(value: unknown, key: string): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => find(item, key))
  if (value === null || typeof value !== "object") return []
  const object = value as Json
  return [
    ...(key in object ? [object[key]] : []),
    ...Object.values(object).flatMap((item) => find(item, key)),
  ]
}

/** The ranges of the address filter, as `prefix/length`. */
function filterRanges(config: unknown): string[] {
  const filters = find(config, "resolved_address_filter") as {
    ranges: { address_prefix: string; prefix_len: number }[]
  }[]
  // The filter and the cluster share one DNS cache, so they must agree.
  expect(filters.length).toBeGreaterThan(0)
  for (const filter of filters) expect(filter).toEqual(filters[0]!)
  return filters[0]!.ranges.map(
    (range) => `${range.address_prefix}/${range.prefix_len}`,
  )
}

const limited = (hosts: string[]): EgressNetwork => ({
  level: "limited",
  hosts,
})

describe("the Envoy config of a run", () => {
  test("refuses every address that the address guard refuses, also in its IPv4-mapped and NAT64 forms", () => {
    const ranges = filterRanges(envoyConfig(limited(["registry.npmjs.org"])))
    expect(ranges.toSorted()).toEqual(
      [
        ...blockedV4Ranges,
        ...blockedV6Ranges,
        "::ffff:0:0/96",
        "64:ff9b::/96",
      ].toSorted(),
    )

    // Envoy compares an address with each range as it is. The guard turns
    // the mapped and the NAT64 forms into IPv4 first.
    const parsed = ranges.map((range) => ipaddr.parseCIDR(range))
    const refused = (address: string) => {
      const ip = ipaddr.parse(address)
      return parsed.some(
        ([prefix, length]) =>
          prefix.kind() === ip.kind() && ip.match(prefix, length),
      )
    }
    for (const address of [
      "10.0.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "::1",
      "fe80::1",
      "::ffff:10.0.0.1",
      "::ffff:127.0.0.1",
      "64:ff9b::a00:1",
    ]) {
      expect(isBlockedAddress(address)).toBe(true)
      expect(refused(address)).toBe(true)
    }
    for (const address of ["93.184.215.14", "2606:4700::1111"]) {
      expect(isBlockedAddress(address)).toBe(false)
      expect(refused(address)).toBe(false)
    }
  })

  test("routes only CONNECT, and only to a listed host on port 443", () => {
    const config = envoyConfig(limited(["registry.npmjs.org", "Example.COM"]))
    const hosts = find(config, "virtual_hosts") as {
      domains: string[]
      routes: { match: Json }[]
    }[][]
    expect(hosts).toHaveLength(1)
    expect(hosts[0]!.flatMap((host) => host.domains).toSorted()).toEqual([
      "example.com:443",
      "registry.npmjs.org:443",
    ])
    for (const route of hosts[0]!.flatMap((host) => host.routes)) {
      expect(Object.keys(route.match)).toEqual(["connect_matcher"])
    }
  })

  // Envoy reads `*` and `*.example.com` as patterns, and a port as its own
  // domain. The model API host would open a path past the model proxy.
  test.each([
    "*",
    "*.npmjs.org",
    "registry.npmjs.org:8443",
    "API.anthropic.com",
  ])("refuses %p on an egress list", (host) => {
    expect(() => envoyConfig(limited([host]))).toThrow(/egress/i)
  })

  // What a route of `full` does with an authority, as Envoy matches it: the
  // first route whose CONNECT and `:authority` match wins. RE2 and
  // JavaScript read these patterns the same way. The Podman probes check the
  // real Envoy (podman.sandbox.ts).
  function fullRoute(authority: string): "tunnel" | "refused" | "no route" {
    const hosts = find(envoyConfig({ level: "full" }), "virtual_hosts") as {
      domains: string[]
      routes: {
        match: {
          connect_matcher?: Json
          headers?: {
            name: string
            string_match: { safe_regex: { regex: string } }
          }[]
        }
        route?: Json
        direct_response?: { status: number }
      }[]
    }[][]
    expect(hosts[0]!.map((host) => host.domains)).toEqual([["*"]])
    for (const route of hosts[0]![0]!.routes) {
      expect(route.match.connect_matcher).toEqual({})
      const matches = (route.match.headers ?? []).every((header) => {
        expect(header.name).toBe(":authority")
        const { regex } = header.string_match.safe_regex
        return regex.startsWith("(?i)")
          ? new RegExp(regex.slice(4), "i").test(authority)
          : new RegExp(regex).test(authority)
      })
      if (!matches) continue
      if (route.direct_response !== undefined) {
        expect(route.direct_response.status).toBe(403)
        return "refused"
      }
      return "tunnel"
    }
    return "no route"
  }

  test("full tunnels CONNECT to port 443 of any host name", () => {
    for (const authority of [
      "example.com:443",
      "Pkg.Example.COM:443",
      "a-b.c0.example.io:443",
    ]) {
      expect(fullRoute(authority)).toBe("tunnel")
    }
  })

  // An address in a request skips DNS, so the address filter never sees it.
  // The model API would pass around the spend cap of the model proxy.
  test("full refuses an IP address, the model API and every port but 443", () => {
    for (const authority of [
      "93.184.215.14:443",
      "10.0.0.1:443",
      "127.1:443",
      "2130706433:443",
      "0x7f000001:443",
      "[::1]:443",
      "[::ffff:10.0.0.1]:443",
      "localhost:443",
      "example.com.:443",
      "example.com:8443",
      "example.com:80",
      "example.com",
      "user@example.com:443",
    ]) {
      expect(fullRoute(authority)).toBe("no route")
    }
    for (const authority of [
      "api.anthropic.com:443",
      "API.Anthropic.com:443",
      "api.anthropic.com.:443",
    ]) {
      expect(fullRoute(authority)).toBe("refused")
    }
  })
})

// Envoy connects to an address in a request with no DNS lookup, so the
// address filter never sees it. A number as the last label is an IPv4
// address in some parsers.
test.each([
  "10.0.0.1",
  "169.254.169.254",
  "127.1",
  "2130706433",
  "0x7f000001",
  "::1",
  "[::ffff:10.0.0.1]",
])(
  "refuses the IP address %p on an egress list, before any Podman call",
  async (address) => {
    const egress = createEgress({
      dir: "/nonexistent",
      instance: "test",
      binary: "/nonexistent",
    })
    await expect(egress.start("run-1", limited([address]))).rejects.toThrow(
      /host names only/,
    )
  },
)

test("level none starts no proxy and gives the sandbox no way out", async () => {
  // Each Podman call succeeds with this binary and does nothing, so a start
  // of a proxy would wait for a socket that never comes, and fail.
  const egress = createEgress({
    dir: "/nonexistent",
    instance: "test",
    binary: "true",
  })
  expect(await egress.start("run-1", { level: "none" })).toBeUndefined()
})

// A forced stop of Envoy can cut a line, and a start after it appends to
// the same log. The bug: "after one cut line, the log of the run can no
// longer be read".
test("the log skips a line that a forced stop cut, and reads the lines after it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "m4-egress-log-"))
  try {
    const line = (authority: string) =>
      JSON.stringify({ method: "CONNECT", authority, code: 200 })
    await mkdir(join(dir, "run-1"))
    await writeFile(
      join(dir, "run-1", "access.log"),
      `${line("a.example.com:443")}\n{"method":"CONN${line("b.example.com:443")}\n${line("c.example.com:443")}\n{"meth`,
    )
    const egress = createEgress({
      dir,
      instance: "test",
      binary: "/nonexistent",
    })
    expect((await egress.log("run-1")).map((entry) => entry.authority)).toEqual(
      ["a.example.com:443", "c.example.com:443"],
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
