// A fake GitHub for tests. It listens on 127.0.0.1 with a free port. It answers
// the two calls that make an installation token, the list of installations
// and of their repositories, the routes that a test adds below
// /repos/{owner}/{repo}/, and POST /graphql. A second port stands for
// the other host that GitHub redirects a log download to.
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
  /** The JSON body of a POST, or null. */
  body: unknown
  /** The permissions of the token of the call, as the token request named them. */
  permissions: Record<string, string>
}

export type FakeRoute = (request: FakeRouteRequest) => Response

export type FakeGitHub = {
  /** The base URL of the API. */
  url: string
  /** Every request that reached one of the two ports, in order. */
  requests: RecordedRequest[]
  /**
   * Adds a route, GET by default. The path is below `/repos/{owner}/{repo}/`,
   * and `:name` matches one segment. It answers only a token of that
   * repository. A route that was added later wins.
   */
  route: (path: string, handle: FakeRoute, method?: string) => void
  /**
   * Sets the answer to `POST /graphql`. It answers only a token that works,
   * and `repo` is empty. With none, the fake answers 404.
   */
  graphql: (handle: FakeRoute) => void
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
    const value = given[index]
    if (value === undefined) return null
    if (segment.startsWith(":")) {
      params[segment.slice(1)] = decodeURIComponent(value)
    } else if (segment !== value) return null
  }
  return params
}

/** The slug of the fake App, and the id of its bot user. */
export const fakeAppSlug = "example-agents"
export const fakeBotUserId = 1000

export function startFakeGitHub(
  options: {
    /** The repositories (`owner/name`) where the App is installed. */
    installed?: readonly string[]
    /** What the repository list says of an installed repository. */
    facts?: Record<
      string,
      { archived?: boolean; pushedAt?: string; private?: boolean }
    >
  } = {},
): FakeGitHub {
  const installed = [...(options.installed ?? [])]
  const facts = options.facts ?? {}
  const requests: RecordedRequest[] = []
  const routes: { path: string; handle: FakeRoute; method: string }[] = []
  const downloads: (() => Response)[] = []
  let graphql: FakeRoute | undefined
  // Each token that works, with the repositories that it reaches and its
  // permissions.
  const tokens = new Map<
    string,
    { repos: string[]; permissions: Record<string, string> }
  >()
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

      // One installation for each installed repository.
      if (url.pathname === "/app/installations" && request.method === "GET") {
        const page = Number(url.searchParams.get("page") ?? "1")
        return Response.json(
          page === 1 ? installed.map((_, index) => ({ id: index + 1 })) : [],
        )
      }

      const create = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
        url.pathname,
      )
      if (create && request.method === "POST") {
        // The id of an installation is the place of its repository plus 1.
        const first = installed[Number(create[1]) - 1]
        if (first === undefined) return notFound()
        const [owner] = first.split("/")
        if (owner === undefined) return notFound()
        const { repositories, permissions = {} } = JSON.parse(body) as {
          repositories?: string[]
          permissions?: Record<string, string>
        }
        const token = `fake-installation-token-${++made}`
        // A token that names no repository reaches each one of its
        // installation.
        tokens.set(token, {
          repos:
            repositories === undefined
              ? [first]
              : repositories.map((name) => `${owner}/${name}`),
          permissions,
        })
        return Response.json({ token }, { status: 201 })
      }

      const token = request.headers
        .get("authorization")
        ?.replace(/^Bearer /, "")
      const reached = tokens.get(token ?? "")
      if (url.pathname === "/graphql" && request.method === "POST") {
        if (!reached) {
          return Response.json({ message: "Bad credentials" }, { status: 401 })
        }
        return (
          graphql?.({
            repo: "",
            params: {},
            query: url.searchParams,
            body: body === "" ? null : (JSON.parse(body) as unknown),
            permissions: reached.permissions,
          }) ?? notFound()
        )
      }

      // The App, and its bot user, which any token can read.
      if (url.pathname === "/app" && request.method === "GET") {
        return Response.json({ slug: fakeAppSlug })
      }
      if (
        url.pathname ===
          `/users/${encodeURIComponent(`${fakeAppSlug}[bot]`)}` &&
        request.method === "GET"
      ) {
        if (!reached) {
          return Response.json({ message: "Bad credentials" }, { status: 401 })
        }
        return Response.json({
          login: `${fakeAppSlug}[bot]`,
          id: fakeBotUserId,
        })
      }

      if (
        url.pathname === "/installation/repositories" &&
        request.method === "GET"
      ) {
        if (!reached) {
          return Response.json({ message: "Bad credentials" }, { status: 401 })
        }
        const page = Number(url.searchParams.get("page") ?? "1")
        const repositories = (page === 1 ? reached.repos : []).map((repo) => ({
          full_name: repo,
          private: facts[repo]?.private ?? false,
          description: null,
          pushed_at: facts[repo]?.pushedAt ?? null,
          archived: facts[repo]?.archived ?? false,
        }))
        return Response.json({
          total_count: reached.repos.length,
          repositories,
        })
      }

      const [, root, owner, name, ...rest] = url.pathname.split("/")
      if (root !== "repos") return notFound()
      const repo = `${owner}/${name}`
      const path = rest.join("/")
      if (path === "installation" && request.method === "GET") {
        const id = installed.indexOf(repo) + 1
        return id === 0 ? notFound() : Response.json({ id })
      }

      if (!reached) {
        return Response.json({ message: "Bad credentials" }, { status: 401 })
      }
      // GitHub answers 404, not 403, to a token that cannot see a repository.
      if (!reached.repos.includes(repo)) return notFound()
      for (const route of routes.toReversed()) {
        if (route.method !== request.method) continue
        const params = match(route.path, path)
        if (params) {
          return route.handle({
            repo,
            params,
            query: url.searchParams,
            body: body === "" ? null : (JSON.parse(body) as unknown),
            permissions: reached.permissions,
          })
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
    route: (path, handle, method = "GET") => {
      routes.push({ path, handle, method })
    },
    graphql: (handle) => {
      graphql = handle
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
