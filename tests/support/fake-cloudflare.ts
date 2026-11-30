// A local server for the two Workers Builds calls of the Cloudflare API: one
// build and one page of its log. It listens on 127.0.0.1 with a free port. The
// answer shape is the one that the Cloudflare log check recorded (spec 2.1,
// scripts/checks/m2/c16-cloudflare-build-log.sh).

export type LogPage = {
  lines: string[]
  truncated?: boolean
  cursor?: string
}

export type FakeBuild = {
  status: string
  outcome?: string
  /** The page for a cursor. The first call has no cursor. */
  log: (cursor: string | null) => LogPage
}

// A real cursor is base64, so it holds characters that a query must encode.
export function cursorOf(page: number): string {
  return `page+${page}/=`
}

/**
 * The paging that the Cloudflare log check recorded: `truncated` is true while
 * more lines wait, the cursor never goes away, and a call after the last page
 * gets no line and the same cursor.
 */
export function pagedLog(pages: string[][]): FakeBuild["log"] {
  return (cursor) => {
    let at = 0
    while (cursor !== null && at < pages.length && cursor !== cursorOf(at)) {
      at++
    }
    return {
      lines: pages[at] ?? [],
      truncated: at < pages.length - 1,
      cursor: cursorOf(Math.min(at + 1, pages.length)),
    }
  }
}

export type FakeCloudflare = {
  /** The base URL of the API, as the tool takes it. */
  baseUrl: string
  /** The path and the cursor of each request, in the order received. */
  requests: { path: string; cursor: string | null }[]
  stop: () => Promise<void>
}

export type FakeCloudflareOptions = {
  accountId: string
  token: string
  builds: Record<string, FakeBuild>
}

function answer(result: unknown): Response {
  return Response.json({ success: true, errors: [], messages: [], result })
}

function refuse(status: number, message: string): Response {
  return Response.json(
    { success: false, errors: [{ code: 12000, message }], result: null },
    { status }
  )
}

export function startFakeCloudflare(
  options: FakeCloudflareOptions
): FakeCloudflare {
  const requests: FakeCloudflare["requests"] = []
  const prefix = `/client/v4/accounts/${options.accountId}/builds/builds/`
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      const cursor = url.searchParams.get("cursor")
      requests.push({ path: url.pathname, cursor })
      const authorization = request.headers.get("authorization")
      if (authorization !== `Bearer ${options.token}`) {
        // The message repeats what the sender gave, so a test can show that
        // the tool passes no text of an error answer on.
        return refuse(403, `Invalid token: ${authorization}`)
      }
      const [id, part, ...rest] = url.pathname.startsWith(prefix)
        ? url.pathname.slice(prefix.length).split("/")
        : []
      const build = id === undefined ? undefined : options.builds[id]
      if (request.method !== "GET" || build === undefined || rest.length > 0) {
        return refuse(404, "Not found")
      }
      if (part === undefined) {
        return answer({
          build_uuid: id,
          status: build.status,
          build_outcome: build.outcome,
        })
      }
      if (part !== "logs") return refuse(404, "Not found")
      const page = build.log(cursor)
      return answer({
        lines: page.lines.map((line, at) => [1_790_000_000 + at, line]),
        truncated: page.truncated,
        cursor: page.cursor,
      })
    },
  })
  return {
    baseUrl: `http://127.0.0.1:${server.port}/client/v4`,
    requests,
    stop: () => server.stop(true),
  }
}
