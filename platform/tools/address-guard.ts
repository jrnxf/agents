// The address guard of the network tools (spec 6). `web.fetch` and `rss.fetch`
// both reach the web through it. It refuses a request to a private, loopback
// or link-local address, so a model cannot read services on the network of the
// host or a cloud metadata address. An agent file can allow single hosts.

import ipaddr from "ipaddr.js"
import { lookup } from "node:dns/promises"

import type { FetchFunction } from "./fetch"

/** Returns every address of a host name. Tests inject one. */
export type Resolver = (host: string) => Promise<string[]>

export const redirectLimit = 5

export const defaultResolver: Resolver = async (host) => {
  const found = await lookup(host, { all: true })
  return found.map((entry) => entry.address)
}

/**
 * The blocked IPv4 ranges. The egress proxy of a sandbox writes the same
 * ranges into its config (platform/sandbox/egress.ts).
 */
export const blockedV4Ranges = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "255.255.255.255/32",
]

const blockedV4 = blockedV4Ranges.map((cidr) => ipaddr.IPv4.parseCIDR(cidr))

/**
 * The blocked IPv6 ranges. `::/96` holds `::` and `::1` and the old
 * IPv4-compatible form. The mapped and the NAT64 forms are checked as the
 * IPv4 address that they carry.
 */
export const blockedV6Ranges = ["::/96", "fc00::/7", "fe80::/10", "ff00::/8"]

const blockedV6 = blockedV6Ranges.map((cidr) => ipaddr.IPv6.parseCIDR(cidr))

const nat64 = ipaddr.IPv6.parseCIDR("64:ff9b::/96")

function blockedV4Address(address: ipaddr.IPv4): boolean {
  return blockedV4.some((range) => address.match(range))
}

/**
 * True when the address is in a blocked range. An IPv4-mapped IPv6 address and
 * a NAT64 address count as the IPv4 address that they carry. Text that is not
 * an address counts as blocked.
 */
export function isBlockedAddress(text: string): boolean {
  if (!ipaddr.isValid(text)) return true
  const address = ipaddr.parse(text)
  if (address.kind() === "ipv4") return blockedV4Address(address as ipaddr.IPv4)
  const v6 = address as ipaddr.IPv6
  if (v6.isIPv4MappedAddress()) return blockedV4Address(v6.toIPv4Address())
  if (v6.match(nat64)) {
    return blockedV4Address(new ipaddr.IPv4(v6.toByteArray().slice(12)))
  }
  return blockedV6.some((range) => v6.match(range))
}

/**
 * A refused request to a private or loopback address. The service records
 * it as a blocked attempt (blocked attempts spec), by its class.
 */
export class BlockedAddressError extends Error {
  readonly host: string
  readonly address: string
  constructor(message: string, host: string, address: string) {
    super(message)
    this.name = "BlockedAddressError"
    this.host = host
    this.address = address
  }
}

export type GuardedFetchOptions = {
  /** The tool name, for the error that the model reads. */
  tool: string
  fetch?: FetchFunction
  resolve?: Resolver
  /** Host names and IP addresses that skip the block. Compared in lower case. */
  allowHosts?: readonly string[]
}

// A WHATWG URL writes an IPv6 host in brackets and an IPv4 host in dotted form.
function hostOf(url: URL): string {
  const host = url.hostname.toLowerCase()
  return host.startsWith("[") ? host.slice(1, -1) : host
}

function isRedirect(status: number): boolean {
  return [301, 302, 303, 307, 308].includes(status)
}

/**
 * Wraps a fetch function. It checks the host of each URL, follows up to
 * `redirectLimit` redirects itself, and checks each new URL the same way. One
 * signal covers all hops.
 *
 * It resolves the host name before the request, and the request resolves it
 * again. A host that changes its answer between the two (DNS rebinding) can
 * still pass.
 */
export function createGuardedFetch(
  options: GuardedFetchOptions,
): FetchFunction {
  const doFetch = options.fetch ?? globalThis.fetch
  const resolve = options.resolve ?? defaultResolver
  const allowed = new Set(
    (options.allowHosts ?? []).map((host) => {
      const lower = host.toLowerCase()
      return lower.startsWith("[") ? lower.slice(1, -1) : lower
    }),
  )

  async function check(url: URL): Promise<void> {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(
        `${options.tool} reads only http and https URLs: ${url.protocol} is not allowed.`,
      )
    }
    const host = hostOf(url)
    if (allowed.has(host)) return
    const addresses = ipaddr.isValid(host) ? [host] : await resolve(host)
    const bad = addresses.find(isBlockedAddress)
    if (bad !== undefined) {
      throw new BlockedAddressError(
        `${options.tool} does not read private or loopback addresses: ${host} resolves to ${bad}. An agent can allow a host with allowHosts.`,
        host,
        bad,
      )
    }
  }

  return async (start, init) => {
    let url = new URL(start)
    for (let hops = 0; ; hops++) {
      init.signal.throwIfAborted()
      await check(url)
      const response = await doFetch(url.href, {
        signal: init.signal,
        redirect: "manual",
      })
      const location = response.headers.get("location")
      if (!isRedirect(response.status) || location === null) return response
      await response.body?.cancel()
      if (hops >= redirectLimit) {
        throw new Error(
          `${options.tool} followed more than ${redirectLimit} redirects from ${start}.`,
        )
      }
      url = new URL(location, url)
    }
  }
}
