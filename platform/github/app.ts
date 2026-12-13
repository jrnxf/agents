// The token provider of the GitHub App, and the one client that calls GitHub
// with its tokens (M2 spec 5.4, M4 spec 6.7). One App serves all agents. Each
// token names one repository and asks only for what its caller needs: a read
// gets one read permission, and only the calls of `pr.open` get write. No key,
// no token and no signed URL goes into an error, and this file writes no log
// line.

import { sign, type KeyObject } from "node:crypto"

import { GitHubError } from "./error"

export type GitHubApp = { appId: number; privateKey: KeyObject }

export type GitHubClientOptions = {
  /** The base URL of the API. Tests point it at a local server. */
  apiUrl?: string
  /** Tests inject one. */
  now?: () => Date
}

/**
 * What a read token may do, besides Metadata: read, which every token has.
 * Contents for code, commits and compares. Checks and Actions for the checks
 * of a commit. Issues for the issues of the ticket loop.
 */
export type ReadPermission =
  | "contents"
  | "checks"
  | "actions"
  | "issues"
  | "pull_requests"

/**
 * What one token asks for. No token asks for Workflows, Administration or any
 * other permission (M4 spec 6.7).
 */
export type Access =
  | { read: ReadPermission }
  /** Contents and Pull requests: write, for `pr.open` only. */
  | "write"

/**
 * The writes of the client that create (M4 spec 6.7, step 4 and 5): a blob, a
 * tree, a commit, a new reference, and a pull request. The one write that
 * changes a reference that exists is `moveBranch`.
 */
export type CreatePath =
  | "git/blobs"
  | "git/trees"
  | "git/commits"
  | "git/refs"
  | "pulls"

const createPaths: ReadonlySet<string> = new Set<CreatePath>([
  "git/blobs",
  "git/trees",
  "git/commits",
  "git/refs",
  "pulls",
])

export type GitHubClient = {
  /**
   * Reads `/repos/{repo}/{path}` with an installation token for that one
   * repository. `repo` is `owner/name`. `path` has no leading slash, can hold a
   * query, and goes out as it is: encode each value that comes from outside.
   *
   * It sends GET only. Any other method throws before a request leaves.
   *
   * When GitHub answers 401 to a token that the client kept, it drops that
   * token and sends the read once more with a new one.
   *
   * It returns every status. It throws when the App has no installation on the
   * repository, or when GitHub gives no token. It follows a redirect (a job log
   * is on another host) with no token. That answer holds the status and, for a
   * 2xx, the body, but no URL and no headers.
   */
  request: (
    repo: string,
    path: string,
    init?: {
      method?: string
      /** The one read permission of the token. Default: Contents. */
      permission?: ReadPermission
    },
  ) => Promise<Response>
  /**
   * Sends one POST that creates an object of `pr.open` in `repo`, with a
   * token that has Contents and Pull requests: write for that one
   * repository. It returns every status, and follows no redirect.
   */
  create: (repo: string, path: CreatePath, body: unknown) => Promise<Response>
  /**
   * The two writes of the ticket loop on a spec issue (ticket loop spec 9):
   * one comment, and a close with the reason completed. It sends them with
   * the token of `create` (Contents and Pull requests: write). GitHub lists
   * both calls under Issues: write or Pull requests: write, so the token may
   * suffice. It returns every status: a 403 means the App needs Issues:
   * write.
   */
  writeIssue: (
    repo: string,
    number: number,
    change: { comment: string } | { close: "completed" },
  ) => Promise<Response>
  /**
   * The one update path of the client (interactive session 5.8, 4.2). It
   * moves one branch under `agent/` of `repo` from the commit `before` to
   * the commit `after`, with the GraphQL mutation `updateRefs` and `force:
   * false`, so GitHub moves it only when `after` descends from the head and
   * the head is still `before`. It takes the node id of the repository from
   * the REST answer for the repository. Any other branch, or a value that is
   * not a full commit id, throws before a request leaves.
   *
   * It returns `refused` with the reason of GitHub when GitHub answers that
   * it did not move the branch. It throws when the answer is lost (a network
   * error, the time limit, a 5xx or no JSON): the branch may have moved.
   */
  moveBranch: (repo: string, move: BranchMove) => Promise<MoveResult>
  /**
   * A token for one repository, for a git process of the service (the fetch
   * into the mirror). It throws as `request` does.
   */
  token: (repo: string, access: Access, signal?: AbortSignal) => Promise<string>
  /**
   * Forgets a token from `token` that GitHub refused, so the next call makes
   * a new one. A newer token in its place stays.
   */
  forget: (repo: string, access: Access, token: string) => void
  /**
   * True when the App is installed on the repository. A run checks it before
   * it starts (M4 spec 6.7). Throws when GitHub gives another answer.
   */
  installed: (repo: string, signal?: AbortSignal) => Promise<boolean>
  /**
   * Each repository that the App reaches, for the picker of the start form
   * (M4 6.15): newest push first, with no archived repository, because
   * GitHub refuses a new branch on one. The token of each installation has
   * Metadata: read only and names no repository. Throws when GitHub gives
   * another answer than a list.
   */
  repositories: (signal?: AbortSignal) => Promise<GitHubRepository[]>
  /**
   * Each repository that the App reaches, archived ones too, with the facts
   * of the `github.repositories` tool (M4 6.16): newest push first. With
   * `publicOnly`, a private repository is left out before any other call.
   * The README check reads each repository with a token that has Contents:
   * read, and keeps only its status: 200 is yes, 404 is no, any other
   * answer is null. No text of a README leaves this client.
   */
  repositoryFacts: (options: {
    publicOnly: boolean
    signal?: AbortSignal
  }) => Promise<GitHubRepositoryFacts[]>
  /**
   * The bot user of the App as a git identity: its login, and the noreply
   * email that GitHub links to that user. It reads the slug of the App with
   * the app token, then the user with a read token for `repo`. The client
   * keeps the answer, and forgets a failure. Calls at one time share one
   * read, with its own time limit. Throws when GitHub gives another answer.
   */
  botUser: (repo: string) => Promise<GitIdentity>
}

/** A name and an email, as the author or the committer of a commit. */
export type GitIdentity = { name: string; email: string }

/** A repository that the App reaches. */
export type GitHubRepository = {
  /** `owner/name`. */
  fullName: string
  private: boolean
  description: string | null
  /** ISO time of the last push, or null for an empty repository. */
  pushedAt: string | null
}

/** A repository with the facts of the `github.repositories` tool. */
export type GitHubRepositoryFacts = GitHubRepository & {
  /** The main language that GitHub names, or null. */
  language: string | null
  archived: boolean
  fork: boolean
  /** True with a README on the default branch. Null when GitHub did not say. */
  readme: boolean | null
}

// The README checks of one call that run at one time. No data supports 8: it
// keeps a list of about 50 repositories to a few seconds, well under the
// secondary rate limit of GitHub (100 concurrent requests).
const README_CHECKS = 8

// The size of a page of a list call. GitHub allows 100 at most.
const PAGE = 100

// The most pages of one list, a bound for an answer that never ends.
const MAX_PAGES = 50

/** One move of `moveBranch`: a branch name without `refs/heads/`. */
export type BranchMove = { branch: string; before: string; after: string }

export type MoveResult = { moved: true } | { refused: string }

const commitId = /^[0-9a-f]{40}$/

// The mutation of `moveBranch`. The input holds one RefUpdate.
const updateRefs = `mutation ($input: UpdateRefsInput!) {
  updateRefs(input: $input) { clientMutationId }
}`

/**
 * The input of `updateRefs` for one move. It throws for a branch outside
 * `agent/`, a name that git would not take, or an id that is not a full
 * commit id, so no request leaves for them.
 */
export function refUpdateInput(repositoryId: string, move: BranchMove) {
  const { branch, before, after } = move
  if (
    !/^agent\/[\w./-]+$/.test(branch) ||
    branch.includes("..") ||
    branch.includes("//") ||
    branch.endsWith("/") ||
    branch.endsWith(".lock")
  ) {
    throw new Error(
      `The GitHub client moves only a branch under agent/, not "${branch}".`,
    )
  }
  if (!commitId.test(before) || !commitId.test(after)) {
    throw new Error("A move of a branch needs two full commit ids.")
  }
  return {
    repositoryId,
    refUpdates: [
      {
        name: `refs/heads/${branch}`,
        beforeOid: before,
        afterOid: after,
        force: false,
      },
    ],
  }
}

// The permissions of the token request. Metadata: read comes with each one.
function permissions(access: Access): Record<string, "read" | "write"> {
  return access === "write"
    ? { contents: "write", pull_requests: "write" }
    : { [access.read]: "read" }
}

// The key of a cached token. GitHub names are not case-sensitive.
function tokenKey(repo: string, access: Access): string {
  return `${repo.toLowerCase()} ${accessKey(access)}`
}

function accessKey(access: Access): string {
  return access === "write" ? "write" : `read:${access.read}`
}

// An installation token lives one hour. The rest of the hour is the margin for
// the call that uses it.
const tokenKeepMs = 50 * 60 * 1000

// One time limit for a call: the token, the answer and its body.
const timeLimitMs = 60_000

// One part of a JWT: its JSON in base64url.
function jwtPart(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

// The app token: a JWT that the App key signs with RS256. GitHub wants iat a
// minute in the past, against clock drift, and exp 10 minutes ahead at most.
function appToken({ appId, privateKey }: GitHubApp, now: Date) {
  const seconds = Math.floor(now.getTime() / 1000)
  const unsigned = `${jwtPart({ alg: "RS256", typ: "JWT" })}.${jwtPart({
    iat: seconds - 60,
    exp: seconds + 540,
    iss: String(appId),
  })}`
  const signature = sign("sha256", Buffer.from(unsigned), privateKey)
  return `${unsigned}.${signature.toString("base64url")}`
}

const headers = (credential: string) => ({
  accept: "application/vnd.github+json",
  authorization: `Bearer ${credential}`,
  "x-github-api-version": "2022-11-28",
})

const refusedCredentials = new WeakMap<Response, string>()

/** The API error body with the credential used for the request removed. */
export async function githubErrorBody(response: Response): Promise<unknown> {
  const credential = refusedCredentials.get(response)
  try {
    return JSON.parse(await response.text(), (_key, value: unknown) =>
      credential && typeof value === "string"
        ? value.replaceAll(credential, "***")
        : value,
    ) as unknown
  } catch {
    return null
  } finally {
    refusedCredentials.delete(response)
  }
}

// One field of a JSON answer. The caller makes its own error, because the body
// of an answer can hold a token.
async function field(response: Response, name: string): Promise<unknown> {
  const body: unknown = await response.json().catch(() => null)
  return (body as Record<string, unknown> | null)?.[name]
}

function checkRepo(repo: string) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    throw new Error(`"${repo}" is not a repository name (owner/name).`)
  }
}

// The URL of a read. It stays below the repository of the call, so a value that
// the model chose cannot move the request. The parsed URL has resolved each `.`
// and `..` segment, also an encoded one, so such a segment in the name or in the
// path breaks the prefix.
function readUrl(apiUrl: string, repo: string, path: string): URL {
  checkRepo(repo)
  const root = `${apiUrl}/repos/${repo}/`
  // An empty path reads the repository itself.
  if (path === "") return new URL(root.slice(0, -1))
  const url = new URL(root + path)
  if (path.startsWith("/") || !url.href.startsWith(root)) {
    throw new Error(
      `The path "${path}" of ${repo} does not stay below the repository.`,
    )
  }
  return url
}

const downloadFailed = () =>
  new Error("The download that GitHub redirected to failed.")

// The same bytes. A read that fails gets a new error.
function withNewError(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) controller.close()
        else controller.enqueue(value)
      } catch {
        controller.error(downloadFailed())
      }
    },
    cancel: (reason) => reader.cancel(reason),
  })
}

// The target of a redirect is a signed URL, so it is a credential too. No token
// goes there. The URL stays in this function: the answer does not hold it, and
// no error does (an error of `fetch` holds the URL). The answer is the status
// and, for a 2xx, the bytes: the body of a refusal can repeat the signature.
async function download(location: string, base: URL, signal: AbortSignal) {
  try {
    const { ok, status, body } = await fetch(new URL(location, base), {
      signal,
    })
    if (ok && body) return new Response(withNewError(body), { status })
    await body?.cancel()
    return new Response(null, { status })
  } catch {
    throw downloadFailed()
  }
}

export function createGitHubClient(
  app: GitHubApp,
  options: GitHubClientOptions = {},
): GitHubClient {
  const apiUrl = new URL(
    options.apiUrl ?? "https://api.github.com",
  ).href.replace(/\/$/, "")
  const now = options.now ?? (() => new Date())

  // One token for each repository and access. GitHub names are not
  // case-sensitive.
  const tokens = new Map<string, { token: string; until: number }>()

  // The installation of a repository, or null when the App has none. The
  // only calls with the app token, and the only other POST. Nothing outside
  // this file can reach them. Like every call with a credential, they follow
  // no redirect.
  async function installation(repo: string, signal: AbortSignal) {
    checkRepo(repo)
    const found = await fetch(`${apiUrl}/repos/${repo}/installation`, {
      headers: headers(appToken(app, now())),
      redirect: "manual",
      signal,
    })
    if (found.status === 404) {
      await found.body?.cancel()
      return null
    }
    const id = await field(found, "id")
    if (!found.ok || typeof id !== "number") {
      throw new GitHubError(
        found.status,
        `GitHub answered ${found.status} to the installation lookup of ${repo}.`,
      )
    }
    return id
  }

  async function installationToken(
    repo: string,
    access: Access,
    signal: AbortSignal,
  ) {
    const key = tokenKey(repo, access)
    const time = now()
    const kept = tokens.get(key)
    if (kept && time.getTime() < kept.until) {
      return { token: kept.token, reused: true }
    }

    const id = await installation(repo, signal)
    if (id === null) {
      throw new GitHubError(
        404,
        `The GitHub App has no installation on ${repo}.`,
      )
    }
    const created = await fetch(
      `${apiUrl}/app/installations/${id}/access_tokens`,
      {
        method: "POST",
        headers: headers(appToken(app, time)),
        body: JSON.stringify({
          repositories: [repo.split("/")[1]],
          permissions: permissions(access),
        }),
        redirect: "manual",
        signal,
      },
    )
    const token = await field(created, "token")
    if (!created.ok || typeof token !== "string") {
      throw new GitHubError(
        created.status,
        `GitHub answered ${created.status} to the token request for ${repo}.`,
      )
    }
    tokens.set(key, { token, until: time.getTime() + tokenKeepMs })
    return { token, reused: false }
  }

  // Forgets a token that GitHub refused. A call that ran at the same time can
  // have put a new one in its place, and that one stays.
  function forget(repo: string, access: Access, token: string) {
    const key = tokenKey(repo, access)
    if (tokens.get(key)?.token === token) tokens.delete(key)
  }

  // Sends a call with a token, and once more with a new token when GitHub
  // answers 401 to a token that the client kept. GitHub can end a token
  // before its hour, for example after a revoke. A 403 keeps the token: it
  // names a permission or a rate limit, and a new token would only use up
  // the limit. A 401 means that GitHub did nothing, so a POST can go again.
  async function withToken(
    repo: string,
    access: Access,
    signal: AbortSignal,
    send: (token: string) => Promise<Response>,
  ) {
    const sendWith = async (token: string) => {
      const response = await send(token)
      if (response.status === 401) forget(repo, access, token)
      if (response.status >= 400) refusedCredentials.set(response, token)
      return response
    }
    const { token, reused } = await installationToken(repo, access, signal)
    const response = await sendWith(token)
    if (response.status !== 401 || !reused) return response
    await response.body?.cancel()
    return sendWith((await installationToken(repo, access, signal)).token)
  }

  // A token of one installation for a list call, with no repository named.
  async function installationListToken(
    id: number,
    permissions: Record<string, "read">,
    signal: AbortSignal,
  ): Promise<string> {
    const created = await fetch(
      `${apiUrl}/app/installations/${id}/access_tokens`,
      {
        method: "POST",
        headers: headers(appToken(app, now())),
        body: JSON.stringify({ permissions }),
        redirect: "manual",
        signal,
      },
    )
    const token = await field(created, "token")
    if (!created.ok || typeof token !== "string") {
      throw new GitHubError(
        created.status,
        `GitHub answered ${created.status} to the token request of the repository list.`,
      )
    }
    return token
  }

  // The README answer of each repository, by its lowercase name, with the
  // last push that it holds for (M4 6.16). A push can add or remove the
  // README, and it moves pushedAt, so a new push replaces the entry.
  const readmes = new Map<
    string,
    { pushedAt: string | null; readme: boolean }
  >()

  // Each repository of each installation, archived ones too, newest push
  // first, each one once.
  async function listRepositories(
    signal?: AbortSignal,
  ): Promise<(ListedRepository & { installation: number })[]> {
    const limit = AbortSignal.timeout(timeLimitMs)
    const both = signal ? AbortSignal.any([signal, limit]) : limit
    // Each page of a list, until a short one.
    async function pages<T>(
      url: (page: number) => string,
      credential: string,
      items: (body: unknown) => T[] | null,
    ): Promise<T[]> {
      const all: T[] = []
      for (let page = 1; page <= MAX_PAGES; page++) {
        const response = await fetch(url(page), {
          headers: headers(credential),
          redirect: "manual",
          signal: both,
        })
        const body: unknown = await response.json().catch(() => null)
        const found = response.ok ? items(body) : null
        if (found === null) {
          throw new GitHubError(
            response.status,
            `GitHub answered ${response.status} to the repository list.`,
          )
        }
        all.push(...found)
        if (found.length < PAGE) break
      }
      return all
    }
    const ids = await pages(
      (page) => `${apiUrl}/app/installations?per_page=${PAGE}&page=${page}`,
      appToken(app, now()),
      (body) =>
        Array.isArray(body)
          ? body.flatMap((item: { id?: unknown }) =>
              typeof item.id === "number" ? [item.id] : [],
            )
          : null,
    )
    const found: (ListedRepository & { installation: number })[] = []
    for (const id of ids) {
      // Metadata: read and no repository: the token sees the names and
      // nothing of the content.
      const token = await installationListToken(id, { metadata: "read" }, both)
      const listed = await pages(
        (page) =>
          `${apiUrl}/installation/repositories?per_page=${PAGE}&page=${page}`,
        token,
        (body) => {
          const list = (body as { repositories?: unknown } | null)?.repositories
          return Array.isArray(list) ? list.flatMap(toRepository) : null
        },
      )
      found.push(...listed.map((one) => ({ ...one, installation: id })))
    }
    const seen = new Set<string>()
    return found
      .filter((repository) => {
        const key = repository.fullName.toLowerCase()
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .toSorted((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""))
  }

  // The bot user of the App does not change while the service runs. Calls
  // at one time share one read, so it takes no signal of a caller: a stop
  // of one run must not fail the read of another.
  let botUser: Promise<GitIdentity> | undefined

  async function readBotUser(repo: string): Promise<GitIdentity> {
    const both = AbortSignal.timeout(timeLimitMs)
    const found = await fetch(`${apiUrl}/app`, {
      headers: headers(appToken(app, now())),
      redirect: "manual",
      signal: both,
    })
    const slug = await field(found, "slug")
    if (!found.ok || typeof slug !== "string") {
      throw new GitHubError(
        found.status,
        `GitHub answered ${found.status} to the read of the App.`,
      )
    }
    const login = `${slug}[bot]`
    const user = await withToken(repo, { read: "contents" }, both, (token) =>
      fetch(`${apiUrl}/users/${encodeURIComponent(login)}`, {
        headers: headers(token),
        redirect: "manual",
        signal: both,
      }),
    )
    const id = await field(user, "id")
    if (!user.ok || typeof id !== "number") {
      throw new GitHubError(
        user.status,
        `GitHub answered ${user.status} to the read of ${login}.`,
      )
    }
    return { name: login, email: `${id}+${login}@users.noreply.github.com` }
  }

  return {
    botUser(repo) {
      botUser ??= readBotUser(repo).catch((error: unknown) => {
        botUser = undefined
        throw error
      })
      return botUser
    },

    async request(repo, path, init = {}) {
      // Contents: read lets the token create a commit comment, so this check is
      // the guard of that write. It comes before every request.
      if (init.method !== undefined && init.method !== "GET") {
        throw new Error("The GitHub client sends GET only.")
      }
      const url = readUrl(apiUrl, repo, path)
      const signal = AbortSignal.timeout(timeLimitMs)
      const access: Access = { read: init.permission ?? "contents" }
      const response = await withToken(repo, access, signal, (token) =>
        fetch(url, {
          method: "GET",
          headers: headers(token),
          redirect: "manual",
          signal,
        }),
      )
      const location = response.headers.get("location")
      if (response.status < 300 || response.status >= 400 || !location) {
        return response
      }
      await response.body?.cancel()
      return download(location, url, signal)
    },

    async create(repo, path, body) {
      // The type holds the paths, and this check holds them for a caller
      // that casts.
      if (!createPaths.has(path)) {
        throw new Error(`The GitHub client creates nothing at "${path}".`)
      }
      const url = readUrl(apiUrl, repo, path)
      const signal = AbortSignal.timeout(timeLimitMs)
      return withToken(repo, "write", signal, (token) =>
        fetch(url, {
          method: "POST",
          headers: headers(token),
          body: JSON.stringify(body),
          redirect: "manual",
          signal,
        }),
      )
    },

    async writeIssue(repo, number, change) {
      if (!Number.isSafeInteger(number) || number < 1) {
        throw new Error(`"${number}" is not an issue number.`)
      }
      const comment = "comment" in change
      const url = readUrl(
        apiUrl,
        repo,
        comment ? `issues/${number}/comments` : `issues/${number}`,
      )
      const body = comment
        ? { body: change.comment }
        : { state: "closed", state_reason: change.close }
      const signal = AbortSignal.timeout(timeLimitMs)
      return withToken(repo, "write", signal, (token) =>
        fetch(url, {
          method: comment ? "POST" : "PATCH",
          headers: headers(token),
          body: JSON.stringify(body),
          redirect: "manual",
          signal,
        }),
      )
    },

    async moveBranch(repo, move) {
      checkRepo(repo)
      // The check of the input comes before any request.
      refUpdateInput("", move)
      const signal = AbortSignal.timeout(timeLimitMs)
      const found = await withToken(repo, "write", signal, (token) =>
        fetch(readUrl(apiUrl, repo, ""), {
          method: "GET",
          headers: headers(token),
          redirect: "manual",
          signal,
        }),
      )
      const nodeId = await field(found, "node_id")
      if (!found.ok || typeof nodeId !== "string") {
        throw new GitHubError(
          found.status,
          `GitHub answered ${found.status} to the read of ${repo}, so the branch did not move.`,
        )
      }
      const response = await withToken(repo, "write", signal, (token) =>
        fetch(`${apiUrl}/graphql`, {
          method: "POST",
          headers: headers(token),
          body: JSON.stringify({
            query: updateRefs,
            variables: { input: refUpdateInput(nodeId, move) },
          }),
          redirect: "manual",
          signal,
        }),
      )
      if (response.status >= 500) {
        await response.body?.cancel()
        throw new GitHubError(
          response.status,
          `GitHub answered ${response.status} to the move of ${move.branch}.`,
        )
      }
      const body = (await githubErrorBody(response)) as {
        data?: { updateRefs?: unknown } | null
        errors?: { message?: unknown }[]
        message?: unknown
      } | null
      if (body === null || typeof body !== "object") {
        throw new Error(
          `GitHub sent no JSON to the move of ${move.branch}, so it is not known if the branch moved.`,
        )
      }
      const reasons = [
        ...(Array.isArray(body.errors) ? body.errors : []).map((error) =>
          String(error.message),
        ),
        ...(typeof body.message === "string" ? [body.message] : []),
      ]
      if (response.status >= 400 || reasons.length > 0) {
        return {
          refused: reasons.join(" ") || `GitHub answered ${response.status}.`,
        }
      }
      if (body.data?.updateRefs == null) {
        throw new Error(
          `GitHub sent no result for the move of ${move.branch}, so it is not known if the branch moved.`,
        )
      }
      return { moved: true }
    },

    async token(repo, access, signal) {
      const limit = AbortSignal.timeout(timeLimitMs)
      const both = signal ? AbortSignal.any([signal, limit]) : limit
      return (await installationToken(repo, access, both)).token
    },

    forget,

    async installed(repo, signal) {
      const limit = AbortSignal.timeout(timeLimitMs)
      const both = signal ? AbortSignal.any([signal, limit]) : limit
      return (await installation(repo, both)) !== null
    },

    async repositories(signal) {
      const all = await listRepositories(signal)
      return all
        .filter((repository) => !repository.archived)
        .map((repository) => ({
          fullName: repository.fullName,
          private: repository.private,
          description: repository.description,
          pushedAt: repository.pushedAt,
        }))
    },

    async repositoryFacts({ publicOnly, signal }) {
      const limit = AbortSignal.timeout(timeLimitMs)
      const both = signal ? AbortSignal.any([signal, limit]) : limit
      const found = (await listRepositories(both)).filter(
        (repository) => !publicOnly || !repository.private,
      )
      const facts: GitHubRepositoryFacts[] = found.map((repository) => ({
        fullName: repository.fullName,
        private: repository.private,
        description: repository.description,
        pushedAt: repository.pushedAt,
        language: repository.language,
        archived: repository.archived,
        fork: repository.fork,
        readme: null,
      }))
      // One token with Contents: read for each installation, made only when
      // a repository of it is checked.
      const readmeTokens = new Map<number, Promise<string>>()
      const readmeToken = (id: number) => {
        let token = readmeTokens.get(id)
        if (token === undefined) {
          token = installationListToken(id, { contents: "read" }, both)
          readmeTokens.set(id, token)
        }
        return token
      }
      let next = 0
      const check = async () => {
        while (next < found.length) {
          const index = next++
          const repository = found[index]
          const fact = facts[index]
          if (repository === undefined || fact === undefined) break
          const key = repository.fullName.toLowerCase()
          const cached = readmes.get(key)
          if (cached !== undefined && cached.pushedAt === repository.pushedAt) {
            fact.readme = cached.readme
            continue
          }
          let readme: boolean | null
          try {
            const answer = await fetch(
              `${apiUrl}/repos/${repository.fullName}/readme`,
              {
                headers: headers(await readmeToken(repository.installation)),
                redirect: "manual",
                signal: both,
              },
            )
            await answer.body?.cancel()
            readme =
              answer.status === 200
                ? true
                : answer.status === 404
                  ? false
                  : null
          } catch (error) {
            // The caller gave up, so the call ends. A failed check of one
            // repository, its token or the time limit gives null, and the
            // list still goes back.
            if (signal?.aborted) throw error
            readme = null
          }
          if (readme !== null) {
            readmes.set(key, { pushedAt: repository.pushedAt, readme })
          }
          fact.readme = readme
        }
      }
      await Promise.all(Array.from({ length: README_CHECKS }, check))
      return facts
    },
  }
}

// One repository of a list answer, or none for an item of another shape.
function toRepository(item: unknown): ListedRepository[] {
  const value = item as Record<string, unknown> | null
  const fullName = value?.full_name
  if (typeof fullName !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(fullName)) {
    return []
  }
  return [
    {
      fullName,
      private: value?.private === true,
      description:
        typeof value?.description === "string" ? value.description : null,
      pushedAt: typeof value?.pushed_at === "string" ? value.pushed_at : null,
      archived: value?.archived === true,
      fork: value?.fork === true,
      language: typeof value?.language === "string" ? value.language : null,
    },
  ]
}

// A repository of a list answer, with the facts that only the tool gives.
type ListedRepository = GitHubRepository & {
  archived: boolean
  fork: boolean
  language: string | null
}

/** The read permissions of a token, such as `{ issues: "read" }`. */
export type ReadPermissions = Readonly<Record<string, "read">>

/** One error of a GraphQL answer. `path` names the field that has no data. */
export type GraphQLError = {
  type?: string
  path?: readonly (string | number)[]
  message: string
}

export type GitHubGraphQL = {
  /**
   * Sends one GraphQL query with an installation token that names `repo`
   * only and has only `permissions`, all of them reads (ticket loop spec 3.2,
   * the narrow token). A mutation throws before a request leaves.
   *
   * It returns the data and the errors of a 200. A field that GitHub could
   * not resolve is null in the data and has an error. It throws on any other
   * status, with no body in the error.
   */
  query: (
    repo: string,
    permissions: ReadPermissions,
    query: string,
    variables: Record<string, unknown>,
  ) => Promise<{ data: unknown; errors: GraphQLError[] }>
}

/**
 * The GraphQL reads of the App. It keeps its own tokens, apart from those of
 * `createGitHubClient`, as each of its tokens names its permissions.
 */
export function createGitHubGraphQL(
  app: GitHubApp,
  options: GitHubClientOptions = {},
): GitHubGraphQL {
  const apiUrl = new URL(
    options.apiUrl ?? "https://api.github.com",
  ).href.replace(/\/$/, "")
  const now = options.now ?? (() => new Date())
  const tokens = new Map<string, { token: string; until: number }>()

  async function narrowToken(
    repo: string,
    permissions: ReadPermissions,
    signal: AbortSignal,
  ) {
    const key = `${repo.toLowerCase()} ${JSON.stringify(
      Object.entries(permissions).toSorted(([a], [b]) => a.localeCompare(b)),
    )}`
    const time = now()
    const kept = tokens.get(key)
    if (kept && time.getTime() < kept.until) {
      return { key, token: kept.token, reused: true }
    }
    const authorization = headers(appToken(app, time))
    const found = await fetch(`${apiUrl}/repos/${repo}/installation`, {
      headers: authorization,
      redirect: "manual",
      signal,
    })
    if (found.status === 404) {
      await found.body?.cancel()
      throw new GitHubError(
        404,
        `The GitHub App has no installation on ${repo}.`,
      )
    }
    const id = await field(found, "id")
    if (!found.ok || typeof id !== "number") {
      throw new GitHubError(
        found.status,
        `GitHub answered ${found.status} to the installation lookup of ${repo}.`,
      )
    }
    const created = await fetch(
      `${apiUrl}/app/installations/${id}/access_tokens`,
      {
        method: "POST",
        headers: authorization,
        body: JSON.stringify({
          repositories: [repo.split("/")[1]],
          permissions,
        }),
        redirect: "manual",
        signal,
      },
    )
    const token = await field(created, "token")
    if (!created.ok || typeof token !== "string") {
      throw new GitHubError(
        created.status,
        `GitHub answered ${created.status} to the token request for ${repo}.`,
      )
    }
    tokens.set(key, { token, until: time.getTime() + tokenKeepMs })
    return { key, token, reused: false }
  }

  return {
    async query(repo, permissions, query, variables) {
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
        throw new Error(`"${repo}" is not a repository name (owner/name).`)
      }
      const names = Object.keys(permissions)
      if (
        names.length === 0 ||
        Object.values(permissions).some((level) => level !== "read")
      ) {
        throw new Error("A GraphQL read needs read permissions only.")
      }
      // An operation starts the document or follows the closing brace of the
      // one before it. A comment could hide the keyword, so comments go
      // first. A field named "mutation" is refused too, which is safe.
      const operations = query.replace(/#[^\n]*/g, "")
      if (/(?:^|\})\s*(?:mutation|subscription)\b/.test(operations)) {
        throw new Error("The GraphQL client sends queries only.")
      }
      const signal = AbortSignal.timeout(timeLimitMs)
      const post = (token: string) =>
        fetch(`${apiUrl}/graphql`, {
          method: "POST",
          headers: headers(token),
          body: JSON.stringify({ query, variables }),
          redirect: "manual",
          signal,
        })
      const first = await narrowToken(repo, permissions, signal)
      let response = await post(first.token)
      if (response.status === 401 && first.reused) {
        await response.body?.cancel()
        if (tokens.get(first.key)?.token === first.token) {
          tokens.delete(first.key)
        }
        response = await post(
          (await narrowToken(repo, permissions, signal)).token,
        )
      }
      if (response.status !== 200) {
        await response.body?.cancel()
        throw new GitHubError(
          response.status,
          `GitHub answered ${response.status} to the GraphQL read of ${repo}.`,
        )
      }
      const body: unknown = await response.json().catch(() => null)
      if (typeof body !== "object" || body === null) {
        throw new Error(`GitHub sent no JSON to the GraphQL read of ${repo}.`)
      }
      const { data = null, errors = [] } = body as {
        data?: unknown
        errors?: GraphQLError[]
      }
      return { data, errors: Array.isArray(errors) ? errors : [] }
    },
  }
}
