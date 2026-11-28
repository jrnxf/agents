import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import type { ToolContext } from "@/platform/define"

import { createRssFetchTool, rssFetch } from "./rss"

const fixtures = `${import.meta.dir}/../../tests/fixtures/feeds`

const context: ToolContext = {
  run: { id: "run-1" },
  agent: { id: "daily-digest" },
  toolCall: { id: "call-1" },
  store: {
    get: async () => null,
    set: async () => {},
  },
}

let server: ReturnType<typeof Bun.serve>
let base: string

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (path === "/error") return new Response("down", { status: 503 })
      if (path === "/slow") {
        await Bun.sleep(2000)
        return new Response("late")
      }
      if (path === "/huge") {
        return new Response(
          `<rss version="2.0"><channel><title>${"x".repeat(5000)}</title></channel></rss>`
        )
      }
      const file = Bun.file(`${fixtures}${path}`)
      if (!(await file.exists())) return new Response("none", { status: 404 })
      return new Response(file, {
        headers: { "content-type": "application/xml" },
      })
    },
  })
  base = `http://127.0.0.1:${server.port}`
})

afterAll(async () => {
  await server.stop(true)
})

// The test server is on the loopback address, so the tool must allow it.
const localOptions = { allowHosts: ["127.0.0.1"] }
const local = createRssFetchTool(localOptions)

async function run(path: string, extra: { limit?: number } = {}) {
  const input = local.input.parse({ url: `${base}${path}`, ...extra })
  return local.handler(input, context)
}

describe("rss.fetch definition", () => {
  test("is a read tool that returns errors to the model", () => {
    expect(rssFetch.name).toBe("rss.fetch")
    expect(rssFetch.effect).toBe("read")
    expect(rssFetch.returnErrors).toBe(true)
  })

  test("accepts http and https URLs only", () => {
    expect(rssFetch.input.safeParse({ url: "file:///etc/hosts" }).success).toBe(
      false
    )
    expect(
      rssFetch.input.safeParse({ url: "https://example.com/feed" }).success
    ).toBe(true)
  })
})

describe("rss.fetch", () => {
  test("reads an RSS 2.0 feed", async () => {
    const result = await run("/rss2.xml")
    expect(result.feed).toEqual({
      format: "rss",
      title: "Example News",
      link: "https://example.com/",
    })
    expect(result.items).toEqual([
      {
        id: "post-1",
        title: "First post",
        link: "https://example.com/posts/1",
        date: "2025-11-24T08:30:00.000Z",
      },
      {
        id: "https://example.com/posts/2",
        title: "Second post",
        link: "https://example.com/posts/2",
        date: "2025-11-25T08:00:00.000Z",
      },
    ])
    expect(result.truncated).toBe(false)
  })

  test("reads an Atom feed and prefers the alternate link", async () => {
    const result = await run("/atom.xml")
    expect(result.feed).toEqual({
      format: "atom",
      title: "Example Journal",
      link: "https://example.com/journal",
    })
    expect(result.items).toEqual([
      {
        id: "tag:example.com,2025:entry-1",
        title: "Entry one",
        link: "https://example.com/journal/entry-1",
        date: "2025-11-20T10:00:00.000Z",
      },
      {
        id: "tag:example.com,2025:entry-2",
        title: "Entry two",
        link: "https://example.com/journal/entry-2",
        date: "2025-11-26T12:00:00.000Z",
      },
    ])
  })

  test("uses the link as the id when an item has no guid", async () => {
    const result = await run("/rss-no-guid.xml")
    expect(result.items[0]?.id).toBe("https://example.com/posts/10")
  })

  test("hashes the title and date when an item has no guid and no link", async () => {
    const first = await run("/rss-no-guid.xml")
    const second = await run("/rss-no-guid.xml")
    const id = first.items[1]?.id
    expect(id).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(second.items[1]?.id).toBe(id)
    expect(first.items[1]?.link).toBeNull()
  })

  test("returns a null date for a missing or invalid date", async () => {
    const result = await run("/rss-no-date.xml")
    expect(result.items.map((item) => item.date)).toEqual([null, null])
    expect(result.items.map((item) => item.id)).toEqual(["post-20", "post-21"])
  })

  test("cuts the list at the limit", async () => {
    const result = await run("/rss2.xml", { limit: 1 })
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.id).toBe("post-1")
  })
})

describe("rss.fetch errors", () => {
  test("throws a clear message for an HTTP error status", async () => {
    await expect(run("/error")).rejects.toThrow(/HTTP 503/)
    await expect(run("/missing.xml")).rejects.toThrow(/HTTP 404/)
  })

  test("throws for XML that does not parse", async () => {
    await expect(run("/bad.xml")).rejects.toThrow(/not a valid RSS or Atom/)
  })

  test("throws for a page that is not a feed", async () => {
    await expect(run("/not-a-feed.xml")).rejects.toThrow(
      /not a valid RSS or Atom/
    )
  })

  test("throws when the feed passes the size limit", async () => {
    const tool = createRssFetchTool({ ...localOptions, maxBytes: 200 })
    const input = tool.input.parse({ url: `${base}/huge` })
    await expect(tool.handler(input, context)).rejects.toThrow(
      /larger than 200 bytes/
    )
  })

  test("throws when the host is too slow", async () => {
    const tool = createRssFetchTool({ ...localOptions, timeoutMs: 100 })
    const input = tool.input.parse({ url: `${base}/slow` })
    await expect(tool.handler(input, context)).rejects.toThrow(
      /did not answer within 100 ms/
    )
  })

  test("uses an injected fetch", async () => {
    const tool = createRssFetchTool({
      fetch: async () =>
        new Response(await Bun.file(`${fixtures}/atom.xml`).text()),
      resolve: async () => ["93.184.216.34"],
    })
    const input = tool.input.parse({ url: "https://example.com/feed" })
    const result = await tool.handler(input, context)
    expect(result.items).toHaveLength(2)
  })

  test("refuses the loopback address by default", async () => {
    const input = rssFetch.input.parse({ url: `${base}/rss2.xml` })
    await expect(rssFetch.handler(input, context)).rejects.toThrow(
      "rss.fetch does not read private or loopback addresses: 127.0.0.1 resolves to 127.0.0.1. An agent can allow a host with allowHosts."
    )
  })

  test("refuses a feed host that resolves to a private address", async () => {
    const tool = createRssFetchTool({
      fetch: async () => new Response("never"),
      resolve: async () => ["192.168.1.20"],
    })
    const input = tool.input.parse({ url: "https://feeds.example.com/rss" })
    await expect(tool.handler(input, context)).rejects.toThrow(
      /feeds\.example\.com resolves to 192\.168\.1\.20/
    )
  })

  test("reads a feed host that the agent allows", async () => {
    const tool = createRssFetchTool({
      fetch: async () =>
        new Response(await Bun.file(`${fixtures}/atom.xml`).text()),
      resolve: async () => ["192.168.1.20"],
      allowHosts: ["feeds.example.com"],
    })
    const input = tool.input.parse({ url: "https://feeds.example.com/rss" })
    expect((await tool.handler(input, context)).items).toHaveLength(2)
  })

  test("refuses a feed that redirects to a private address", async () => {
    const tool = createRssFetchTool({
      fetch: async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        }),
      resolve: async () => ["93.184.216.34"],
    })
    const input = tool.input.parse({ url: "https://example.com/feed" })
    await expect(tool.handler(input, context)).rejects.toThrow(
      /rss\.fetch does not read private or loopback addresses: 169\.254\.169\.254/
    )
  })

  test("follows a feed redirect", async () => {
    const tool = createRssFetchTool({
      fetch: async (url) =>
        url.endsWith("/old")
          ? new Response(null, { status: 301, headers: { location: "/new" } })
          : new Response(await Bun.file(`${fixtures}/atom.xml`).text()),
      resolve: async () => ["93.184.216.34"],
    })
    const input = tool.input.parse({ url: "https://example.com/old" })
    expect((await tool.handler(input, context)).items).toHaveLength(2)
  })
})
