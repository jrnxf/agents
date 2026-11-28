import { describe, expect, test } from "bun:test"

import {
  createGuardedFetch,
  isBlockedAddress,
  type Resolver,
} from "./address-guard"

const blocked = [
  "0.0.0.0",
  "0.1.2.3",
  "10.0.0.1",
  "10.255.255.255",
  "100.64.0.1",
  "100.127.255.255",
  "127.0.0.1",
  "127.255.255.254",
  "169.254.169.254",
  "172.16.0.1",
  "172.31.255.255",
  "192.0.0.8",
  "192.168.1.20",
  "198.18.0.1",
  "198.19.255.255",
  "224.0.0.1",
  "239.255.255.255",
  "240.0.0.1",
  "255.255.255.255",
  "::",
  "::1",
  "fc00::1",
  "fd12:3456::1",
  "fe80::1",
  "febf::1",
  "ff02::1",
  "::ffff:127.0.0.1",
  "::ffff:7f00:1",
  "::ffff:10.0.0.1",
  "::ffff:169.254.169.254",
  "64:ff9b::7f00:1",
  "64:ff9b::a9fe:a9fe",
  "64:ff9b::192.168.1.20",
]

const allowed = [
  "1.1.1.1",
  "8.8.8.8",
  "9.255.255.255",
  "11.0.0.1",
  "100.63.255.255",
  "100.128.0.1",
  "169.253.0.1",
  "172.15.255.255",
  "172.32.0.1",
  "192.0.1.1",
  "192.0.2.10",
  "198.17.255.255",
  "198.20.0.1",
  "198.51.100.7",
  "203.0.113.9",
  "223.255.255.255",
  "2001:db8::1",
  "2606:4700::1111",
  "::ffff:8.8.8.8",
  "64:ff9b::808:808",
]

describe("isBlockedAddress", () => {
  test.each(blocked)("blocks %s", (address) => {
    expect(isBlockedAddress(address)).toBe(true)
  })

  test.each(allowed)("allows %s", (address) => {
    expect(isBlockedAddress(address)).toBe(false)
  })

  test("blocks text that is not an address", () => {
    expect(isBlockedAddress("not an address")).toBe(true)
  })
})

function resolverOf(table: Record<string, string[]>): Resolver & {
  calls: string[]
} {
  const calls: string[] = []
  const resolve = async (host: string) => {
    calls.push(host)
    const found = table[host]
    if (!found) throw new Error(`no such host ${host}`)
    return found
  }
  return Object.assign(resolve, { calls })
}

const ok = () => new Response("ok")
const signal = () => ({ signal: AbortSignal.timeout(5000) })

function guard(
  options: {
    fetch?: (url: string, init: unknown) => Promise<Response>
    allowHosts?: string[]
  } = {}
) {
  const resolve = resolverOf({
    "example.com": ["93.184.216.34"],
    "feeds.example.com": ["198.51.100.7"],
    "internal.example.com": ["192.168.1.20"],
    "mixed.example.com": ["198.51.100.7", "10.0.0.5"],
  })
  const seen: { url: string; redirect?: string }[] = []
  const fetchFn = options.fetch ?? (async () => ok())
  const guarded = createGuardedFetch({
    tool: "web.fetch",
    resolve,
    allowHosts: options.allowHosts,
    fetch: async (url, init) => {
      seen.push({ url, redirect: (init as { redirect?: string }).redirect })
      return fetchFn(url, init)
    },
  })
  return { guarded, resolve, seen }
}

describe("createGuardedFetch", () => {
  test("passes a public host name and asks for manual redirects", async () => {
    const { guarded, seen } = guard()
    const response = await guarded("https://example.com/a", signal())
    expect(await response.text()).toBe("ok")
    expect(seen).toEqual([{ url: "https://example.com/a", redirect: "manual" }])
  })

  test("refuses a host name that resolves to a private address", async () => {
    const { guarded, seen } = guard()
    await expect(
      guarded("http://internal.example.com/", signal())
    ).rejects.toThrow(
      "web.fetch does not read private or loopback addresses: internal.example.com resolves to 192.168.1.20. An agent can allow a host with allowHosts."
    )
    expect(seen).toEqual([])
  })

  test("refuses when any resolved address is blocked", async () => {
    const { guarded, seen } = guard()
    await expect(
      guarded("http://mixed.example.com/", signal())
    ).rejects.toThrow(/mixed\.example\.com resolves to 10\.0\.0\.5/)
    expect(seen).toEqual([])
  })

  test("checks an IP literal as it is, with no lookup", async () => {
    const { guarded, resolve, seen } = guard()
    await expect(guarded("http://127.0.0.1:8080/", signal())).rejects.toThrow(
      /127\.0\.0\.1 resolves to 127\.0\.0\.1/
    )
    await expect(guarded("http://[::1]/", signal())).rejects.toThrow(
      /::1 resolves to ::1/
    )
    await expect(
      guarded("http://[::ffff:10.0.0.1]/", signal())
    ).rejects.toThrow(/private or loopback/)
    expect(resolve.calls).toEqual([])
    expect(seen).toEqual([])
  })

  test("sees through other spellings of an IPv4 literal", async () => {
    const { guarded } = guard()
    for (const url of [
      "http://2130706433/",
      "http://0x7f.0.0.1/",
      "http://127.1/",
      "http://0177.0.0.1/",
    ]) {
      await expect(guarded(url, signal())).rejects.toThrow(
        /private or loopback/
      )
    }
  })

  test("passes a public IP literal", async () => {
    const { guarded, resolve, seen } = guard()
    await guarded("http://192.0.2.10/", signal())
    expect(resolve.calls).toEqual([])
    expect(seen).toHaveLength(1)
  })

  test("lets an allowed host name through", async () => {
    const { guarded, seen } = guard({ allowHosts: ["internal.example.com"] })
    await guarded("http://internal.example.com/", signal())
    expect(seen).toHaveLength(1)
  })

  test("lets an allowed IP through and matches the host name in any case", async () => {
    const { guarded, seen } = guard({
      allowHosts: ["192.168.1.20", "Internal.Example.com", "::1"],
    })
    await guarded("http://192.168.1.20/", signal())
    await guarded("http://INTERNAL.example.com/", signal())
    await guarded("http://[::1]:3000/", signal())
    expect(seen).toHaveLength(3)
  })

  test("an allowed host does not allow another host", async () => {
    const { guarded } = guard({ allowHosts: ["192.168.1.20"] })
    await expect(guarded("http://10.0.0.1/", signal())).rejects.toThrow(
      /private or loopback/
    )
  })

  test("passes the error of a failed lookup", async () => {
    const { guarded } = guard()
    await expect(
      guarded("http://nowhere.example.com/", signal())
    ).rejects.toThrow(/no such host/)
  })

  test("follows a redirect and checks the new URL", async () => {
    const { guarded, seen } = guard({
      fetch: async (url) =>
        url === "https://example.com/start"
          ? new Response(null, {
              status: 302,
              headers: { location: "/next?x=1" },
            })
          : ok(),
    })
    const response = await guarded("https://example.com/start", signal())
    expect(await response.text()).toBe("ok")
    expect(seen.map((s) => s.url)).toEqual([
      "https://example.com/start",
      "https://example.com/next?x=1",
    ])
  })

  test("refuses a redirect to a private IP literal", async () => {
    const { guarded, seen } = guard({
      fetch: async () =>
        new Response(null, {
          status: 301,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        }),
    })
    await expect(guarded("https://example.com/", signal())).rejects.toThrow(
      /169\.254\.169\.254 resolves to 169\.254\.169\.254/
    )
    expect(seen).toHaveLength(1)
  })

  test("refuses a redirect to a host name that resolves to a private address", async () => {
    const { guarded } = guard({
      fetch: async () =>
        new Response(null, {
          status: 307,
          headers: { location: "http://internal.example.com/x" },
        }),
    })
    await expect(guarded("https://example.com/", signal())).rejects.toThrow(
      /internal\.example\.com resolves to 192\.168\.1\.20/
    )
  })

  test("refuses a redirect to a scheme that is not http or https", async () => {
    const { guarded } = guard({
      fetch: async () =>
        new Response(null, {
          status: 302,
          headers: { location: "file:///etc/passwd" },
        }),
    })
    await expect(guarded("https://example.com/", signal())).rejects.toThrow(
      /only http and https/
    )
  })

  test("stops after 5 redirects", async () => {
    let count = 0
    const { guarded, seen } = guard({
      fetch: async () => {
        count += 1
        return new Response(null, {
          status: 302,
          headers: { location: `/hop-${count}` },
        })
      },
    })
    await expect(guarded("https://example.com/", signal())).rejects.toThrow(
      /more than 5 redirects/
    )
    expect(seen).toHaveLength(6)
  })

  test("follows exactly 5 redirects", async () => {
    let count = 0
    const { guarded } = guard({
      fetch: async () => {
        count += 1
        return count <= 5
          ? new Response(null, {
              status: 302,
              headers: { location: `/hop-${count}` },
            })
          : ok()
      },
    })
    const response = await guarded("https://example.com/", signal())
    expect(await response.text()).toBe("ok")
  })

  test("returns a redirect that has no location as it is", async () => {
    const { guarded } = guard({
      fetch: async () => new Response("odd", { status: 302 }),
    })
    const response = await guarded("https://example.com/", signal())
    expect(response.status).toBe(302)
  })

  test("returns a 304 as it is", async () => {
    const { guarded, seen } = guard({
      fetch: async () => new Response(null, { status: 304 }),
    })
    const response = await guarded("https://example.com/", signal())
    expect(response.status).toBe(304)
    expect(seen).toHaveLength(1)
  })

  test("keeps one signal across all hops", async () => {
    const signals = new Set<AbortSignal>()
    let count = 0
    const { guarded } = guard({
      fetch: async (_url, init) => {
        signals.add((init as { signal: AbortSignal }).signal)
        count += 1
        return count < 3
          ? new Response(null, {
              status: 302,
              headers: { location: `/hop-${count}` },
            })
          : ok()
      },
    })
    const init = signal()
    await guarded("https://example.com/", init)
    expect(signals.size).toBe(1)
    expect([...signals][0]).toBe(init.signal)
  })

  test("stops at once when the time limit has passed", async () => {
    const { guarded, seen } = guard()
    const controller = new AbortController()
    controller.abort()
    await expect(
      guarded("https://example.com/", { signal: controller.signal })
    ).rejects.toThrow()
    expect(seen).toEqual([])
  })
})
