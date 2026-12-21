// The GitHub client of the runner (tools for threads spec 5.1 and 5.9). It
// runs `gh` with the `PATH` of the owner's shell, and `gh` holds the
// owner's sign-in: the runner never reads a GitHub token (rule 7).
//
// Each call:
// - gives `gh` its arguments as a list, with no shell;
// - checks each value from an agent, a link or a folder against a strict
//   pattern first, and passes it as the value of a flag (`-f name=value`),
//   so it can never become a flag;
// - has a time limit, after which the process is killed;
// - keeps the output of `gh auth status` out of each log: it holds a masked
//   token line, so the check reads only the exit code.
import type {
  GithubSignIn,
  PullRequestCheck,
} from "@jrnxf/agents/chat/protocol"

/** The time limit of one `gh` call, in ms. */
export const GH_LIMIT_MS = 20_000

/** The host of each call. `GH_HOST` of the owner's shell does not move it. */
const HOST = "github.com"

/** A repository on GitHub, as `owner/name`, checked by `parseRepository`. */
export type Repository = { owner: string; name: string }

// Owner: a GitHub login, at most 39 letters, digits and inner hyphens.
// Name: letters, digits, `.`, `_` and `-`, with no `-` first, and not `.`
// or `..`. Neither part can start with `-`, so neither can read as a flag.
const REPOSITORY =
  /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9._][A-Za-z0-9._-]{0,99})$/

/** The repository of a text `owner/name`, or null when the text is not one. */
export function parseRepository(text: string): Repository | null {
  const match = REPOSITORY.exec(text)
  if (match === null) return null
  const [, owner = "", name = ""] = match
  if (name === "." || name === "..") return null
  return { owner, name }
}

export function formatRepository(repository: Repository): string {
  return `${repository.owner}/${repository.name}`
}

// A branch name that git allows, less the rare forms: no `-` first, no
// space, no control character, no `..`, no `@{`, at most 255 bytes.
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*@\{)[A-Za-z0-9._/+-]{1,255}$/

/** Whether a text is a branch name that the watch looks up. */
export function isBranchName(text: string): boolean {
  return BRANCH.test(text)
}

/** The repository of a git remote URL on GitHub, or null. */
export function repositoryOfRemote(url: string): Repository | null {
  const match =
    /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    )
  return match?.[1] === undefined ? null : parseRepository(match[1])
}

/** Why a call failed, each with a plain sentence for the owner. */
export type GithubFailure =
  | "missing"
  | "signed_out"
  | "not_found"
  | "rate_limit"
  | "timeout"
  | "failed"

const SENTENCES: Record<GithubFailure, string> = {
  missing: "Install the GitHub CLI (`gh`) on this Mac.",
  signed_out: "Sign in to GitHub with `gh auth login` on this Mac.",
  not_found:
    "GitHub has no such pull request, or the sign-in of this Mac cannot see it.",
  rate_limit:
    "The GitHub rate limit of the sign-in of this Mac is used up. The watch reads again later.",
  timeout: "GitHub took too long to answer.",
  failed: "The GitHub CLI failed.",
}

export class GithubError extends Error {
  readonly kind: GithubFailure
  constructor(kind: GithubFailure) {
    super(SENTENCES[kind])
    this.name = "GithubError"
    this.kind = kind
  }
}

/** What GitHub says of a pull request, as the runner keeps it. */
export type PullRequestRead = {
  title: string
  url: string
  state: "open" | "merged" | "closed" | "unknown"
  draft: boolean
  merge: "clean" | "blocked" | "conflicts" | "unknown"
  review: "approved" | "changes_requested" | "required" | null
  /** The head commit, when GitHub gave one. */
  head?: string
  checks: PullRequestCheck[]
  /** GitHub's auto-merge is on for it. */
  autoMerge: boolean
}

/** An open pull request whose head is a branch. */
export type FoundPullRequest = { number: number; title: string; url: string }

export type GithubClient = {
  /**
   * The sign-in of `gh` for github.com. `missing`: no `gh` in the `PATH`.
   * It never throws: a time-out or another failure reads as signed out.
   */
  signIn(): Promise<GithubSignIn>
  /** One read of a pull request. It throws a `GithubError`. */
  read(repository: Repository, number: number): Promise<PullRequestRead>
  /**
   * The open pull request whose head is `branch` in the same repository,
   * or null. A branch that is the default branch of the repository gets
   * null. It throws a `GithubError`.
   */
  find(repository: Repository, branch: string): Promise<FoundPullRequest | null>
}

export type GithubClientOptions = {
  /** The `gh` program. A test gives a fake one. */
  gh?: string
  /** The time limit of each call, in ms. */
  limitMs?: number
  /** More environment for `gh`, for a test. */
  env?: Record<string, string>
}

type GhRun = { code: number; out: string; err: string }

// The read of one pull request (spec 5.9): the state, the draft mark, the
// merge state, the review decision, the auto-merge request and the rollup
// of checks, in one query. `rateLimit { cost }` gives its point cost.
export const READ_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  rateLimit { cost remaining }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      title url state isDraft mergeStateStatus reviewDecision headRefOid
      autoMergeRequest { enabledAt }
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
        __typename
        ... on CheckRun { name status conclusion startedAt completedAt }
        ... on StatusContext { context state createdAt }
      } } } } } }
    }
  }
}`

// The open pull request of a branch, in the same repository: a pull request
// from a fork with a branch of the same name is not the thread's.
export const FIND_QUERY = `query($owner: String!, $name: String!, $branch: String!) {
  rateLimit { cost remaining }
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequests(headRefName: $branch, states: OPEN, first: 10, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { number title url isCrossRepository }
    }
  }
}`

function failureOf(run: GhRun): GithubFailure {
  const text = `${run.err}\n${run.out}`
  if (/rate limit/i.test(text)) return "rate_limit"
  if (
    /gh auth login|not logged in|authentication|bad credentials|HTTP 401/i.test(
      text,
    )
  ) {
    return "signed_out"
  }
  if (/could not resolve to|NOT_FOUND|HTTP 404/i.test(text)) return "not_found"
  return "failed"
}

function time(text: unknown): number | null {
  if (typeof text !== "string") return null
  const at = Date.parse(text)
  return Number.isNaN(at) ? null : at
}

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"])
const FAILED = new Set([
  "FAILURE",
  "ERROR",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
])
const RUNNING = new Set([
  "QUEUED",
  "IN_PROGRESS",
  "WAITING",
  "PENDING",
  "REQUESTED",
  "EXPECTED",
])

/** The state of one check of the rollup. A new GitHub value reads `unknown`. */
function checkState(value: unknown): PullRequestCheck["state"] {
  if (typeof value !== "string") return "unknown"
  if (PASSED.has(value)) return "passed"
  if (FAILED.has(value)) return "failed"
  if (RUNNING.has(value)) return "running"
  return "unknown"
}

type Node = Record<string, unknown>

function asNode(value: unknown): Node | null {
  return typeof value === "object" && value !== null ? (value as Node) : null
}

function nodesOf(value: unknown): Node[] {
  const nodes = asNode(value)?.nodes
  return Array.isArray(nodes)
    ? nodes.flatMap((node) => {
        const one = asNode(node)
        return one === null ? [] : [one]
      })
    : []
}

function checkOf(node: Node): PullRequestCheck | null {
  if (node.__typename === "CheckRun" && typeof node.name === "string") {
    const done = node.status === "COMPLETED"
    return {
      name: node.name,
      state: done ? checkState(node.conclusion) : checkState(node.status),
      startedAt: time(node.startedAt),
      endedAt: done ? time(node.completedAt) : null,
    }
  }
  if (node.__typename === "StatusContext" && typeof node.context === "string") {
    const state = checkState(node.state)
    return {
      name: node.context,
      state,
      startedAt: time(node.createdAt),
      endedAt: null,
    }
  }
  return null
}

const MERGE: Record<string, PullRequestRead["merge"]> = {
  CLEAN: "clean",
  HAS_HOOKS: "clean",
  UNSTABLE: "clean",
  BLOCKED: "blocked",
  BEHIND: "blocked",
  DRAFT: "blocked",
  DIRTY: "conflicts",
}

const REVIEW: Record<string, NonNullable<PullRequestRead["review"]>> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  REVIEW_REQUIRED: "required",
}

const STATE: Record<string, PullRequestRead["state"]> = {
  OPEN: "open",
  MERGED: "merged",
  CLOSED: "closed",
}

/** The read of the answer of `READ_QUERY`, or null when it holds none. */
export function readOf(answer: unknown): PullRequestRead | null {
  const pr = asNode(
    asNode(asNode(asNode(answer)?.data)?.repository)?.pullRequest,
  )
  if (pr === null) return null
  const commit = asNode(nodesOf(pr.commits)[0]?.commit)
  const contexts = asNode(commit?.statusCheckRollup)?.contexts
  const review = typeof pr.reviewDecision === "string" ? pr.reviewDecision : ""
  return {
    title: typeof pr.title === "string" ? pr.title : "",
    url: typeof pr.url === "string" ? pr.url : "",
    state: STATE[String(pr.state)] ?? "unknown",
    draft: pr.isDraft === true,
    merge: MERGE[String(pr.mergeStateStatus)] ?? "unknown",
    review: REVIEW[review] ?? null,
    ...(typeof pr.headRefOid === "string" ? { head: pr.headRefOid } : {}),
    checks: nodesOf(contexts).flatMap((node) => checkOf(node) ?? []),
    autoMerge: asNode(pr.autoMergeRequest) !== null,
  }
}

/** The pull request of the answer of `FIND_QUERY`, or null. */
export function foundOf(
  answer: unknown,
  branch: string,
): FoundPullRequest | null {
  const repository = asNode(asNode(asNode(answer)?.data)?.repository)
  if (repository === null) return null
  // The default branch is the base of the pull requests, not a head of one.
  if (asNode(repository.defaultBranchRef)?.name === branch) return null
  for (const node of nodesOf(repository.pullRequests)) {
    if (node.isCrossRepository !== false) continue
    if (
      typeof node.number === "number" &&
      Number.isInteger(node.number) &&
      node.number > 0 &&
      typeof node.title === "string" &&
      typeof node.url === "string"
    ) {
      return { number: node.number, title: node.title, url: node.url }
    }
  }
  return null
}

export function makeGithubClient(
  options: GithubClientOptions = {},
): GithubClient {
  const gh = options.gh ?? "gh"
  const limitMs = options.limitMs ?? GH_LIMIT_MS

  /**
   * Runs `gh` with a list of arguments and a time limit. It throws a
   * `GithubError`: `missing` when `gh` cannot start, `timeout` past the
   * limit. Each other end is for the caller.
   */
  async function run(
    args: readonly string[],
    output: "pipe" | "ignore" = "pipe",
  ): Promise<GhRun> {
    const signal = AbortSignal.timeout(limitMs)
    let child
    try {
      child = Bun.spawn([gh, ...args], {
        signal,
        // `gh` may wait for a child of its own, so the kill is hard.
        killSignal: "SIGKILL",
        stdin: "ignore",
        stdout: output,
        stderr: output,
        env: {
          ...process.env,
          ...options.env,
          // No prompt, no colour, no update check.
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
          NO_COLOR: "1",
          CLICOLOR: "0",
        },
      })
    } catch {
      throw new GithubError("missing")
    }
    const [out, err, code] = await Promise.all([
      output === "pipe" ? new Response(child.stdout).text() : "",
      output === "pipe" ? new Response(child.stderr).text() : "",
      child.exited,
    ])
    if (signal.aborted) throw new GithubError("timeout")
    return { code, out, err }
  }

  /** One `gh api graphql` call with its variables, after `--` the endpoint. */
  async function graphql(
    query: string,
    fields: Record<string, string>,
    numbers: Record<string, number> = {},
  ): Promise<unknown> {
    const args = ["api", "--hostname", HOST, "-f", `query=${query}`]
    for (const [key, value] of Object.entries(fields)) {
      // `-f` takes the value as raw text: no `@file` read, no type guess.
      args.push("-f", `${key}=${value}`)
    }
    for (const [key, value] of Object.entries(numbers)) {
      if (!Number.isSafeInteger(value)) throw new GithubError("not_found")
      args.push("-F", `${key}=${value}`)
    }
    args.push("--", "graphql")
    const done = await run(args)
    if (done.code !== 0) throw new GithubError(failureOf(done))
    try {
      return JSON.parse(done.out) as unknown
    } catch {
      throw new GithubError("failed")
    }
  }

  return {
    async signIn() {
      // `--hostname`: with no host, a bad sign-in of any host fails the
      // command (`gh auth status --help`). `--active`: only the account
      // that `gh` uses. Its output holds a masked token, so it goes nowhere.
      try {
        const done = await run(
          ["auth", "status", "--hostname", HOST, "--active"],
          "ignore",
        )
        return done.code === 0 ? "signed_in" : "signed_out"
      } catch (error) {
        if (error instanceof GithubError && error.kind === "missing") {
          return "missing"
        }
        return "signed_out"
      }
    },

    async read(repository, number) {
      if (!Number.isSafeInteger(number) || number < 1) {
        throw new GithubError("not_found")
      }
      const answer = await graphql(
        READ_QUERY,
        { owner: repository.owner, name: repository.name },
        { number },
      )
      const read = readOf(answer)
      if (read === null) throw new GithubError("not_found")
      return read
    },

    async find(repository, branch) {
      if (!isBranchName(branch)) return null
      const answer = await graphql(FIND_QUERY, {
        owner: repository.owner,
        name: repository.name,
        branch,
      })
      return foundOf(answer, branch)
    },
  }
}
