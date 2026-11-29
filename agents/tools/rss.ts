// The `rss.fetch` tool of the daily digest (spec 8). It reads one RSS 2.0 or
// Atom feed and returns its items with a stable id, a title, a link and a
// date. It has a read effect and shares the size and time limits of `fetch`.

import { createHash } from "node:crypto"

import { parseFeed } from "feedsmith"
import { z } from "zod"

import { defineTool } from "@/platform/define"
import {
  createGuardedFetch,
  type Resolver,
} from "@/platform/tools/address-guard"
import {
  type FetchFunction,
  fetchLimits,
  readBody,
} from "@/platform/tools/fetch"

export const rssLimits = {
  defaultItems: 20,
  maxItems: 100,
} as const

export type RssFetchToolOptions = {
  fetch?: FetchFunction
  /** Tests inject one. The default asks the system resolver. */
  resolve?: Resolver
  /**
   * Host names and IP addresses that the tool may read although they are
   * private or loopback. The default allows none.
   */
  allowHosts?: readonly string[]
  maxBytes?: number
  timeoutMs?: number
}

export type FeedItem = {
  /** Stable across fetches. The guid or Atom id, else the link, else a hash. */
  id: string
  title: string | null
  link: string | null
  /** An ISO 8601 string, or null when the feed gives none or an invalid one. */
  date: string | null
}

const input = z.object({
  url: z
    .url({ protocol: /^https?$/ })
    .describe("The http or https URL of the feed."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(rssLimits.maxItems)
    .default(rssLimits.defaultItems)
    .describe(
      `The most items to return. The default is ${rssLimits.defaultItems}. The feed order is kept.`
    ),
})

function clean(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

// The parser returns the date text as it is. A Date is also handled.
function toIso(value: unknown): string | null {
  const date =
    value instanceof Date
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? new Date(value.trim())
        : null
  if (date === null) return null
  const time = date.getTime()
  return Number.isNaN(time) ? null : new Date(time).toISOString()
}

// A guid is the id that the publisher chose, so it comes first. The link is
// the next best id because a link rarely changes. An item with neither gets a
// hash of its title and date, which stays the same while the feed is the same.
function makeId(
  explicit: string | null,
  link: string | null,
  title: string | null,
  date: string | null
): string | null {
  if (explicit !== null) return explicit
  if (link !== null) return link
  if (title === null && date === null) return null
  const hash = createHash("sha256")
    .update(JSON.stringify([title, date]))
    .digest("hex")
  return `sha256:${hash}`
}

function item(
  explicit: string | undefined,
  link: string | undefined,
  title: string | undefined,
  date: unknown
): FeedItem | null {
  const linkText = clean(link)
  const titleText = clean(title)
  const dateIso = toIso(date)
  const id = makeId(clean(explicit), linkText, titleText, dateIso)
  if (id === null) return null
  return { id, title: titleText, link: linkText, date: dateIso }
}

type Parsed = {
  feed: { format: "rss" | "atom"; title: string | null; link: string | null }
  items: FeedItem[]
}

function parse(body: string, url: string): Parsed {
  let parsed: ReturnType<typeof parseFeed>
  try {
    parsed = parseFeed(body)
  } catch (error) {
    throw new Error(
      `${url} is not a valid RSS or Atom feed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    )
  }
  if (parsed.format === "rss") {
    const { feed } = parsed
    return {
      feed: {
        format: "rss",
        title: clean(feed.title),
        link: clean(feed.link),
      },
      items: (feed.items ?? []).flatMap((entry) => {
        const made = item(
          entry.guid?.value,
          entry.link,
          entry.title,
          entry.pubDate
        )
        return made ? [made] : []
      }),
    }
  }
  if (parsed.format === "atom") {
    const { feed } = parsed
    return {
      feed: {
        format: "atom",
        title: clean(feed.title?.value),
        link: clean(pickLink(feed.links)),
      },
      items: (feed.entries ?? []).flatMap((entry) => {
        const made = item(
          entry.id,
          pickLink(entry.links),
          entry.title?.value,
          entry.published ?? entry.updated
        )
        return made ? [made] : []
      }),
    }
  }
  throw new Error(
    `${url} is a ${parsed.format} feed. This tool reads RSS and Atom only.`
  )
}

// The alternate link points at the page. A link with no rel means the same.
function pickLink(
  links: readonly { href?: string; rel?: string }[] | undefined
): string | undefined {
  const page = links?.find(
    (link) => link.href && (link.rel === undefined || link.rel === "alternate")
  )
  return page?.href
}

export function createRssFetchTool(options: RssFetchToolOptions = {}) {
  const maxBytes = options.maxBytes ?? fetchLimits.maxBytes
  const timeoutMs = options.timeoutMs ?? fetchLimits.timeoutMs
  const doFetch = createGuardedFetch({
    tool: "rss.fetch",
    fetch: options.fetch,
    resolve: options.resolve,
    allowHosts: options.allowHosts,
  })
  return defineTool({
    name: "rss.fetch",
    description: `Read one RSS 2.0 or Atom feed. It returns the feed title and the items. Each item has a stable id, a title, a link and an ISO date, or null when the feed gives no valid date. It reads at most ${maxBytes} bytes.`,
    effect: "read",
    input,
    // Errors go back to the model, which can then try another URL.
    returnErrors: true,
    handler: async (args) => {
      // One signal covers the headers and the body.
      const signal = AbortSignal.timeout(timeoutMs)
      let response: Response
      let body: string
      let truncated: boolean
      try {
        response = await doFetch(args.url, { signal })
        if (!response.ok) {
          throw new Error(`${args.url} answered with HTTP ${response.status}.`)
        }
        ;({ body, truncated } = await readBody(response, maxBytes))
      } catch (error) {
        if (signal.aborted) {
          throw new Error(
            `${args.url} did not answer within ${timeoutMs} ms.`,
            { cause: error }
          )
        }
        throw error
      }
      if (truncated) {
        throw new Error(`${args.url} is larger than ${maxBytes} bytes.`)
      }
      const { feed, items } = parse(body, args.url)
      return {
        feed,
        items: items.slice(0, args.limit),
        // True when the feed has more items than `limit`.
        truncated: items.length > args.limit,
      }
    },
  })
}

export const rssFetch = createRssFetchTool()
