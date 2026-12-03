// A fake GitHub for tests. It listens on 127.0.0.1 with a free port. It answers
// the two calls that make an installation token, and the routes that a test
// adds below /repos/{owner}/{repo}/. A second port stands for the other host
// that GitHub redirects a log download to.
//
// A file `fake-github-*.ts` adds its endpoints like this:
//
//   export function addCommitRoutes(github: FakeGitHub) {
//     github.route("commits/:ref", ({ params }) =>
//       Response.json({ sha: params.ref })
//     )
//   }

export type RecordedRequest = {
  /** `download` is the other host. It stands for the log storage. */
  server: "api" | "download"
  method: string
  /** The path and the query. */
  path: string
  headers: Headers
  body: string
}

export type FakeRouteRequest = {
  /** `owner/name`. */
  repo: string
  /** The values of the `:name` segments, decoded. */
  params: Record<string, string>
  query: URLSearchParams
}

export type FakeRoute = (request: FakeRouteRequest) => Response

export type FakeGitHub = {
  /** The base URL of the API. */
  url: string
  /** Every request that reached one of the two ports, in order. */
  requests: RecordedRequest[]
  /**
   * Adds a GET route. The path is below `/repos/{owner}/{repo}/`, and `:name`
   * matches one segment. It answers only a token of that repository. A route
   * that was added later wins.
   */
  route: (path: string, handle: FakeRoute) => void
  /** A URL on the other host that gives this answer. It needs no token. */
  download: (handle: () => Response) => string
  /** Ends each token that the fake gave. GitHub then answers 401 to it. */
  revoke: () => void
  stop: () => Promise<void>
}

const notFound = () => Response.json({ message: "Not Found" }, { status: 404 })

// The values of the `:name` segments, or null when the path does not match.
function match(pattern: string, path: string): Record<string, string> | null {
  const wanted = pattern.split("/")
  const given = path.split("/")
  if (wanted.length !== given.length) return null
  const params: Record<string, string> = {}
  for (const [index, segment] of wanted.entries()) {
    const value = given[index]!
    if (segment.startsWith(":")) {
      params[segment.slice(1)] = decodeURIComponent(value)
    } else if (segment !== value) return null
  }
  return params
}

export function startFakeGitHub(
  options: {
    /** The repositories (`owner/name`) where the App is installed. */
    installed?: readonly string[]
  } = {}
): FakeGitHub {
  const installed = [...(options.installed ?? [])]
  const requests: RecordedRequest[] = []
  const routes: { path: string; handle: FakeRoute }[] = []
  const downloads: (() => Response)[] = []
  // Each token that works, with the repositories that it reaches.
  const tokens = new Map<string, string[]>()
  let made = 0

  async function record(server: RecordedRequest["server"], request: Request) {
    const url = new URL(request.url)
    const body = await request.text()
    requests.push({
      server,
      method: request.method,
      path: `${url.pathname}${url.search}`,
      headers: request.headers,
      body,
    })
    return { url, body }
  }

  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { url, body } = await record("api", request)

      const create = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
        url.pathname
      )
      if (create && request.method === "POST") {
        // The id of an installation is the place of its repository plus 1.
        const first = installed[Number(create[1]) - 1]
        if (first === undefined) return notFound()
        const owner = first.split("/")[0]!
        const { repositories } = JSON.parse(body) as { repositories: string[] }
        const token = `fake-installation-token-${++made}`
        tokens.set(
          token,
          repositories.map((name) => `${owner}/${name}`)
        )
        return Response.json({ token }, { status: 201 })
      }

      const [, root, owner, name, ...rest] = url.pathname.split("/")
      if (root !== "repos" || request.method !== "GET") return notFound()
      const repo = `${owner}/${name}`
      const path = rest.join("/")
      if (path === "installation") {
        const id = installed.indexOf(repo) + 1
        return id === 0 ? notFound() : Response.json({ id })
      }

      const token = request.headers
        .get("authorization")
        ?.replace(/^Bearer /, "")
      const reached = tokens.get(token ?? "")
      if (!reached) {
        return Response.json({ message: "Bad credentials" }, { status: 401 })
      }
      // GitHub answers 404, not 403, to a token that cannot see a repository.
      if (!reached.includes(repo)) return notFound()
      for (const route of routes.toReversed()) {
        const params = match(route.path, path)
        if (params) {
          return route.handle({ repo, params, query: url.searchParams })
        }
      }
      return notFound()
    },
  })

  const storage = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { url } = await record("download", request)
      const index = Number(url.pathname.slice(1))
      return downloads[index]?.() ?? new Response(null, { status: 404 })
    },
  })

  return {
    url: `http://127.0.0.1:${api.port}`,
    requests,
    route: (path, handle) => {
      routes.push({ path, handle })
    },
    download: (handle) => {
      const index = downloads.push(handle) - 1
      // A real log URL holds a signature in its query.
      return `http://127.0.0.1:${storage.port}/${index}?sig=fake-signature`
    },
    revoke: () => tokens.clear(),
    stop: async () => {
      await Promise.all([api.stop(true), storage.stop(true)])
    },
  }
}
