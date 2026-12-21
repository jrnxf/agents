import {
  formatRepository,
  GithubError,
  parseRepository,
  type GithubClient,
  type PullRequestRead,
} from "../github/client"
// The watch of pull requests (tools for threads spec 5.9). One loop in the
// runner, for every thread:
//
// - It checks the GitHub sign-in of `gh` at start and every 10m.
// - It reads each linked pull request that is open, one `gh api graphql`
//   query each: every 30s while a check runs or a window shows the thread,
//   else every 5m. The read that finds a merge or a close is the last one.
// - It finds the open pull request of the branch of each thread that is not
//   a child (a child shares the branch of its parent, spec 6.9): every 30s
//   while a turn runs or a window shows the thread, else every 5m.
//
// Each call runs on its own, with the time limit of the client, so a call
// that hangs holds one slot and no other thread. At most `calls` run at
// once.
import { branchOf as gitBranchOf, type PlaceBranch } from "./branch"

import type {
  GithubSignIn,
  PrLinkEvent,
  PullRequestView,
  ThreadPlace,
} from "@jrnxf/agents/chat/protocol"

import type { StoredPullRequest, Store } from "../store/store"

/** What the watch needs to know of a thread. */
export type WatchedThread = {
  id: string
  place: ThreadPlace
  /** The parent, for a child thread. */
  parent?: string
  archived: boolean
  /** A turn of the thread runs. */
  live: boolean
  /** A window shows the thread: a reader has its stream open. */
  shown: boolean
}

/** The times of the watch, in ms, and the most calls at once. */
export type WatchPace = {
  /** While a check runs or a window shows the thread. */
  fast: number
  /** Else, while the pull request is open. */
  slow: number
  /** The sign-in check. */
  signIn: number
  /** How often the loop looks for work that is due. */
  tick: number
  /** The most `gh` calls at one time. */
  calls: number
}

export const WATCH_PACE: WatchPace = {
  fast: 30_000,
  slow: 5 * 60_000,
  signIn: 10 * 60_000,
  tick: 5_000,
  calls: 4,
}

export type WatchOptions = {
  github: GithubClient
  store: Pick<Store, "pullRequests" | "saveRead">
  /** Each thread of the runner now. */
  threads(): WatchedThread[]
  /**
   * Links a pull request to a thread: the `pr.link` entry and the row in one
   * step. False when the thread has it already or is gone.
   */
  link(
    thread: string,
    event: PrLinkEvent,
    read: PullRequestRead,
  ): Promise<boolean>
  /** The pull requests of a thread changed, or of each thread for null. */
  changed(thread: string | null): void
  /** The branch and the repository of a place. A test gives its own. */
  branchOf?: (place: ThreadPlace) => Promise<PlaceBranch | null>
  pace?: Partial<WatchPace>
  now?: () => number
}

export type Watch = {
  /** The sign-in of `gh`, or undefined before the first check ends. */
  github(): GithubSignIn | undefined
  /**
   * The pull requests of a thread, in the shape of the summary, or
   * undefined while `gh` is not signed in (spec 5.9).
   */
  pullRequests(thread: string): PullRequestView[] | undefined
  /** Reads the pull requests of a thread at the next tick, and its branch. */
  poke(thread: string): void
  /** Stops the loop. A call that runs ends with its time limit, unread. */
  stop(): void
}

/** The read of a new link, until the first read of the watch. */
function firstRead(found: { title: string; url: string }): PullRequestRead {
  return {
    title: found.title,
    url: found.url,
    state: "open",
    draft: false,
    merge: "unknown",
    review: null,
    checks: [],
    autoMerge: false,
  }
}

function isRead(value: unknown): value is PullRequestRead {
  if (typeof value !== "object" || value === null) return false
  const read = value as Partial<PullRequestRead>
  return (
    typeof read.title === "string" &&
    typeof read.url === "string" &&
    typeof read.state === "string" &&
    Array.isArray(read.checks)
  )
}

/** The view of a row on the summary (tools for threads spec 5.11). */
export function viewOf(row: StoredPullRequest): PullRequestView | null {
  if (!isRead(row.read)) return null
  const read = row.read
  const mergeWhenGreen = read.autoMerge || row.mergeMark
  return {
    number: row.number,
    title: read.title,
    state: read.state,
    checks: read.checks,
    fixer: null,
    tries: row.tries,
    triesLimit: null,
    mergeWhenGreen,
    ...(mergeWhenGreen
      ? { mergeWhenGreenBy: read.autoMerge ? "github" : "runner" }
      : {}),
    url: read.url,
    draft: read.draft,
    repository: row.repository,
    autoFix: row.autoFix,
    merge: read.merge,
    review: read.review,
    ...(read.head === undefined ? {} : { head: read.head }),
  }
}

function keyOf(row: { thread: string; repository: string; number: number }) {
  return `${row.thread}\n${row.repository}\n${row.number}`
}

function ended(row: StoredPullRequest): boolean {
  if (row.readAt === null || !isRead(row.read)) return false
  return row.read.state === "merged" || row.read.state === "closed"
}

export function startWatch(options: WatchOptions): Watch {
  const { github, store } = options
  const pace = { ...WATCH_PACE, ...options.pace }
  const now = options.now ?? Date.now
  const branchOf = options.branchOf ?? gitBranchOf

  let signIn: GithubSignIn | undefined
  let signInAt = Number.NEGATIVE_INFINITY
  let checking = false
  let stopped = false
  /** No read until then: the rate limit is used up. */
  let pausedUntil = 0
  let running = 0
  /** The keys of the reads and the looks that run. */
  const busy = new Set<string>()
  /** When a read or a look of a key last started, to space a failed one. */
  const tried = new Map<string, number>()
  /** The threads to read at the next tick. */
  const poked = new Set<string>()

  function checkSignIn() {
    if (checking || stopped) return
    checking = true
    signInAt = now()
    void github
      .signIn()
      .then((found) => {
        if (stopped) return
        const before = signIn
        signIn = found
        if (found !== before) {
          if (found !== "signed_in") {
            console.log(`The watch of pull requests waits: gh is ${found}.`)
          }
          options.changed(null)
          if (found === "signed_in") tick()
        }
      })
      .finally(() => {
        checking = false
      })
  }

  /** A failed call: a sign-in problem checks the sign-in at once. */
  function failed(error: unknown, what: string) {
    if (!(error instanceof GithubError)) {
      console.error(error)
      return
    }
    if (error.kind === "signed_out" || error.kind === "missing") {
      checkSignIn()
      return
    }
    if (error.kind === "rate_limit") pausedUntil = now() + pace.slow
    // The sentence of the client only: the output of `gh` stays out of
    // the log.
    console.log(`The watch could not read ${what}: ${error.message}`)
  }

  /** Runs one call in a free slot. False when no slot is free. */
  function launch(
    key: string,
    what: string,
    work: () => Promise<void>,
  ): boolean {
    if (running >= pace.calls) return false
    running += 1
    busy.add(key)
    tried.set(key, now())
    void work()
      .catch((error: unknown) => failed(error, what))
      .finally(() => {
        running -= 1
        busy.delete(key)
      })
    return true
  }

  /** Reads one pull request. False when no slot is free. */
  function read(row: StoredPullRequest): boolean {
    const repository = parseRepository(row.repository)
    // A row with a repository that is not `owner/name` is never read.
    if (repository === null) return true
    const what = `${row.repository}#${row.number}`
    return launch(keyOf(row), what, async () => {
      const found = await github.read(repository, row.number)
      // The store closes after a stop.
      if (stopped) return
      if (store.saveRead(row, found, now())) options.changed(row.thread)
    })
  }

  /** Looks for the pull request of the branch of a thread. */
  function look(thread: WatchedThread): boolean {
    const what = `the branch of thread ${thread.id}`
    return launch(`branch\n${thread.id}`, what, async () => {
      const place = await branchOf(thread.place)
      if (place === null || stopped) return
      const found = await github.find(place.repository, place.branch)
      if (found === null || stopped) return
      const repository = formatRepository(place.repository)
      const event: PrLinkEvent = {
        type: "pr.link",
        repository,
        number: found.number,
        url: found.url,
        title: found.title,
        by: "branch",
      }
      if (await options.link(thread.id, event, firstRead(found))) {
        // The first read of the new link comes at the next tick.
        poked.add(thread.id)
        options.changed(thread.id)
      }
    })
  }

  function due(key: string, last: number | null, fast: boolean, at: number) {
    if (busy.has(key)) return false
    const since = Math.max(
      last ?? Number.NEGATIVE_INFINITY,
      tried.get(key) ?? Number.NEGATIVE_INFINITY,
    )
    return at - since >= (fast ? pace.fast : pace.slow)
  }

  function tick() {
    if (stopped) return
    const at = now()
    if (at - signInAt >= pace.signIn) checkSignIn()
    if (signIn !== "signed_in" || at < pausedUntil) return
    const threads = new Map(options.threads().map((t) => [t.id, t]))
    const asked = new Set(poked)
    poked.clear()
    for (const row of store.pullRequests()) {
      const thread = threads.get(row.thread)
      if (thread === undefined || ended(row)) continue
      const key = keyOf(row)
      const checkRuns =
        isRead(row.read) &&
        row.read.checks.some((check) => check.state === "running")
      const ask = asked.has(row.thread) && !busy.has(key)
      if (!ask && !due(key, row.readAt, checkRuns || thread.shown, at)) {
        continue
      }
      if (!read(row)) {
        if (ask) poked.add(row.thread)
        return
      }
    }
    for (const thread of threads.values()) {
      // A child shares the branch of its parent, so it gets no link by
      // branch (spec 6.9). An archived thread does no new work.
      if (thread.parent !== undefined || thread.archived) continue
      if (thread.place.folder === undefined) continue
      const key = `branch\n${thread.id}`
      const ask = asked.has(thread.id) && !busy.has(key)
      if (!ask && !due(key, null, thread.live || thread.shown, at)) continue
      if (!look(thread)) {
        if (ask) poked.add(thread.id)
        return
      }
    }
  }

  const timer = setInterval(tick, pace.tick)
  checkSignIn()

  return {
    github: () => signIn,
    pullRequests(thread) {
      if (signIn !== "signed_in") return undefined
      return store.pullRequests(thread).flatMap((row) => viewOf(row) ?? [])
    },
    poke(thread) {
      poked.add(thread)
      queueMicrotask(tick)
    },
    stop() {
      stopped = true
      clearInterval(timer)
    },
  }
}
